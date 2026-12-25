/**
 * Custom Streaming Reconciler for Intelligent Live UI.
 *
 * Diffs newly compiled `CompiledLiveProgram` IR trees against the currently
 * mounted tree by stable identity (`key` -> `id` -> `nodeId`) while preserving
 * all user-touched `useState` hook values across streaming recompilations:
 *
 *   Chunk 1 streams `const [tip, setTip] = useState(15); <Slider ... />`
 *   User drags slider to `22` while Chunk 2 is still streaming!
 *   Chunk 2..N add `<Metric>`, `<Chart>`, `<Button>` and close open tags.
 *   `reconcile(nextProgram)` preserves `tip === 22`, recomputes derived
 *   `useMemo` values against `22`, and updates only changed/new nodes!
 */

import type { CompiledLiveProgram, CompiledNode, LivePrimitiveName } from "@/lib/live-ui/compiler/types";
import {
  SandboxEvaluator,
  sandboxValueToDisplay,
  type SandboxHostCallbacks,
  type SandboxValue,
} from "@/lib/live-ui/runtime/sandbox-eval";
import { canonicalFormatter, type LiveFormatter } from "@/lib/live-ui/format";

export type ReconciledNode =
  | {
      kind: "element";
      key: string;
      nodeId: string;
      tag: LivePrimitiveName;
      props: Record<string, SandboxValue>;
      handlers: Record<string, string>;
      children: ReconciledNode[];
      autoClosed?: boolean;
    }
  | {
      kind: "markdown";
      key: string;
      nodeId: string;
      text: string;
    }
  | {
      kind: "pending";
      key: string;
      nodeId: string;
    };

export interface ReconcileDiffStats {
  mounted: number;
  updated: number;
  reused: number;
  preservedHooks: string[];
}

export interface ReconcileSnapshot {
  tree: ReconciledNode[];
  state: Record<string, SandboxValue>;
  derived: Record<string, SandboxValue>;
  dirty: boolean;
  canUndo: boolean;
  stats: ReconcileDiffStats;
  runtimeErrors: string[];
}

function collectKeys(nodes: readonly ReconciledNode[], out: Set<string>): void {
  for (const n of nodes) {
    out.add(n.key);
    if (n.kind === "element") collectKeys(n.children, out);
  }
}

function shallowEqualValue(a: SandboxValue, b: SandboxValue): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((v, i) => shallowEqualValue(v, b[i]));
  }
  return false;
}

export class LiveReconciler {
  private program: CompiledLiveProgram | null = null;
  private hookState: Record<string, SandboxValue> = Object.create(null);
  private initialDefaults: Record<string, SandboxValue> = Object.create(null);
  private touchedHooks = new Set<string>();
  private clearedSnapshot: { state: Record<string, SandboxValue>; touched: string[] } | null = null;
  private prevKeys = new Set<string>();
  private lastSnapshot: ReconcileSnapshot | null = null;
  private formatter: LiveFormatter;
  private currency: string;

  constructor(options: { formatter?: LiveFormatter; currency?: string } = {}) {
    this.formatter = options.formatter ?? canonicalFormatter;
    this.currency = options.currency ?? "USD";
  }

  setFormatContext(formatter: LiveFormatter, currency = "USD"): void {
    this.formatter = formatter;
    this.currency = currency;
  }

  /** Hydrate saved hook values (only onto hooks not yet touched in this session). */
  hydrate(saved: Record<string, SandboxValue> | null | undefined): void {
    if (!saved || typeof saved !== "object") return;
    for (const [k, v] of Object.entries(saved)) {
      if (!this.touchedHooks.has(k) && v !== undefined) {
        this.hookState[k] = v;
        this.touchedHooks.add(k);
      }
    }
  }

  /** Export only hooks that differ from authored defaults for persistence. */
  exportTouchedState(): Record<string, SandboxValue> {
    const out: Record<string, SandboxValue> = {};
    for (const name of this.touchedHooks) {
      if (Object.prototype.hasOwnProperty.call(this.hookState, name)) {
        const val = this.hookState[name];
        const def = this.initialDefaults[name];
        if (!shallowEqualValue(val, def)) {
          out[name] = val;
        }
      }
    }
    return out;
  }

  getState(): Record<string, SandboxValue> {
    return { ...this.hookState };
  }

  isDirty(): boolean {
    for (const name of this.touchedHooks) {
      if (
        Object.prototype.hasOwnProperty.call(this.initialDefaults, name) &&
        !shallowEqualValue(this.hookState[name], this.initialDefaults[name])
      ) {
        return true;
      }
    }
    return false;
  }

  /** Reconcile a new compiled program version while preserving live hook state. */
  reconcile(program: CompiledLiveProgram): ReconcileSnapshot {
    this.program = program;
    const runtimeErrors: string[] = [];
    const preservedHooks: string[] = [];

    const setters = new Map<string, string>();
    for (const decl of program.stateDecls) {
      setters.set(decl.setter, decl.name);
    }

    // 1. Evaluate authored initial values for all declared hooks; NEVER overwrite
    //    a hook the user has already interacted with while streaming!
    const initEnv: Record<string, SandboxValue> = Object.assign(Object.create(null), this.hookState);
    const initEval = new SandboxEvaluator(initEnv, setters, { formatter: this.formatter, currency: this.currency });
    for (const decl of program.stateDecls) {
      let defaultVal: SandboxValue = null;
      try {
        defaultVal = initEval.evalExpr(decl.initialExpr);
      } catch (err) {
        runtimeErrors.push(`useState(${decl.name}): ${err instanceof Error ? err.message : "error"}`);
      }
      this.initialDefaults[decl.name] = defaultVal;

      if (this.touchedHooks.has(decl.name) && Object.prototype.hasOwnProperty.call(this.hookState, decl.name)) {
        preservedHooks.push(decl.name);
      } else if (!Object.prototype.hasOwnProperty.call(this.hookState, decl.name)) {
        this.hookState[decl.name] = defaultVal;
      }
      initEnv[decl.name] = this.hookState[decl.name];
    }

    // 2. Evaluate derived declarations (`useMemo` / `const`) in declaration order
    const env: Record<string, SandboxValue> = Object.assign(Object.create(null), this.hookState);
    const derived: Record<string, SandboxValue> = Object.create(null);
    const evaluator = new SandboxEvaluator(env, setters, { formatter: this.formatter, currency: this.currency });

    for (const d of program.derivedDecls) {
      try {
        const val = evaluator.evalExpr(d.expr);
        env[d.name] = val;
        derived[d.name] = val;
      } catch (err) {
        env[d.name] = null;
        derived[d.name] = null;
        runtimeErrors.push(`derived(${d.name}): ${err instanceof Error ? err.message : "error"}`);
      }
    }

    // 3. Expand compiled IR tree into reconciled concrete nodes
    const tree = this.expandNodes(program.root, evaluator, Object.create(null), "", runtimeErrors);

    // 4. Diff node identity keys against previous render
    const nextKeys = new Set<string>();
    collectKeys(tree, nextKeys);
    let mounted = 0;
    let reused = 0;
    for (const k of nextKeys) {
      if (this.prevKeys.has(k)) reused++;
      else mounted++;
    }
    const updated = this.prevKeys.size > 0 ? reused : 0;
    this.prevKeys = nextKeys;

    const snapshot: ReconcileSnapshot = {
      tree,
      state: { ...this.hookState },
      derived: { ...derived },
      dirty: this.isDirty(),
      canUndo: this.clearedSnapshot !== null,
      stats: { mounted, updated, reused, preservedHooks },
      runtimeErrors,
    };
    this.lastSnapshot = snapshot;
    return snapshot;
  }

  /** Directly update a named hook (e.g. controlled Slider / Checkbox / Input) and reconcile. */
  setHookValue(name: string, value: SandboxValue): ReconcileSnapshot | null {
    this.clearedSnapshot = null;
    this.hookState[name] = value;
    this.touchedHooks.add(name);
    return this.program ? this.reconcile(this.program) : this.lastSnapshot;
  }

  /** Execute a compiled event handler inside the zero-network sandbox and reconcile. */
  dispatch(
    handlerId: string,
    eventArg: SandboxValue = undefined,
    hostCallbacks: Omit<SandboxHostCallbacks, "setState"> = {},
  ): { snapshot: ReconcileSnapshot | null; changedHooks: string[]; error?: string } {
    if (!this.program) return { snapshot: null, changedHooks: [] };
    const handler = this.program.handlers[handlerId];
    if (!handler) return { snapshot: this.lastSnapshot, changedHooks: [], error: `Unknown handler "${handlerId}"` };

    const setters = new Map<string, string>();
    for (const decl of this.program.stateDecls) {
      setters.set(decl.setter, decl.name);
    }

    const env: Record<string, SandboxValue> = Object.assign(Object.create(null), this.hookState);
    // Include current derived values so handlers can read them
    const derivedEval = new SandboxEvaluator(env, setters, { formatter: this.formatter, currency: this.currency });
    for (const d of this.program.derivedDecls) {
      try {
        env[d.name] = derivedEval.evalExpr(d.expr);
      } catch {
        env[d.name] = null;
      }
    }

    const changedHooks: string[] = [];
    const exec = new SandboxEvaluator(env, setters, {
      ...hostCallbacks,
      formatter: hostCallbacks.formatter ?? this.formatter,
      currency: hostCallbacks.currency ?? this.currency,
      setState: (name, nextVal) => {
        this.clearedSnapshot = null;
        this.hookState[name] = nextVal;
        this.touchedHooks.add(name);
        if (!changedHooks.includes(name)) changedHooks.push(name);
      },
    });

    const locals: Record<string, SandboxValue> = Object.create(null);
    if (handler.params.length > 0) {
      locals[handler.params[0]] = eventArg;
    }

    let error: string | undefined;
    try {
      exec.execStatements(handler.body, locals);
    } catch (err) {
      error = err instanceof Error ? err.message : "Handler execution blocked";
    }

    const snapshot = this.reconcile(this.program);
    return { snapshot, changedHooks, error };
  }

  reset(): ReconcileSnapshot | null {
    if (!this.program) return null;
    this.clearedSnapshot = {
      state: { ...this.hookState },
      touched: [...this.touchedHooks],
    };
    this.touchedHooks.clear();
    this.hookState = Object.assign(Object.create(null), this.initialDefaults);
    return this.reconcile(this.program);
  }

  undoReset(): ReconcileSnapshot | null {
    if (!this.program || !this.clearedSnapshot) return this.lastSnapshot;
    this.hookState = Object.assign(Object.create(null), this.clearedSnapshot.state);
    this.touchedHooks = new Set(this.clearedSnapshot.touched);
    this.clearedSnapshot = null;
    return this.reconcile(this.program);
  }

  /** Plain-text description of user-modified hooks for `liveViews` model awareness. */
  describeState(): string[] {
    if (!this.program) return [];
    const lines: string[] = [];
    for (const decl of this.program.stateDecls) {
      if (!this.touchedHooks.has(decl.name)) continue;
      const cur = this.hookState[decl.name];
      const def = this.initialDefaults[decl.name];
      if (shallowEqualValue(cur, def)) continue;
      lines.push(`${decl.name}: ${sandboxValueToDisplay(cur)} (the reply set ${sandboxValueToDisplay(def)})`);
    }
    return lines;
  }

  private expandNodes(
    nodes: readonly CompiledNode[],
    evaluator: SandboxEvaluator,
    locals: Record<string, SandboxValue>,
    keyPrefix: string,
    errors: string[],
  ): ReconciledNode[] {
    const out: ReconciledNode[] = [];
    for (const node of nodes) {
      switch (node.kind) {
        case "pending":
          out.push({ kind: "pending", key: `${keyPrefix}${node.nodeId}`, nodeId: node.nodeId });
          break;
        case "markdown":
          out.push({ kind: "markdown", key: `${keyPrefix}${node.nodeId}`, nodeId: node.nodeId, text: node.text });
          break;
        case "expr": {
          try {
            const val = evaluator.evalExpr(node.expr, locals);
            const text = sandboxValueToDisplay(val);
            if (text !== "") {
              out.push({ kind: "markdown", key: `${keyPrefix}${node.nodeId}`, nodeId: node.nodeId, text });
            }
          } catch (err) {
            errors.push(err instanceof Error ? err.message : "Expression error");
          }
          break;
        }
        case "cond": {
          let pass = false;
          try {
            pass = Boolean(evaluator.evalExpr(node.test, locals));
          } catch (err) {
            errors.push(err instanceof Error ? err.message : "Condition error");
          }
          const branch = pass ? node.consequent : node.alternate;
          out.push(...this.expandNodes(branch, evaluator, locals, keyPrefix, errors));
          break;
        }
        case "map": {
          let list: SandboxValue = [];
          try {
            list = evaluator.evalExpr(node.listExpr, locals);
          } catch (err) {
            errors.push(err instanceof Error ? err.message : "List error");
          }
          if (!Array.isArray(list)) break;
          const cap = Math.min(list.length, 200);
          for (let idx = 0; idx < cap; idx++) {
            const itemLocals: Record<string, SandboxValue> = Object.assign(Object.create(null), locals, {
              [node.itemVar]: list[idx],
              ...(node.indexVar ? { [node.indexVar]: idx } : {}),
            });
            out.push(...this.expandNodes(node.body, evaluator, itemLocals, `${keyPrefix}${node.nodeId}[${idx}].`, errors));
          }
          break;
        }
        case "element": {
          const props: Record<string, SandboxValue> = {};
          const handlers: Record<string, string> = {};
          for (const [k, pv] of Object.entries(node.props)) {
            if (pv.kind === "literal") {
              props[k] = pv.value;
            } else if (pv.kind === "handler") {
              handlers[k] = pv.handlerId;
            } else if (pv.kind === "expr") {
              try {
                props[k] = evaluator.evalExpr(pv.expr, locals);
              } catch (err) {
                errors.push(`prop(${node.tag}.${k}): ${err instanceof Error ? err.message : "error"}`);
                props[k] = null;
              }
            }
          }

          let stableKey = `${keyPrefix}${node.nodeId}`;
          if (node.explicitKey) {
            try {
              const kv = evaluator.evalExpr(node.explicitKey, locals);
              const ks = sandboxValueToDisplay(kv);
              if (ks) stableKey = `${keyPrefix}${node.tag}:${ks}`;
            } catch {
              // fallback to structural nodeId
            }
          } else if (typeof props.id === "string" && props.id) {
            stableKey = `${keyPrefix}${node.tag}#${props.id}`;
          }

          const children = this.expandNodes(node.children, evaluator, locals, keyPrefix, errors);
          out.push({
            kind: "element",
            key: stableKey,
            nodeId: node.nodeId,
            tag: node.tag,
            props,
            handlers,
            children,
            autoClosed: node.autoClosed,
          });
          break;
        }
      }
    }
    return out;
  }
}
