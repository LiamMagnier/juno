/**
 * Zero-Network Isolated Sandbox JS/Expression Interpreter for Intelligent Live UI.
 *
 * Security model (Daybreak-hardened):
 * - Pure recursive-descent parser + tree-walking AST interpreter.
 * - ZERO `eval`, ZERO `new Function`, ZERO access to `window`, `document`,
 *   `globalThis`, `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`,
 *   `navigator`, `import`, `localStorage`, `cookie`, `parent`/`top`, `process`,
 *   `require`, `constructor`, `__proto__`, `prototype`, or any host DOM.
 * - Never exposes native JS Function objects as values; closures are tagged
 *   pure AST records, and prototype lookups are impossible (plain objects use
 *   `Object.prototype.hasOwnProperty` + null-prototype maps).
 * - Strict compile-time denylist AND runtime member barrier AND hard resource
 *   budgets (chars, AST nodes, nesting depth, evaluation steps, string/array
 *   caps) so infinite loops / recursion / memory bombs halt in <5ms.
 */

import { canonicalFormatter, canonicalNumberString, civilFromDays, daysFromCivil, isLiveFormat, parseISODate, roundHalfAway, type LiveFormatter } from "@/lib/live-ui/format";
import { erf, liveRange } from "@/lib/live-ui/expr";

export const SANDBOX_LIMITS = {
  maxSourceChars: 4_000,
  maxAstNodes: 600,
  maxDepth: 32,
  maxSteps: 50_000,
  maxStringChars: 8_000,
  maxArrayLength: 1_000,
  maxCallDepth: 24,
} as const;

export const BLOCKED_IDENTIFIERS: ReadonlySet<string> = new Set([
  "window",
  "document",
  "globalThis",
  "self",
  "global",
  "process",
  "require",
  "module",
  "exports",
  "fetch",
  "XMLHttpRequest",
  "WebSocket",
  "EventSource",
  "navigator",
  "location",
  "history",
  "localStorage",
  "sessionStorage",
  "indexedDB",
  "caches",
  "cookie",
  "parent",
  "top",
  "frames",
  "opener",
  "eval",
  "Function",
  "AsyncFunction",
  "GeneratorFunction",
  "Proxy",
  "Reflect",
  "WeakMap",
  "WeakSet",
  "Symbol",
  "import",
  "importScripts",
  "Worker",
  "SharedWorker",
  "ServiceWorker",
  "BroadcastChannel",
  "postMessage",
  "sendBeacon",
  "alert",
  "confirm",
  "prompt",
  "open",
  "close",
  "setTimeout",
  "setInterval",
  "requestAnimationFrame",
  "queueMicrotask",
  "Deno",
  "Bun",
  "Buffer",
  "constructor",
  "__proto__",
  "prototype",
  "__defineGetter__",
  "__defineSetter__",
  "__lookupGetter__",
  "__lookupSetter__",
  "arguments",
  "this",
  "super",
  "new",
  "class",
  "delete",
  "with",
]);

export const BLOCKED_PROPERTIES: ReadonlySet<string> = new Set([
  "constructor",
  "__proto__",
  "prototype",
  "__defineGetter__",
  "__defineSetter__",
  "__lookupGetter__",
  "__lookupSetter__",
  "caller",
  "callee",
  "arguments",
  "bind",
  "call",
  "apply",
  "eval",
  "Function",
  "window",
  "document",
  "globalThis",
  "defaultView",
  "ownerDocument",
  "contentWindow",
  "contentDocument",
  "parentNode",
  "parentElement",
  "innerHTML",
  "outerHTML",
  "srcdoc",
  "cookie",
  "localStorage",
  "sessionStorage",
]);

export class SandboxSecurityError extends Error {
  readonly code: "blocked_identifier" | "blocked_property" | "blocked_syntax" | "budget_exceeded" | "syntax_error";
  constructor(code: SandboxSecurityError["code"], message: string) {
    super(message);
    this.name = "SandboxSecurityError";
    this.code = code;
  }
}

export interface SandboxClosure {
  readonly __sandboxFn: true;
  readonly params: string[];
  readonly body: SandboxExpr | SandboxStmt[];
  readonly env: Record<string, SandboxValue>;
}

export type SandboxValue =
  | null
  | undefined
  | boolean
  | number
  | string
  | SandboxClosure
  | SandboxValue[]
  | { [key: string]: SandboxValue };

// ── AST ─────────────────────────────────────────────────────────────────────

export type SandboxExpr =
  | { k: "num"; v: number }
  | { k: "str"; v: string }
  | { k: "lit"; v: boolean | null | undefined }
  | { k: "tpl"; parts: (string | SandboxExpr)[] }
  | { k: "arr"; items: Array<{ spread?: boolean; expr: SandboxExpr }> }
  | { k: "obj"; entries: Array<{ spread?: boolean; key?: string; expr: SandboxExpr }> }
  | { k: "id"; name: string }
  | { k: "un"; op: "-" | "+" | "!" | "typeof"; a: SandboxExpr }
  | { k: "bin"; op: string; a: SandboxExpr; b: SandboxExpr }
  | { k: "tern"; c: SandboxExpr; a: SandboxExpr; b: SandboxExpr }
  | { k: "mem"; o: SandboxExpr; prop: string; optional?: boolean }
  | { k: "idx"; o: SandboxExpr; i: SandboxExpr; optional?: boolean }
  | { k: "call"; callee: SandboxExpr; args: SandboxExpr[] }
  | { k: "arrow"; params: string[]; body: SandboxExpr | SandboxStmt[] };

export type SandboxStmt =
  | { k: "var"; name: string; init: SandboxExpr }
  | { k: "assign"; name: string; expr: SandboxExpr }
  | { k: "if"; test: SandboxExpr; then: SandboxStmt[]; alt?: SandboxStmt[] }
  | { k: "return"; expr?: SandboxExpr }
  | { k: "expr"; expr: SandboxExpr };

// ── Tokenizer ───────────────────────────────────────────────────────────────

type Tok =
  | { t: "num"; v: number }
  | { t: "str"; v: string }
  | { t: "tpl"; raw: string }
  | { t: "id"; v: string }
  | { t: "op"; v: string };

const MULTI_OPS = ["===", "!==", "...", "=>", "??", "?.", "&&", "||", "==", "!=", "<=", ">=", "**", "+=", "-=", "*=", "/="];
const SINGLE_OPS = new Set(["+", "-", "*", "/", "%", "<", ">", "!", "?", ":", "=", "(", ")", "[", "]", "{", "}", ",", ".", ";"]);

function tokenize(src: string): Tok[] {
  if (src.length > SANDBOX_LIMITS.maxSourceChars) {
    throw new SandboxSecurityError("budget_exceeded", "Expression exceeds max source length");
  }
  const out: Tok[] = [];
  let i = 0;
  const n = src.length;

  while (i < n) {
    const c = src[i];
    if (c === " " || c === "\t" || c === "\n" || c === "\r") {
      i++;
      continue;
    }
    // Single-line comment
    if (c === "/" && src[i + 1] === "/") {
      i += 2;
      while (i < n && src[i] !== "\n") i++;
      continue;
    }
    // Block comment
    if (c === "/" && src[i + 1] === "*") {
      const end = src.indexOf("*/", i + 2);
      if (end < 0) throw new SandboxSecurityError("syntax_error", "Unterminated comment");
      i = end + 2;
      continue;
    }
    // Number
    if ((c >= "0" && c <= "9") || (c === "." && src[i + 1] >= "0" && src[i + 1] <= "9")) {
      const m = /^(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?/.exec(src.slice(i));
      if (!m) throw new SandboxSecurityError("syntax_error", "Bad number");
      out.push({ t: "num", v: Number(m[0]) });
      i += m[0].length;
      continue;
    }
    // String literal
    if (c === "'" || c === '"') {
      let j = i + 1;
      let s = "";
      while (j < n && src[j] !== c) {
        if (src[j] === "\\" && j + 1 < n) {
          const e = src[j + 1];
          s += e === "n" ? "\n" : e === "t" ? "\t" : e === "r" ? "\r" : e;
          j += 2;
        } else {
          s += src[j++];
        }
      }
      if (j >= n) throw new SandboxSecurityError("syntax_error", "Unterminated string");
      out.push({ t: "str", v: s });
      i = j + 1;
      continue;
    }
    // Template literal `...${expr}...`
    if (c === "`") {
      let j = i + 1;
      let raw = "";
      let depth = 0;
      while (j < n) {
        if (src[j] === "\\" && j + 1 < n) {
          raw += src[j] + src[j + 1];
          j += 2;
          continue;
        }
        if (src[j] === "$" && src[j + 1] === "{") {
          depth++;
          raw += "${";
          j += 2;
          continue;
        }
        if (depth > 0 && src[j] === "}") {
          depth--;
          raw += "}";
          j++;
          continue;
        }
        if (depth === 0 && src[j] === "`") {
          break;
        }
        raw += src[j++];
      }
      if (j >= n) throw new SandboxSecurityError("syntax_error", "Unterminated template literal");
      out.push({ t: "tpl", raw });
      i = j + 1;
      continue;
    }
    // Identifier
    if (/[A-Za-z_$]/.test(c)) {
      const m = /^[A-Za-z_$][A-Za-z0-9_$]*/.exec(src.slice(i))!;
      out.push({ t: "id", v: m[0] });
      i += m[0].length;
      continue;
    }
    // Multi-char operators
    const multi = MULTI_OPS.find((op) => src.startsWith(op, i));
    if (multi) {
      out.push({ t: "op", v: multi });
      i += multi.length;
      continue;
    }
    if (SINGLE_OPS.has(c)) {
      out.push({ t: "op", v: c });
      i++;
      continue;
    }
    throw new SandboxSecurityError("syntax_error", `Unexpected token "${c}"`);
  }
  return out;
}

const BIN_PREC: Record<string, number> = {
  "??": 1,
  "||": 2,
  "&&": 3,
  "==": 4,
  "!=": 4,
  "===": 4,
  "!==": 4,
  "<": 5,
  "<=": 5,
  ">": 5,
  ">=": 5,
  "+": 6,
  "-": 6,
  "*": 7,
  "/": 7,
  "%": 7,
};

const BLOCKED_LOOP_KEYWORDS = new Set(["while", "for", "do", "try", "catch", "throw", "switch", "with", "import", "export", "async", "await", "yield", "class", "new", "debugger"]);

function parseTemplateParts(raw: string): (string | SandboxExpr)[] {
  const parts: (string | SandboxExpr)[] = [];
  let i = 0;
  let buf = "";
  while (i < raw.length) {
    if (raw[i] === "\\" && i + 1 < raw.length) {
      const e = raw[i + 1];
      buf += e === "n" ? "\n" : e === "t" ? "\t" : e === "r" ? "\r" : e;
      i += 2;
      continue;
    }
    if (raw[i] === "$" && raw[i + 1] === "{") {
      if (buf) {
        parts.push(buf);
        buf = "";
      }
      let j = i + 2;
      let depth = 1;
      let q: string | null = null;
      while (j < raw.length && depth > 0) {
        const ch = raw[j];
        if (q) {
          if (ch === "\\") j += 2;
          else {
            if (ch === q) q = null;
            j++;
          }
          continue;
        }
        if (ch === "'" || ch === '"') q = ch;
        else if (ch === "{") depth++;
        else if (ch === "}") depth--;
        j++;
      }
      const exprSrc = raw.slice(i + 2, j - 1).trim();
      if (exprSrc) parts.push(parseSandboxExpr(exprSrc));
      i = j;
      continue;
    }
    buf += raw[i++];
  }
  if (buf) parts.push(buf);
  return parts;
}

class Parser {
  private p = 0;
  private nodes = 0;
  constructor(private readonly toks: Tok[]) {}

  private peek(offset = 0): Tok | undefined {
    return this.toks[this.p + offset];
  }
  private isOp(v: string, offset = 0): boolean {
    const t = this.toks[this.p + offset];
    return t?.t === "op" && t.v === v;
  }
  private isId(v: string, offset = 0): boolean {
    const t = this.toks[this.p + offset];
    return t?.t === "id" && t.v === v;
  }
  private expectOp(v: string): void {
    if (!this.isOp(v)) throw new SandboxSecurityError("syntax_error", `Expected "${v}"`);
    this.p++;
  }
  private mk<T>(node: T, depth: number): T {
    if (++this.nodes > SANDBOX_LIMITS.maxAstNodes) {
      throw new SandboxSecurityError("budget_exceeded", "Expression exceeds max AST node budget");
    }
    if (depth > SANDBOX_LIMITS.maxDepth) {
      throw new SandboxSecurityError("budget_exceeded", "Expression exceeds max nesting depth");
    }
    return node;
  }

  private assertAllowedId(name: string): void {
    if (BLOCKED_IDENTIFIERS.has(name)) {
      throw new SandboxSecurityError("blocked_identifier", `Blocked identifier "${name}" in sandbox`);
    }
  }

  private assertAllowedProp(name: string): void {
    if (BLOCKED_PROPERTIES.has(name)) {
      throw new SandboxSecurityError("blocked_property", `Blocked property "${name}" in sandbox`);
    }
  }

  parseFullExpr(): SandboxExpr {
    const expr = this.expr(0);
    if (this.p < this.toks.length) {
      throw new SandboxSecurityError("syntax_error", "Unexpected trailing tokens in expression");
    }
    return expr;
  }

  parseStatements(untilBrace = false): SandboxStmt[] {
    const stmts: SandboxStmt[] = [];
    while (this.p < this.toks.length) {
      if (untilBrace && this.isOp("}")) break;
      if (this.isOp(";")) {
        this.p++;
        continue;
      }
      stmts.push(this.stmt(0));
      if (this.isOp(";")) this.p++;
    }
    return stmts;
  }

  private stmt(d: number): SandboxStmt {
    const t = this.peek();
    if (!t) throw new SandboxSecurityError("syntax_error", "Unexpected end of block");
    if (t.t === "id" && BLOCKED_LOOP_KEYWORDS.has(t.v)) {
      throw new SandboxSecurityError("blocked_syntax", `Blocked keyword "${t.v}" in sandbox`);
    }
    if (this.isId("const") || this.isId("let")) {
      this.p++;
      const nameTok = this.peek();
      if (!nameTok || nameTok.t !== "id") throw new SandboxSecurityError("syntax_error", "Expected variable name");
      this.assertAllowedId(nameTok.v);
      this.p++;
      this.expectOp("=");
      const init = this.expr(d + 1);
      return this.mk({ k: "var", name: nameTok.v, init }, d);
    }
    if (this.isId("return")) {
      this.p++;
      if (this.p >= this.toks.length || this.isOp(";") || this.isOp("}")) {
        return this.mk({ k: "return" }, d);
      }
      return this.mk({ k: "return", expr: this.expr(d + 1) }, d);
    }
    if (this.isId("if")) {
      this.p++;
      this.expectOp("(");
      const test = this.expr(d + 1);
      this.expectOp(")");
      const then = this.blockOrSingle(d + 1);
      let alt: SandboxStmt[] | undefined;
      if (this.isId("else")) {
        this.p++;
        alt = this.blockOrSingle(d + 1);
      }
      return this.mk({ k: "if", test, then, alt }, d);
    }
    // Assignment: `x = expr` or `x += expr`
    if (t.t === "id" && (this.isOp("=", 1) || this.isOp("+=", 1) || this.isOp("-=", 1) || this.isOp("*=", 1) || this.isOp("/=", 1))) {
      this.assertAllowedId(t.v);
      this.p++;
      const op = (this.toks[this.p++] as { v: string }).v;
      const rhs = this.expr(d + 1);
      const val: SandboxExpr =
        op === "="
          ? rhs
          : this.mk({ k: "bin" as const, op: op[0], a: { k: "id" as const, name: t.v }, b: rhs }, d + 1);
      return this.mk({ k: "assign" as const, name: t.v, expr: val }, d);
    }
    const e = this.expr(d + 1);
    return this.mk({ k: "expr", expr: e }, d);
  }

  private blockOrSingle(d: number): SandboxStmt[] {
    if (this.isOp("{")) {
      this.p++;
      const list = this.parseStatements(true);
      this.expectOp("}");
      return list;
    }
    return [this.stmt(d + 1)];
  }

  private expr(d: number): SandboxExpr {
    // Check for arrow function: `x => ...` or `(a, b) => ...` or `() => ...`
    const saved = this.p;
    const arrow = this.tryArrow(d);
    if (arrow) return arrow;
    this.p = saved;
    return this.ternary(d);
  }

  private tryArrow(d: number): SandboxExpr | null {
    const t = this.peek();
    if (!t) return null;
    let params: string[] | null = null;
    if (t.t === "id" && this.isOp("=>", 1)) {
      if (BLOCKED_IDENTIFIERS.has(t.v)) throw new SandboxSecurityError("blocked_identifier", `Blocked identifier "${t.v}"`);
      params = [t.v];
      this.p += 2;
    } else if (this.isOp("(")) {
      this.p++;
      const list: string[] = [];
      let valid = true;
      if (!this.isOp(")")) {
        for (;;) {
          const pt = this.peek();
          if (!pt || pt.t !== "id") {
            valid = false;
            break;
          }
          if (BLOCKED_IDENTIFIERS.has(pt.v)) throw new SandboxSecurityError("blocked_identifier", `Blocked identifier "${pt.v}"`);
          list.push(pt.v);
          this.p++;
          if (this.isOp(",")) {
            this.p++;
            continue;
          }
          break;
        }
      }
      if (valid && this.isOp(")") && this.isOp("=>", 1)) {
        this.p += 2;
        params = list;
      }
    }
    if (!params) return null;
    if (this.isOp("{")) {
      this.p++;
      const body = this.parseStatements(true);
      this.expectOp("}");
      return this.mk({ k: "arrow", params, body }, d);
    }
    const body = this.expr(d + 1);
    return this.mk({ k: "arrow", params, body }, d);
  }

  private ternary(d: number): SandboxExpr {
    const c = this.binary(1, d + 1);
    if (this.isOp("?")) {
      this.p++;
      const a = this.expr(d + 1);
      this.expectOp(":");
      const b = this.expr(d + 1);
      return this.mk({ k: "tern", c, a, b }, d);
    }
    return c;
  }

  private binary(minPrec: number, d: number): SandboxExpr {
    let left = this.unary(d + 1);
    for (;;) {
      const t = this.peek();
      if (!t || t.t !== "op") break;
      const prec = BIN_PREC[t.v];
      if (prec === undefined || prec < minPrec) break;
      this.p++;
      const right = this.binary(prec + 1, d + 1);
      left = this.mk({ k: "bin", op: t.v, a: left, b: right }, d);
    }
    return left;
  }

  private unary(d: number): SandboxExpr {
    if (this.isOp("-") || this.isOp("+") || this.isOp("!")) {
      const op = (this.toks[this.p++] as { v: "-" | "+" | "!" }).v;
      return this.mk({ k: "un", op, a: this.unary(d + 1) }, d);
    }
    if (this.isId("typeof")) {
      this.p++;
      return this.mk({ k: "un", op: "typeof", a: this.unary(d + 1) }, d);
    }
    return this.power(d);
  }

  private power(d: number): SandboxExpr {
    const base = this.postfix(d + 1);
    if (this.isOp("**")) {
      this.p++;
      return this.mk({ k: "bin", op: "**", a: base, b: this.unary(d + 1) }, d);
    }
    return base;
  }

  private postfix(d: number): SandboxExpr {
    let node = this.primary(d + 1);
    for (;;) {
      if (this.isOp(".") || this.isOp("?.")) {
        const optional = this.isOp("?.");
        this.p++;
        if (optional && this.isOp("[")) {
          this.p++;
          const idx = this.expr(d + 1);
          this.expectOp("]");
          node = this.mk({ k: "idx", o: node, i: idx, optional: true }, d);
          continue;
        }
        const prop = this.peek();
        if (!prop || prop.t !== "id") throw new SandboxSecurityError("syntax_error", "Expected property name");
        this.assertAllowedProp(prop.v);
        this.p++;
        node = this.mk({ k: "mem", o: node, prop: prop.v, optional }, d);
      } else if (this.isOp("[")) {
        this.p++;
        const i = this.expr(d + 1);
        this.expectOp("]");
        node = this.mk({ k: "idx", o: node, i }, d);
      } else if (this.isOp("(")) {
        this.p++;
        const args: SandboxExpr[] = [];
        if (!this.isOp(")")) {
          for (;;) {
            args.push(this.expr(d + 1));
            if (this.isOp(",")) {
              this.p++;
              if (this.isOp(")")) break;
              continue;
            }
            break;
          }
        }
        this.expectOp(")");
        node = this.mk({ k: "call", callee: node, args }, d);
      } else {
        break;
      }
    }
    return node;
  }

  private primary(d: number): SandboxExpr {
    const t = this.peek();
    if (!t) throw new SandboxSecurityError("syntax_error", "Unexpected end of expression");
    this.p++;

    if (t.t === "num") return this.mk({ k: "num", v: t.v }, d);
    if (t.t === "str") return this.mk({ k: "str", v: t.v }, d);
    if (t.t === "tpl") return this.mk({ k: "tpl", parts: parseTemplateParts(t.raw) }, d);
    if (t.t === "id") {
      if (t.v === "true") return this.mk({ k: "lit", v: true }, d);
      if (t.v === "false") return this.mk({ k: "lit", v: false }, d);
      if (t.v === "null") return this.mk({ k: "lit", v: null }, d);
      if (t.v === "undefined") return this.mk({ k: "lit", v: undefined }, d);
      if (BLOCKED_LOOP_KEYWORDS.has(t.v)) {
        throw new SandboxSecurityError("blocked_syntax", `Blocked keyword "${t.v}" in sandbox`);
      }
      this.assertAllowedId(t.v);
      return this.mk({ k: "id", name: t.v }, d);
    }
    if (t.v === "(") {
      const inner = this.expr(d + 1);
      this.expectOp(")");
      return inner;
    }
    if (t.v === "[") {
      const items: Array<{ spread?: boolean; expr: SandboxExpr }> = [];
      if (!this.isOp("]")) {
        for (;;) {
          if (this.isOp("...")) {
            this.p++;
            items.push({ spread: true, expr: this.expr(d + 1) });
          } else {
            items.push({ expr: this.expr(d + 1) });
          }
          if (this.isOp(",")) {
            this.p++;
            if (this.isOp("]")) break;
            continue;
          }
          break;
        }
      }
      this.expectOp("]");
      return this.mk({ k: "arr", items }, d);
    }
    if (t.v === "{") {
      const entries: Array<{ spread?: boolean; key?: string; expr: SandboxExpr }> = [];
      if (!this.isOp("}")) {
        for (;;) {
          if (this.isOp("...")) {
            this.p++;
            entries.push({ spread: true, expr: this.expr(d + 1) });
          } else {
            const kt = this.peek();
            if (!kt || (kt.t !== "id" && kt.t !== "str" && kt.t !== "num")) {
              throw new SandboxSecurityError("syntax_error", "Expected object key");
            }
            const key = String(kt.v);
            this.assertAllowedProp(key);
            this.p++;
            if (this.isOp(":")) {
              this.p++;
              entries.push({ key, expr: this.expr(d + 1) });
            } else if (kt.t === "id") {
              this.assertAllowedId(key);
              entries.push({ key, expr: this.mk({ k: "id", name: key }, d + 1) });
            } else {
              throw new SandboxSecurityError("syntax_error", "Expected ':' after object key");
            }
          }
          if (this.isOp(",")) {
            this.p++;
            if (this.isOp("}")) break;
            continue;
          }
          break;
        }
      }
      this.expectOp("}");
      return this.mk({ k: "obj", entries }, d);
    }
    throw new SandboxSecurityError("syntax_error", `Unexpected token "${t.v}"`);
  }
}

export function parseSandboxExpr(src: string): SandboxExpr {
  return new Parser(tokenize(src)).parseFullExpr();
}

export function parseSandboxStatements(src: string): SandboxStmt[] {
  return new Parser(tokenize(src)).parseStatements(false);
}

// ── Evaluator ───────────────────────────────────────────────────────────────

export interface SandboxHostCallbacks {
  setState?: (name: string, nextValue: SandboxValue) => void;
  sendPrompt?: (text: string) => void;
  copyText?: (text: string) => void;
  formatter?: LiveFormatter;
  currency?: string;
}

class ReturnSignal {
  constructor(readonly value: SandboxValue) {}
}

function isSandboxClosure(v: SandboxValue): v is SandboxClosure {
  return v !== null && typeof v === "object" && !Array.isArray(v) && (v as SandboxClosure).__sandboxFn === true;
}

function isPlainObject(v: SandboxValue): v is { [key: string]: SandboxValue } {
  return v !== null && typeof v === "object" && !Array.isArray(v) && !isSandboxClosure(v);
}

function clampString(s: string): string {
  return s.length > SANDBOX_LIMITS.maxStringChars ? s.slice(0, SANDBOX_LIMITS.maxStringChars) : s;
}

function truthy(v: SandboxValue): boolean {
  return Boolean(v);
}

function stringifyVal(v: SandboxValue): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "string") return v;
  if (typeof v === "number") return Number.isFinite(v) ? canonicalNumberString(v) : "";
  if (typeof v === "boolean") return v ? "true" : "false";
  if (Array.isArray(v)) return v.map(stringifyVal).join(", ");
  return "";
}

/** Tagged built-in namespace sentinel — never exposes raw JS globals or prototypes. */
const BUILTIN_NS = Symbol("sandbox-builtin");
type BuiltinRef = { [BUILTIN_NS]: string };

function isBuiltinRef(v: unknown): v is BuiltinRef {
  return v !== null && typeof v === "object" && BUILTIN_NS in (v as object);
}

const SAFE_NAMESPACES: ReadonlySet<string> = new Set(["Math", "Number", "String", "Boolean", "Array", "Object", "JSON", "host"]);

export class SandboxEvaluator {
  private steps = 0;
  private callDepth = 0;
  private readonly formatter: LiveFormatter;
  private readonly currency: string;

  constructor(
    private readonly baseEnv: Record<string, SandboxValue>,
    private readonly setters: ReadonlyMap<string, string>,
    private readonly callbacks: SandboxHostCallbacks = {},
  ) {
    this.formatter = callbacks.formatter ?? canonicalFormatter;
    this.currency = callbacks.currency ?? "USD";
  }

  private tick(n = 1): void {
    this.steps += n;
    if (this.steps > SANDBOX_LIMITS.maxSteps) {
      throw new SandboxSecurityError("budget_exceeded", "Sandbox execution step limit exceeded");
    }
  }

  evalExpr(node: SandboxExpr, locals?: Record<string, SandboxValue>): SandboxValue {
    const env: Record<string, SandboxValue> = Object.assign(Object.create(null), this.baseEnv, locals);
    return this.evalNode(node, env);
  }

  execStatements(stmts: SandboxStmt[], locals?: Record<string, SandboxValue>): SandboxValue {
    const env: Record<string, SandboxValue> = Object.assign(Object.create(null), this.baseEnv, locals);
    try {
      let last: SandboxValue = undefined;
      for (const s of stmts) {
        last = this.execStmt(s, env);
      }
      return last;
    } catch (e) {
      if (e instanceof ReturnSignal) return e.value;
      throw e;
    }
  }

  private execStmt(stmt: SandboxStmt, env: Record<string, SandboxValue>): SandboxValue {
    this.tick();
    switch (stmt.k) {
      case "var": {
        env[stmt.name] = this.evalNode(stmt.init, env);
        return undefined;
      }
      case "assign": {
        if (BLOCKED_IDENTIFIERS.has(stmt.name)) {
          throw new SandboxSecurityError("blocked_identifier", `Blocked assignment to "${stmt.name}"`);
        }
        env[stmt.name] = this.evalNode(stmt.expr, env);
        return env[stmt.name];
      }
      case "if": {
        const branch = truthy(this.evalNode(stmt.test, env)) ? stmt.then : stmt.alt;
        if (branch) {
          for (const s of branch) this.execStmt(s, env);
        }
        return undefined;
      }
      case "return": {
        throw new ReturnSignal(stmt.expr ? this.evalNode(stmt.expr, env) : undefined);
      }
      case "expr":
        return this.evalNode(stmt.expr, env);
    }
  }

  private evalNode(node: SandboxExpr, env: Record<string, SandboxValue>): SandboxValue {
    this.tick();
    switch (node.k) {
      case "num":
        return Number.isFinite(node.v) ? node.v : null;
      case "str":
        return clampString(node.v);
      case "lit":
        return node.v;
      case "tpl": {
        let out = "";
        for (const p of node.parts) {
          out += typeof p === "string" ? p : stringifyVal(this.evalNode(p, env));
          if (out.length > SANDBOX_LIMITS.maxStringChars) {
            return out.slice(0, SANDBOX_LIMITS.maxStringChars);
          }
        }
        return out;
      }
      case "arr": {
        const res: SandboxValue[] = [];
        for (const item of node.items) {
          const val = this.evalNode(item.expr, env);
          if (item.spread) {
            if (!Array.isArray(val)) continue;
            if (res.length + val.length > SANDBOX_LIMITS.maxArrayLength) {
              throw new SandboxSecurityError("budget_exceeded", "Array length limit exceeded");
            }
            this.tick(val.length);
            res.push(...val);
          } else {
            if (res.length + 1 > SANDBOX_LIMITS.maxArrayLength) {
              throw new SandboxSecurityError("budget_exceeded", "Array length limit exceeded");
            }
            res.push(val);
          }
        }
        return res;
      }
      case "obj": {
        const res: { [key: string]: SandboxValue } = Object.create(null);
        for (const entry of node.entries) {
          const val = this.evalNode(entry.expr, env);
          if (entry.spread) {
            if (isPlainObject(val)) {
              for (const k of Object.keys(val)) {
                if (!BLOCKED_PROPERTIES.has(k)) res[k] = val[k];
              }
            }
          } else if (entry.key && !BLOCKED_PROPERTIES.has(entry.key)) {
            res[entry.key] = val;
          }
        }
        return res;
      }
      case "id": {
        if (BLOCKED_IDENTIFIERS.has(node.name)) {
          throw new SandboxSecurityError("blocked_identifier", `Blocked identifier "${node.name}"`);
        }
        if (Object.prototype.hasOwnProperty.call(env, node.name)) return env[node.name];
        if (node.name === "pi") return Math.PI;
        if (node.name === "e") return Math.E;
        if (SAFE_NAMESPACES.has(node.name)) return { [BUILTIN_NS]: node.name } as unknown as SandboxValue;
        return undefined;
      }
      case "un": {
        const a = this.evalNode(node.a, env);
        if (node.op === "!") return !truthy(a);
        if (node.op === "typeof") {
          if (a === null) return "object";
          if (isSandboxClosure(a)) return "function";
          return typeof a;
        }
        if (node.op === "-") return typeof a === "number" ? -a : Number(a) * -1;
        return Number(a);
      }
      case "tern":
        return truthy(this.evalNode(node.c, env)) ? this.evalNode(node.a, env) : this.evalNode(node.b, env);
      case "bin": {
        if (node.op === "&&") {
          const a = this.evalNode(node.a, env);
          return truthy(a) ? this.evalNode(node.b, env) : a;
        }
        if (node.op === "||") {
          const a = this.evalNode(node.a, env);
          return truthy(a) ? a : this.evalNode(node.b, env);
        }
        if (node.op === "??") {
          const a = this.evalNode(node.a, env);
          return a !== null && a !== undefined ? a : this.evalNode(node.b, env);
        }
        const a = this.evalNode(node.a, env);
        const b = this.evalNode(node.b, env);
        switch (node.op) {
          case "===": return a === b;
          case "!==": return a !== b;
          case "==": return a == b;
          case "!=": return a != b;
          case "<": return typeof a === "number" && typeof b === "number" ? a < b : typeof a === "string" && typeof b === "string" ? a < b : false;
          case "<=": return typeof a === "number" && typeof b === "number" ? a <= b : typeof a === "string" && typeof b === "string" ? a <= b : false;
          case ">": return typeof a === "number" && typeof b === "number" ? a > b : typeof a === "string" && typeof b === "string" ? a > b : false;
          case ">=": return typeof a === "number" && typeof b === "number" ? a >= b : typeof a === "string" && typeof b === "string" ? a >= b : false;
          case "+":
            if (typeof a === "string" || typeof b === "string") return clampString(stringifyVal(a) + stringifyVal(b));
            if (typeof a === "number" && typeof b === "number") return Number.isFinite(a + b) ? a + b : null;
            return null;
          case "-":
            return typeof a === "number" && typeof b === "number" && Number.isFinite(a - b) ? a - b : null;
          case "*":
            return typeof a === "number" && typeof b === "number" && Number.isFinite(a * b) ? a * b : null;
          case "/":
            return typeof a === "number" && typeof b === "number" && b !== 0 && Number.isFinite(a / b) ? a / b : null;
          case "%":
            return typeof a === "number" && typeof b === "number" && b !== 0 && Number.isFinite(a % b) ? a % b : null;
          case "**": {
            if (typeof a !== "number" || typeof b !== "number") return null;
            const r = Math.pow(a, b);
            return Number.isFinite(r) ? r : null;
          }
          default:
            return null;
        }
      }
      case "mem": {
        if (BLOCKED_PROPERTIES.has(node.prop)) {
          throw new SandboxSecurityError("blocked_property", `Blocked property "${node.prop}"`);
        }
        const o = this.evalNode(node.o, env);
        if (o === null || o === undefined) {
          if (node.optional) return undefined;
          return undefined;
        }
        if (isBuiltinRef(o)) {
          return { [BUILTIN_NS]: `${o[BUILTIN_NS]}.${node.prop}` } as unknown as SandboxValue;
        }
        if (Array.isArray(o)) {
          if (node.prop === "length") return o.length;
          return undefined;
        }
        if (typeof o === "string") {
          if (node.prop === "length") return o.length;
          return undefined;
        }
        if (isPlainObject(o)) {
          return Object.prototype.hasOwnProperty.call(o, node.prop) ? o[node.prop] : undefined;
        }
        return undefined;
      }
      case "idx": {
        const o = this.evalNode(node.o, env);
        const i = this.evalNode(node.i, env);
        if (o === null || o === undefined) return undefined;
        if (typeof i === "string" && BLOCKED_PROPERTIES.has(i)) {
          throw new SandboxSecurityError("blocked_property", `Blocked computed property "${i}"`);
        }
        if (Array.isArray(o) && typeof i === "number") {
          const k = Math.trunc(i);
          return k >= 0 && k < o.length ? o[k] : undefined;
        }
        if (typeof o === "string" && typeof i === "number") {
          const k = Math.trunc(i);
          return k >= 0 && k < o.length ? o[k] : undefined;
        }
        if (isPlainObject(o) && typeof i === "string") {
          return Object.prototype.hasOwnProperty.call(o, i) ? o[i] : undefined;
        }
        return undefined;
      }
      case "arrow": {
        // Snapshot current lexical env safely
        const captured: Record<string, SandboxValue> = Object.assign(Object.create(null), env);
        return { __sandboxFn: true, params: node.params, body: node.body, env: captured };
      }
      case "call":
        return this.evalCall(node, env);
    }
  }

  private invokeClosure(fn: SandboxClosure, args: SandboxValue[]): SandboxValue {
    if (++this.callDepth > SANDBOX_LIMITS.maxCallDepth) {
      throw new SandboxSecurityError("budget_exceeded", "Max call stack depth exceeded");
    }
    try {
      const localEnv: Record<string, SandboxValue> = Object.assign(Object.create(null), this.baseEnv, fn.env);
      fn.params.forEach((p, idx) => {
        localEnv[p] = args[idx];
      });
      if (Array.isArray(fn.body)) {
        try {
          let last: SandboxValue = undefined;
          for (const s of fn.body) last = this.execStmt(s, localEnv);
          return last;
        } catch (e) {
          if (e instanceof ReturnSignal) return e.value;
          throw e;
        }
      }
      return this.evalNode(fn.body, localEnv);
    } finally {
      this.callDepth--;
    }
  }

  private evalCall(node: Extract<SandboxExpr, { k: "call" }>, env: Record<string, SandboxValue>): SandboxValue {
    this.tick();
    // 1. Method call on receiver: `obj.method(args)`
    if (node.callee.k === "mem") {
      if (BLOCKED_PROPERTIES.has(node.callee.prop)) {
        throw new SandboxSecurityError("blocked_property", `Blocked method "${node.callee.prop}"`);
      }
      const recv = this.evalNode(node.callee.o, env);
      const args = node.args.map((a) => this.evalNode(a, env));
      if (isBuiltinRef(recv)) {
        return this.callNamespaceMethod(recv[BUILTIN_NS], node.callee.prop, args);
      }
      if (Array.isArray(recv)) return this.callArrayMethod(recv, node.callee.prop, args);
      if (typeof recv === "string") return this.callStringMethod(recv, node.callee.prop, args);
      if (typeof recv === "number") return this.callNumberMethod(recv, node.callee.prop, args);
      if (isPlainObject(recv) && Object.prototype.hasOwnProperty.call(recv, node.callee.prop)) {
        const maybeFn = recv[node.callee.prop];
        if (isSandboxClosure(maybeFn)) return this.invokeClosure(maybeFn, args);
      }
      return undefined;
    }

    // 2. Direct identifier call: state setter (`setTip(...)`), helper function, or closure
    if (node.callee.k === "id") {
      const name = node.callee.name;
      if (BLOCKED_IDENTIFIERS.has(name)) {
        throw new SandboxSecurityError("blocked_identifier", `Blocked call "${name}"`);
      }
      const args = node.args.map((a) => this.evalNode(a, env));

      // State setter hook
      const stateKey = this.setters.get(name);
      if (stateKey !== undefined) {
        const arg0 = args[0];
        const prev = Object.prototype.hasOwnProperty.call(this.baseEnv, stateKey) ? this.baseEnv[stateKey] : env[stateKey];
        const nextVal = isSandboxClosure(arg0) ? this.invokeClosure(arg0, [prev]) : arg0;
        this.baseEnv[stateKey] = nextVal;
        env[stateKey] = nextVal;
        this.callbacks.setState?.(stateKey, nextVal);
        return nextVal;
      }

      // Closure in env
      if (Object.prototype.hasOwnProperty.call(env, name) && isSandboxClosure(env[name])) {
        return this.invokeClosure(env[name] as SandboxClosure, args);
      }

      // Built-in pure helper functions
      return this.callPureHelper(name, args);
    }

    // 3. Computed/IIFE closure call
    const callee = this.evalNode(node.callee, env);
    const args = node.args.map((a) => this.evalNode(a, env));
    if (isSandboxClosure(callee)) return this.invokeClosure(callee, args);
    return undefined;
  }

  private callNamespaceMethod(ns: string, method: string, args: SandboxValue[]): SandboxValue {
    const num = (i: number) => (typeof args[i] === "number" ? (args[i] as number) : Number(args[i]));
    if (ns === "Math") {
      const nums = () => args.map((v) => Number(v)).filter((n) => Number.isFinite(n));
      switch (method) {
        case "abs": return Math.abs(num(0));
        case "round": return Math.round(num(0));
        case "floor": return Math.floor(num(0));
        case "ceil": return Math.ceil(num(0));
        case "sqrt": return num(0) >= 0 ? Math.sqrt(num(0)) : null;
        case "pow": return Math.pow(num(0), num(1));
        case "min": { const xs = nums(); return xs.length ? Math.min(...xs) : null; }
        case "max": { const xs = nums(); return xs.length ? Math.max(...xs) : null; }
        case "exp": return Math.exp(num(0));
        case "log": return num(0) > 0 ? Math.log(num(0)) : null;
        case "log10": return num(0) > 0 ? Math.log10(num(0)) : null;
        case "sin": return Math.sin(num(0));
        case "cos": return Math.cos(num(0));
        case "tan": return Math.tan(num(0));
        case "sign": return Math.sign(num(0));
        case "trunc": return Math.trunc(num(0));
        default: return null;
      }
    }
    if (ns === "Number") {
      switch (method) {
        case "isFinite": return typeof args[0] === "number" && Number.isFinite(args[0]);
        case "isNaN": return typeof args[0] === "number" && Number.isNaN(args[0]);
        case "parseFloat": return Number.parseFloat(String(args[0] ?? ""));
        case "parseInt": return Number.parseInt(String(args[0] ?? ""), typeof args[1] === "number" ? args[1] : 10);
        default: return null;
      }
    }
    if (ns === "Array" && method === "isArray") return Array.isArray(args[0]);
    if (ns === "Object") {
      const obj = args[0];
      if (!isPlainObject(obj)) return [];
      switch (method) {
        case "keys": return Object.keys(obj);
        case "values": return Object.values(obj);
        case "entries": return Object.entries(obj).map(([k, v]) => [k, v]);
        case "fromEntries": {
          if (!Array.isArray(args[0])) return Object.create(null);
          const out: Record<string, SandboxValue> = Object.create(null);
          for (const pair of args[0].slice(0, SANDBOX_LIMITS.maxArrayLength)) {
            if (Array.isArray(pair) && typeof pair[0] === "string" && !BLOCKED_PROPERTIES.has(pair[0])) {
              out[pair[0]] = pair[1];
            }
          }
          return out;
        }
        default: return null;
      }
    }
    if (ns === "JSON" && method === "stringify") {
      try {
        return clampString(JSON.stringify(args[0]) ?? "");
      } catch {
        return "";
      }
    }
    if (ns === "host") {
      if (method === "sendPrompt" && typeof args[0] === "string") {
        this.callbacks.sendPrompt?.(clampString(args[0]));
        return true;
      }
      if (method === "copy" && typeof args[0] === "string") {
        this.callbacks.copyText?.(clampString(args[0]));
        return true;
      }
      throw new SandboxSecurityError("blocked_property", `Blocked host method "${method}"`);
    }
    return undefined;
  }

  private callArrayMethod(arr: SandboxValue[], method: string, args: SandboxValue[]): SandboxValue {
    this.tick(arr.length);
    switch (method) {
      case "map": {
        const fn = args[0];
        if (!isSandboxClosure(fn)) return [];
        const out: SandboxValue[] = [];
        for (let i = 0; i < arr.length && i < SANDBOX_LIMITS.maxArrayLength; i++) {
          out.push(this.invokeClosure(fn, [arr[i], i, arr]));
        }
        return out;
      }
      case "filter": {
        const fn = args[0];
        if (!isSandboxClosure(fn)) return [];
        const out: SandboxValue[] = [];
        for (let i = 0; i < arr.length; i++) {
          if (truthy(this.invokeClosure(fn, [arr[i], i, arr]))) out.push(arr[i]);
        }
        return out;
      }
      case "reduce": {
        const fn = args[0];
        if (!isSandboxClosure(fn)) return null;
        let acc: SandboxValue = args.length > 1 ? args[1] : arr[0];
        const start = args.length > 1 ? 0 : 1;
        for (let i = start; i < arr.length; i++) {
          acc = this.invokeClosure(fn, [acc, arr[i], i, arr]);
        }
        return acc;
      }
      case "find": {
        const fn = args[0];
        if (!isSandboxClosure(fn)) return undefined;
        for (let i = 0; i < arr.length; i++) {
          if (truthy(this.invokeClosure(fn, [arr[i], i, arr]))) return arr[i];
        }
        return undefined;
      }
      case "findIndex": {
        const fn = args[0];
        if (!isSandboxClosure(fn)) return -1;
        for (let i = 0; i < arr.length; i++) {
          if (truthy(this.invokeClosure(fn, [arr[i], i, arr]))) return i;
        }
        return -1;
      }
      case "some": {
        const fn = args[0];
        if (!isSandboxClosure(fn)) return false;
        for (let i = 0; i < arr.length; i++) {
          if (truthy(this.invokeClosure(fn, [arr[i], i, arr]))) return true;
        }
        return false;
      }
      case "every": {
        const fn = args[0];
        if (!isSandboxClosure(fn)) return false;
        for (let i = 0; i < arr.length; i++) {
          if (!truthy(this.invokeClosure(fn, [arr[i], i, arr]))) return false;
        }
        return true;
      }
      case "includes":
        return arr.includes(args[0]);
      case "indexOf":
        return arr.indexOf(args[0]);
      case "slice": {
        const s = typeof args[0] === "number" ? args[0] : undefined;
        const e = typeof args[1] === "number" ? args[1] : undefined;
        return arr.slice(s, e);
      }
      case "concat": {
        const out = [...arr];
        for (const a of args) {
          if (Array.isArray(a)) out.push(...a);
          else out.push(a);
          if (out.length > SANDBOX_LIMITS.maxArrayLength) {
            throw new SandboxSecurityError("budget_exceeded", "Array length limit exceeded");
          }
        }
        return out;
      }
      case "join":
        return clampString(arr.map(stringifyVal).join(typeof args[0] === "string" ? args[0] : ","));
      case "reverse":
        return [...arr].reverse();
      case "sort": {
        const fn = args[0];
        const copy = [...arr];
        if (isSandboxClosure(fn)) {
          copy.sort((a, b) => {
            const r = this.invokeClosure(fn, [a, b]);
            return typeof r === "number" ? r : 0;
          });
        } else {
          copy.sort((a, b) => stringifyVal(a).localeCompare(stringifyVal(b)));
        }
        return copy;
      }
      default:
        return undefined;
    }
  }

  private callStringMethod(str: string, method: string, args: SandboxValue[]): SandboxValue {
    this.tick();
    switch (method) {
      case "trim": return str.trim();
      case "toLowerCase": return str.toLowerCase();
      case "toUpperCase": return str.toUpperCase();
      case "slice": return str.slice(typeof args[0] === "number" ? args[0] : undefined, typeof args[1] === "number" ? args[1] : undefined);
      case "substring": return str.substring(typeof args[0] === "number" ? args[0] : 0, typeof args[1] === "number" ? args[1] : undefined);
      case "split": {
        const sep = typeof args[0] === "string" ? args[0] : "";
        return str.split(sep).slice(0, SANDBOX_LIMITS.maxArrayLength);
      }
      case "replace": {
        const find = typeof args[0] === "string" ? args[0] : "";
        const rep = typeof args[1] === "string" ? args[1] : "";
        return clampString(str.replace(find, rep));
      }
      case "startsWith": return typeof args[0] === "string" && str.startsWith(args[0]);
      case "endsWith": return typeof args[0] === "string" && str.endsWith(args[0]);
      case "includes": return typeof args[0] === "string" && str.includes(args[0]);
      case "padStart": return clampString(str.padStart(Math.min(200, Number(args[0]) || 0), typeof args[1] === "string" ? args[1] : " "));
      case "padEnd": return clampString(str.padEnd(Math.min(200, Number(args[0]) || 0), typeof args[1] === "string" ? args[1] : " "));
      case "repeat": return clampString(str.repeat(Math.max(0, Math.min(100, Math.trunc(Number(args[0]) || 0)))));
      default: return undefined;
    }
  }

  private callNumberMethod(num: number, method: string, args: SandboxValue[]): SandboxValue {
    this.tick();
    if (!Number.isFinite(num)) return "";
    switch (method) {
      case "toFixed": {
        const d = Math.max(0, Math.min(10, Math.trunc(Number(args[0]) || 0)));
        return num.toFixed(d);
      }
      case "toLocaleString":
        return this.formatter.number(num, "number", { currency: this.currency });
      case "toPrecision": {
        const p = Math.max(1, Math.min(12, Math.trunc(Number(args[0]) || 4)));
        return num.toPrecision(p);
      }
      default:
        return undefined;
    }
  }

  private callPureHelper(name: string, args: SandboxValue[]): SandboxValue {
    const nums = (list: SandboxValue[]): number[] => {
      const flat = list.length === 1 && Array.isArray(list[0]) ? list[0] : list;
      this.tick(flat.length);
      return flat.filter((v): v is number => typeof v === "number" && Number.isFinite(v));
    };
    const n = (i: number) => (typeof args[i] === "number" && Number.isFinite(args[i]) ? (args[i] as number) : null);
    switch (name) {
      case "Number": return Number(args[0]);
      case "String": return clampString(stringifyVal(args[0]));
      case "Boolean": return truthy(args[0]);
      case "sum": return nums(args).reduce((a, b) => a + b, 0);
      case "avg": { const xs = nums(args); return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null; }
      case "min": { const xs = nums(args); return xs.length ? Math.min(...xs) : null; }
      case "max": { const xs = nums(args); return xs.length ? Math.max(...xs) : null; }
      case "count": return Array.isArray(args[0]) ? args[0].length : args[0] == null ? 0 : 1;
      case "len": return Array.isArray(args[0]) || typeof args[0] === "string" ? args[0].length : null;
      case "round": { const x = n(0); return x === null ? null : roundHalfAway(x, n(1) ?? 0); }
      case "floor": { const x = n(0); return x === null ? null : Math.floor(x); }
      case "ceil": { const x = n(0); return x === null ? null : Math.ceil(x); }
      case "abs": { const x = n(0); return x === null ? null : Math.abs(x); }
      case "sqrt": { const x = n(0); return x !== null && x >= 0 ? Math.sqrt(x) : null; }
      case "clamp": {
        const [x, lo, hi] = [n(0), n(1), n(2)];
        return x === null || lo === null || hi === null ? null : Math.min(Math.max(x, lo), hi);
      }
      case "range": {
        const [from, to] = [n(0), n(1)];
        const step = n(2) ?? 1;
        if (from === null || to === null) return [];
        return liveRange(from, to, step, (k) => this.tick(k)) ?? [];
      }
      case "pmt": {
        const [r, nper, pv] = [n(0), n(1), n(2)];
        if (r === null || nper === null || pv === null || nper <= 0) return null;
        return r === 0 ? pv / nper : (pv * r) / (1 - Math.pow(1 + r, -nper));
      }
      case "fv": {
        const [r, nper, pay] = [n(0), n(1), n(2)];
        const pv = n(3) ?? 0;
        if (r === null || nper === null || pay === null) return null;
        if (r === 0) return pv + pay * nper;
        const g = Math.pow(1 + r, nper);
        return pv * g + (pay * (g - 1)) / r;
      }
      case "normpdf": {
        const [x, mean, sd] = [n(0), n(1), n(2)];
        if (x === null || mean === null || sd === null || sd <= 0) return null;
        return Math.exp(-0.5 * Math.pow((x - mean) / sd, 2)) / (sd * Math.sqrt(2 * Math.PI));
      }
      case "normcdf": {
        const [x, mean, sd] = [n(0), n(1), n(2)];
        if (x === null || mean === null || sd === null || sd <= 0) return null;
        return 0.5 * (1 + erf((x - mean) / (sd * Math.SQRT2)));
      }
      case "days": {
        const a = typeof args[0] === "string" ? parseISODate(args[0]) : null;
        const b = typeof args[1] === "string" ? parseISODate(args[1]) : null;
        return a && b ? daysFromCivil(b.year, b.month, b.day) - daysFromCivil(a.year, a.month, a.day) : null;
      }
      case "addDays": {
        const a = typeof args[0] === "string" ? parseISODate(args[0]) : null;
        const k = n(1);
        return a && k !== null ? civilFromDays(daysFromCivil(a.year, a.month, a.day) + Math.trunc(k)) : null;
      }
      case "fmt": {
        const x = args[0];
        const kind = typeof args[1] === "string" && isLiveFormat(args[1]) ? args[1] : "number";
        const digits = n(2) ?? undefined;
        if (kind === "date") return typeof x === "string" ? this.formatter.date(x) : "–";
        if (typeof x !== "number") return "–";
        return this.formatter.number(x, kind, { currency: this.currency, digits });
      }
      case "where": {
        const list = args[0];
        const field = typeof args[1] === "string" ? args[1] : "";
        if (!Array.isArray(list) || !field || BLOCKED_PROPERTIES.has(field)) return [];
        this.tick(list.length);
        if (args.length >= 4 && typeof args[2] === "string") {
          const op = args[2];
          const target = args[3];
          return list.filter((row) => {
            if (!isPlainObject(row)) return false;
            const v = row[field];
            if (op === "!=") return v !== target;
            if (typeof v === "number" && typeof target === "number") {
              if (op === "<") return v < target;
              if (op === "<=") return v <= target;
              if (op === ">") return v > target;
              if (op === ">=") return v >= target;
            }
            return v === target;
          });
        }
        return list.filter((row) => isPlainObject(row) && row[field] === args[2]);
      }
      case "sortBy": {
        const list = args[0];
        const field = typeof args[1] === "string" ? args[1] : "";
        const desc = Boolean(args[2]);
        if (!Array.isArray(list) || !field || BLOCKED_PROPERTIES.has(field)) return [];
        this.tick(list.length);
        return [...list].sort((a, b) => {
          const va = isPlainObject(a) ? a[field] : undefined;
          const vb = isPlainObject(b) ? b[field] : undefined;
          let cmp = 0;
          if (typeof va === "number" && typeof vb === "number") cmp = va - vb;
          else cmp = stringifyVal(va).localeCompare(stringifyVal(vb));
          return desc ? -cmp : cmp;
        });
      }
      default:
        return undefined;
    }
  }
}

export function sandboxValueToDisplay(v: SandboxValue): string {
  return stringifyVal(v);
}
