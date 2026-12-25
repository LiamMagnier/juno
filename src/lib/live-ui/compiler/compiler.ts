/**
 * Incremental Streaming Compiler for Alevr's Intelligent Live UI
 * (MDX prose + inline JS `useState`/`useMemo`/handlers + whitelisted JSX primitives).
 *
 * Pure, dependency-free, deterministic, and security-hardened:
 * - Zero `eval` / `Function` / HTML execution.
 * - Auto-closes streaming MDX & JSX via `autoCloseMDX` so controls mount and
 *   respond immediately while later tokens are still streaming.
 * - Rejects dangerous HTML tags, event-injection attributes, `javascript:` URLs,
 *   and CSS `url(...)` exfiltration vectors at compile time.
 * - Extracts async `<Image query="..." />` and `<Map ... />` slots as soon as
 *   their start tags close so server/media resolution runs in parallel with streaming.
 */

import { autoCloseMDX } from "@/lib/live-ui/compiler/auto-close";
import {
  ALLOWED_PRIMITIVES,
  COMPILER_LIMITS,
  type AsyncSlotRef,
  type CompiledDerivedDecl,
  type CompiledHandler,
  type CompiledLiveProgram,
  type CompiledNode,
  type CompiledPropValue,
  type CompiledStateDecl,
  type CompileResult,
  type LivePrimitiveName,
} from "@/lib/live-ui/compiler/types";
import {
  BLOCKED_IDENTIFIERS,
  BLOCKED_PROPERTIES,
  parseSandboxExpr,
  parseSandboxStatements,
  SandboxSecurityError,
  type SandboxExpr,
  type SandboxStmt,
} from "@/lib/live-ui/runtime/sandbox-eval";

const PRIMITIVE_MAP: Record<string, LivePrimitiveName> = {
  ...Object.fromEntries(ALLOWED_PRIMITIVES.map((p) => [p.toLowerCase(), p])),
  // Friendly aliases models emit naturally
  row: "Stack",
  vstack: "Stack",
  hstack: "Stack",
  section: "Card",
  panel: "Card",
  stat: "Metric",
  kpi: "Metric",
  switch: "Toggle",
  textfield: "Input",
  dropdown: "Select",
  picker: "Select",
  separator: "Divider",
  hr: "Divider",
  alert: "Callout",
  note: "Callout",
  img: "Image",
  stops: "Map",
  route: "Map",
  h1: "Heading",
  h2: "Heading",
  h3: "Heading",
  p: "Text",
};

const DANGEROUS_TAGS = new Set([
  "script",
  "iframe",
  "object",
  "embed",
  "style",
  "link",
  "meta",
  "base",
  "form",
  "svg",
  "math",
  "template",
  "portal",
  "frame",
  "frameset",
]);

const DANGEROUS_PROPS = new Set([
  "dangerouslysetinnerhtml",
  "innerhtml",
  "outerhtml",
  "srcdoc",
  "onerror",
  "onload",
  "onmouseover",
  "onfocus",
  "onanimationstart",
  "style",
]);

const DANGEROUS_URL_RE = /^(?:javascript|vbscript|file|blob|data):/i;
const CSS_EXFIL_RE = /url\s*\(|@import|expression\s*\(/i;

function isSafeStringProp(propName: string, value: string): boolean {
  const lower = propName.toLowerCase();
  if (lower === "href" || lower === "src" || lower === "url" || lower === "action") {
    const normalized = value.replace(/[\u0000-\u001f\u007f\s]+/g, "");
    if (DANGEROUS_URL_RE.test(normalized)) return false;
    // Block arbitrary third-party image/link exfiltration URLs in Image/Map src
    if (lower === "src" && /^https?:/i.test(normalized)) return false;
  }
  if (CSS_EXFIL_RE.test(value)) return false;
  return true;
}

// ── Inline JS preamble parser (`useState`, `useMemo`, `const`, `function`) ──

interface ParsedPreamble {
  stateDecls: CompiledStateDecl[];
  derivedDecls: CompiledDerivedDecl[];
  handlers: Record<string, CompiledHandler>;
  diagnostics: string[];
}

function splitTopLevelDeclarations(code: string): string[] {
  const chunks: string[] = [];
  let buf = "";
  let paren = 0;
  let brace = 0;
  let bracket = 0;
  let quote: string | null = null;

  for (let i = 0; i < code.length; i++) {
    const ch = code[i];
    if (quote) {
      buf += ch;
      if (ch === "\\" && i + 1 < code.length) {
        buf += code[++i];
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === "/" && code[i + 1] === "/") {
      while (i < code.length && code[i] !== "\n") i++;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      buf += ch;
      continue;
    }
    if (ch === "(") paren++;
    else if (ch === ")") paren = Math.max(0, paren - 1);
    else if (ch === "{") brace++;
    else if (ch === "}") brace = Math.max(0, brace - 1);
    else if (ch === "[") bracket++;
    else if (ch === "]") bracket = Math.max(0, bracket - 1);

    if (paren === 0 && brace === 0 && bracket === 0 && (ch === ";" || ch === "\n")) {
      const trimmed = buf.trim();
      if (trimmed) chunks.push(trimmed);
      buf = "";
      continue;
    }
    buf += ch;
  }
  if (buf.trim()) chunks.push(buf.trim());
  return chunks;
}

function parsePreamble(jsBlocks: string[]): ParsedPreamble {
  const stateDecls: CompiledStateDecl[] = [];
  const derivedDecls: CompiledDerivedDecl[] = [];
  const handlers: Record<string, CompiledHandler> = {};
  const diagnostics: string[] = [];
  const seenNames = new Set<string>();

  for (const block of jsBlocks) {
    for (const stmt of splitTopLevelDeclarations(block)) {
      // 1. `const [x, setX] = useState(init)`
      const stateMatch = /^(?:const|let)\s*\[\s*([A-Za-z_][A-Za-z0-9_]*)\s*,\s*([A-Za-z_][A-Za-z0-9_]*)\s*\]\s*=\s*(?:React\.)?useState\s*\(([\s\S]*)\)\s*$/.exec(stmt);
      if (stateMatch) {
        const [, name, setter, rawInitial] = stateMatch;
        if (stateDecls.length >= COMPILER_LIMITS.maxStateHooks) {
          diagnostics.push(`State hook cap (${COMPILER_LIMITS.maxStateHooks}) reached`);
          continue;
        }
        if (BLOCKED_IDENTIFIERS.has(name) || BLOCKED_IDENTIFIERS.has(setter)) {
          diagnostics.push(`Blocked hook identifier "${name}"`);
          continue;
        }
        if (seenNames.has(name)) continue;
        try {
          const initialExpr = parseSandboxExpr(rawInitial.trim() || "null");
          seenNames.add(name);
          stateDecls.push({ name, setter, hookIndex: stateDecls.length, initialExpr, rawInitial: rawInitial.trim() });
        } catch (err) {
          diagnostics.push(`Invalid useState("${name}"): ${err instanceof Error ? err.message : "error"}`);
        }
        continue;
      }

      // 2. `const y = useMemo(() => expr, [deps])`
      const memoMatch = /^(?:const|let)\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(?:React\.)?useMemo\s*\(\s*\(\s*\)\s*=>\s*([\s\S]*?)\s*,\s*\[([^\]]*)\]\s*\)\s*$/.exec(stmt);
      if (memoMatch) {
        const [, name, bodySrc, depsRaw] = memoMatch;
        if (derivedDecls.length >= COMPILER_LIMITS.maxDerived) continue;
        if (BLOCKED_IDENTIFIERS.has(name) || seenNames.has(name)) continue;
        try {
          const trimmedBody = bodySrc.trim();
          let expr: SandboxExpr;
          if (trimmedBody.startsWith("{") && trimmedBody.endsWith("}")) {
            // Wrap block body in immediately invoked sandbox arrow function
            expr = parseSandboxExpr(`(() => ${trimmedBody})()`);
          } else {
            expr = parseSandboxExpr(trimmedBody);
          }
          const deps = depsRaw
            .split(",")
            .map((d) => d.trim())
            .filter((d) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(d));
          seenNames.add(name);
          derivedDecls.push({ name, expr, deps });
        } catch (err) {
          diagnostics.push(`Invalid useMemo("${name}"): ${err instanceof Error ? err.message : "error"}`);
        }
        continue;
      }

      // 3. `function handleFoo(a, b) { ... }`
      const fnMatch = /^function\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)\s*\{([\s\S]*)\}\s*$/.exec(stmt);
      if (fnMatch) {
        const [, name, paramsRaw, bodySrc] = fnMatch;
        if (Object.keys(handlers).length >= COMPILER_LIMITS.maxHandlers) continue;
        if (BLOCKED_IDENTIFIERS.has(name)) continue;
        try {
          const params = paramsRaw
            .split(",")
            .map((p) => p.trim())
            .filter((p) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(p) && !BLOCKED_IDENTIFIERS.has(p));
          const body = parseSandboxStatements(bodySrc);
          handlers[name] = { id: name, params, body };
        } catch (err) {
          diagnostics.push(`Invalid handler "${name}": ${err instanceof Error ? err.message : "error"}`);
        }
        continue;
      }

      // 4. `const handleFoo = (a) => { ... }` or `const total = expr`
      const constMatch = /^(?:const|let)\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*([\s\S]+)$/.exec(stmt);
      if (constMatch) {
        const [, name, rhs] = constMatch;
        if (BLOCKED_IDENTIFIERS.has(name) || seenNames.has(name)) continue;
        const rhsTrim = rhs.trim();
        const arrowBlock = /^\(([^)]*)\)\s*=>\s*\{([\s\S]*)\}$/.exec(rhsTrim);
        if (arrowBlock && Object.keys(handlers).length < COMPILER_LIMITS.maxHandlers) {
          try {
            const params = arrowBlock[1]
              .split(",")
              .map((p) => p.trim())
              .filter((p) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(p) && !BLOCKED_IDENTIFIERS.has(p));
            handlers[name] = { id: name, params, body: parseSandboxStatements(arrowBlock[2]) };
            seenNames.add(name);
          } catch (err) {
            diagnostics.push(`Invalid handler "${name}": ${err instanceof Error ? err.message : "error"}`);
          }
          continue;
        }
        if (derivedDecls.length < COMPILER_LIMITS.maxDerived) {
          try {
            const expr = parseSandboxExpr(rhsTrim);
            seenNames.add(name);
            derivedDecls.push({ name, expr });
          } catch (err) {
            diagnostics.push(`Invalid derived "${name}": ${err instanceof Error ? err.message : "error"}`);
          }
        }
        continue;
      }

      // Any other bare statement is checked for security violations and diagnosed
      try {
        parseSandboxStatements(stmt);
      } catch (err) {
        diagnostics.push(err instanceof Error ? err.message : "Blocked statement");
      }
    }
  }

  return { stateDecls, derivedDecls, handlers, diagnostics };
}

// ── MDX / JSX Parser ────────────────────────────────────────────────────────

interface ParseState {
  src: string;
  i: number;
  nodeCount: number;
  maxDepth: number;
  handlers: Record<string, CompiledHandler>;
  handlerSeq: number;
  asyncSlots: AsyncSlotRef[];
  diagnostics: string[];
  openTagSet: ReadonlySet<string>;
}

function readBalancedBraces(src: string, start: number): { content: string; end: number } | null {
  if (src[start] !== "{") return null;
  let i = start + 1;
  let depth = 1;
  let quote: string | null = null;
  while (i < src.length && depth > 0) {
    const ch = src[i];
    if (quote) {
      if (ch === "\\" && i + 1 < src.length) {
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i++;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") quote = ch;
    else if (ch === "{") depth++;
    else if (ch === "}") depth--;
    i++;
  }
  if (depth !== 0) return null;
  return { content: src.slice(start + 1, i - 1), end: i };
}

function parseHandlerSource(st: ParseState, raw: string): string | null {
  if (Object.keys(st.handlers).length >= COMPILER_LIMITS.maxHandlers) {
    st.diagnostics.push("Handler cap reached");
    return null;
  }
  const trimmed = raw.trim();
  // Reference to a named handler defined in preamble
  if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(trimmed)) {
    if (st.handlers[trimmed]) return trimmed;
  }
  // Arrow function: `(val) => setX(val)` or `() => { ... }` or `v => setX(v)`
  const arrowMatch = /^(?:\(([^)]*)\)|([A-Za-z_][A-Za-z0-9_]*))\s*=>\s*([\s\S]+)$/.exec(trimmed);
  let params: string[] = [];
  let bodySrc = trimmed;
  if (arrowMatch) {
    const pRaw = arrowMatch[1] ?? arrowMatch[2] ?? "";
    params = pRaw
      .split(",")
      .map((p) => p.trim())
      .filter((p) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(p) && !BLOCKED_IDENTIFIERS.has(p));
    bodySrc = arrowMatch[3].trim();
    if (bodySrc.startsWith("{") && bodySrc.endsWith("}")) {
      bodySrc = bodySrc.slice(1, -1);
    }
  }
  try {
    const body: SandboxStmt[] = parseSandboxStatements(bodySrc);
    const id = `h_${++st.handlerSeq}`;
    st.handlers[id] = { id, params, body };
    return id;
  } catch (err) {
    st.diagnostics.push(`Blocked handler: ${err instanceof Error ? err.message : "error"}`);
    return null;
  }
}

function parseTagProps(st: ParseState, attrText: string): { props: Record<string, CompiledPropValue>; explicitKey?: SandboxExpr } {
  const props: Record<string, CompiledPropValue> = Object.create(null);
  let explicitKey: SandboxExpr | undefined;
  let i = 0;
  const n = attrText.length;
  let propCount = 0;

  while (i < n) {
    while (i < n && /\s/.test(attrText[i])) i++;
    if (i >= n) break;
    const nameMatch = /^([A-Za-z_][A-Za-z0-9_-]*)/.exec(attrText.slice(i));
    if (!nameMatch) {
      i++;
      continue;
    }
    const propName = nameMatch[1];
    i += propName.length;
    while (i < n && /\s/.test(attrText[i])) i++;

    const lower = propName.toLowerCase();
    const isBlockedProp = DANGEROUS_PROPS.has(lower) || BLOCKED_PROPERTIES.has(propName);

    let val: CompiledPropValue | null = null;

    if (attrText[i] !== "=") {
      // Boolean shorthand prop: `<Toggle checked />`
      val = { kind: "literal", value: true };
    } else {
      i++; // skip '='
      while (i < n && /\s/.test(attrText[i])) i++;
      if (attrText[i] === '"' || attrText[i] === "'") {
        const q = attrText[i++];
        let s = "";
        while (i < n && attrText[i] !== q) {
          if (attrText[i] === "\\" && i + 1 < n) {
            s += attrText[i + 1];
            i += 2;
          } else {
            s += attrText[i++];
          }
        }
        if (i < n) i++;
        if (isSafeStringProp(propName, s)) {
          val = { kind: "literal", value: s.slice(0, COMPILER_LIMITS.maxTextChars) };
        } else {
          st.diagnostics.push(`Blocked unsafe prop "${propName}"`);
        }
      } else if (attrText[i] === "{") {
        const balanced = readBalancedBraces(attrText, i);
        if (!balanced) break;
        i = balanced.end;
        const inner = balanced.content.trim();
        if (!isBlockedProp) {
          if (/^on[A-Z]/.test(propName)) {
            if (propName === "onClick" || propName === "onChange" || propName === "onSelect" || propName === "onSubmit") {
              const handlerId = parseHandlerSource(st, inner);
              if (handlerId) val = { kind: "handler", handlerId };
            } else {
              st.diagnostics.push(`Blocked event prop "${propName}"`);
            }
          } else {
            try {
              const expr = parseSandboxExpr(inner);
              if (propName === "key") {
                explicitKey = expr;
              } else {
                val = { kind: "expr", expr };
              }
            } catch (err) {
              st.diagnostics.push(`Blocked expr in "${propName}": ${err instanceof Error ? err.message : "error"}`);
            }
          }
        }
      }
    }

    if (isBlockedProp) {
      st.diagnostics.push(`Blocked prop "${propName}"`);
      continue;
    }

    if (val && propCount < COMPILER_LIMITS.maxPropsPerNode) {
      props[propName] = val;
      propCount++;
    }
  }

  return { props, explicitKey };
}

/**
 * Parse `{expr}`, `{cond ? <A/> : <B/>}`, `{cond && <A/>}`, or
 * `{list.map((item, idx) => <Row />)}` inside JSX children.
 */
function parseChildExpression(st: ParseState, rawExpr: string, pathPrefix: string, depth: number): CompiledNode | null {
  const trimmed = rawExpr.trim();
  if (!trimmed) return null;

  // 1. `.map((item, idx) => <JSX />)`
  const mapMatch = /^([\s\S]+?)\.map\s*\(\s*(?:\(\s*([A-Za-z_][A-Za-z0-9_]*)(?:\s*,\s*([A-Za-z_][A-Za-z0-9_]*))?\s*\)|([A-Za-z_][A-Za-z0-9_]*))\s*=>\s*\(?([\s\S]*?)\)?\s*\)$/.exec(trimmed);
  if (mapMatch && mapMatch[5].trim().startsWith("<")) {
    const listSrc = mapMatch[1].trim();
    const itemVar = mapMatch[2] ?? mapMatch[4];
    const indexVar = mapMatch[3];
    const jsxBody = mapMatch[5].trim();
    if (!BLOCKED_IDENTIFIERS.has(itemVar) && (!indexVar || !BLOCKED_IDENTIFIERS.has(indexVar))) {
      try {
        const listExpr = parseSandboxExpr(listSrc);
        const sub: ParseState = { ...st, src: jsxBody, i: 0 };
        const body = parseChildren(sub, null, `${pathPrefix}.m`, depth + 1);
        st.nodeCount = sub.nodeCount;
        st.maxDepth = Math.max(st.maxDepth, sub.maxDepth);
        st.handlerSeq = sub.handlerSeq;
        st.nodeCount++;
        return { kind: "map", nodeId: pathPrefix, listExpr, itemVar, indexVar, body };
      } catch (err) {
        st.diagnostics.push(`Invalid .map(): ${err instanceof Error ? err.message : "error"}`);
        return null;
      }
    }
  }

  // 2. Conditional JSX: `{cond && (<JSX />)}` or `{cond && <JSX />}`
  const andIdx = findTopLevelToken(trimmed, "&&");
  if (andIdx > 0) {
    const right = stripOuterParens(trimmed.slice(andIdx + 2).trim());
    if (right.startsWith("<")) {
      try {
        const test = parseSandboxExpr(trimmed.slice(0, andIdx).trim());
        const sub: ParseState = { ...st, src: right, i: 0 };
        const consequent = parseChildren(sub, null, `${pathPrefix}.t`, depth + 1);
        st.nodeCount = sub.nodeCount;
        st.maxDepth = Math.max(st.maxDepth, sub.maxDepth);
        st.handlerSeq = sub.handlerSeq;
        st.nodeCount++;
        return { kind: "cond", nodeId: pathPrefix, test, consequent, alternate: [] };
      } catch (err) {
        st.diagnostics.push(`Invalid conditional JSX: ${err instanceof Error ? err.message : "error"}`);
        return null;
      }
    }
  }

  // 3. Ternary JSX: `{cond ? <A/> : <B/>}`
  const qIdx = findTopLevelToken(trimmed, "?");
  if (qIdx > 0) {
    const rest = trimmed.slice(qIdx + 1);
    const cIdx = findTopLevelToken(rest, ":");
    if (cIdx > 0) {
      const aSrc = stripOuterParens(rest.slice(0, cIdx).trim());
      const bSrc = stripOuterParens(rest.slice(cIdx + 1).trim());
      if (aSrc.startsWith("<") || bSrc.startsWith("<")) {
        try {
          const test = parseSandboxExpr(trimmed.slice(0, qIdx).trim());
          const parseBranch = (src: string, suffix: string): CompiledNode[] => {
            if (src === "null" || src === "false" || src === "undefined" || !src) return [];
            if (src.startsWith("<")) {
              const sub: ParseState = { ...st, src, i: 0 };
              const nodes = parseChildren(sub, null, `${pathPrefix}.${suffix}`, depth + 1);
              st.nodeCount = sub.nodeCount;
              st.maxDepth = Math.max(st.maxDepth, sub.maxDepth);
              st.handlerSeq = sub.handlerSeq;
              return nodes;
            }
            const expr = parseSandboxExpr(src);
            st.nodeCount++;
            return [{ kind: "expr", nodeId: `${pathPrefix}.${suffix}`, expr }];
          };
          const consequent = parseBranch(aSrc, "t");
          const alternate = parseBranch(bSrc, "f");
          st.nodeCount++;
          return { kind: "cond", nodeId: pathPrefix, test, consequent, alternate };
        } catch (err) {
          st.diagnostics.push(`Invalid ternary JSX: ${err instanceof Error ? err.message : "error"}`);
          return null;
        }
      }
    }
  }

  // 4. Plain interpolated expression `{total}`
  try {
    const expr = parseSandboxExpr(trimmed);
    st.nodeCount++;
    return { kind: "expr", nodeId: pathPrefix, expr };
  } catch (err) {
    if (err instanceof SandboxSecurityError) {
      st.diagnostics.push(err.message);
    }
    return null;
  }
}

function stripOuterParens(s: string): string {
  let out = s.trim();
  while (out.startsWith("(") && out.endsWith(")")) {
    let depth = 0;
    let wraps = true;
    for (let i = 0; i < out.length - 1; i++) {
      if (out[i] === "(") depth++;
      else if (out[i] === ")") {
        depth--;
        if (depth === 0) {
          wraps = false;
          break;
        }
      }
    }
    if (!wraps) break;
    out = out.slice(1, -1).trim();
  }
  return out;
}

function findTopLevelToken(s: string, token: string): number {
  let paren = 0;
  let brace = 0;
  let bracket = 0;
  let angle = 0;
  let quote: string | null = null;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quote) {
      if (ch === "\\") i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "(") paren++;
    else if (ch === ")") paren = Math.max(0, paren - 1);
    else if (ch === "{") brace++;
    else if (ch === "}") brace = Math.max(0, brace - 1);
    else if (ch === "[") bracket++;
    else if (ch === "]") bracket = Math.max(0, bracket - 1);
    else if (ch === "<" && /^<[A-Za-z/]/.test(s.slice(i))) angle++;
    else if (ch === ">" && angle > 0) angle--;

    if (paren === 0 && brace === 0 && bracket === 0 && angle === 0 && s.startsWith(token, i)) {
      // Avoid matching `?.` when looking for `?`
      if (token === "?" && s[i + 1] === ".") continue;
      if (token === "?" && s[i + 1] === "?") {
        i++;
        continue;
      }
      return i;
    }
  }
  return -1;
}

/** Expand `${expr}` inside markdown text nodes into alternating markdown & expr nodes. */
function pushMarkdownWithInterpolation(st: ParseState, out: CompiledNode[], rawText: string, pathPrefix: string, idx: number): void {
  const cleaned = rawText.replace(/^\s*\n|\n\s*$/g, "");
  if (!cleaned.trim()) return;
  if (!cleaned.includes("${")) {
    st.nodeCount++;
    out.push({ kind: "markdown", nodeId: `${pathPrefix}.${idx}`, text: cleaned.slice(0, COMPILER_LIMITS.maxTextChars) });
    return;
  }
  let pos = 0;
  let partIdx = 0;
  while (pos < cleaned.length) {
    const start = cleaned.indexOf("${", pos);
    if (start < 0) {
      const tail = cleaned.slice(pos);
      if (tail) {
        st.nodeCount++;
        out.push({ kind: "markdown", nodeId: `${pathPrefix}.${idx}.${partIdx++}`, text: tail.slice(0, COMPILER_LIMITS.maxTextChars) });
      }
      break;
    }
    if (start > pos) {
      st.nodeCount++;
      out.push({ kind: "markdown", nodeId: `${pathPrefix}.${idx}.${partIdx++}`, text: cleaned.slice(pos, start) });
    }
    const balanced = readBalancedBraces(cleaned, start + 1);
    if (!balanced) break;
    try {
      const expr = parseSandboxExpr(balanced.content.trim());
      st.nodeCount++;
      out.push({ kind: "expr", nodeId: `${pathPrefix}.${idx}.${partIdx++}`, expr });
    } catch (err) {
      st.diagnostics.push(err instanceof Error ? err.message : "Blocked interpolation");
    }
    pos = balanced.end;
  }
}

function recordAsyncSlot(st: ParseState, nodeId: string, tag: LivePrimitiveName, props: Record<string, CompiledPropValue>): void {
  if (st.asyncSlots.length >= COMPILER_LIMITS.maxAsyncSlots) return;
  if (tag !== "Image" && tag !== "Map") return;
  const strOf = (k: string) => (props[k]?.kind === "literal" && typeof props[k].value === "string" ? (props[k].value as string) : undefined);
  const query = strOf("query") ?? strOf("location") ?? strOf("title") ?? strOf("alt") ?? "";
  if (!query && tag === "Image") return;
  const kind = tag === "Image" ? "image" : "map";
  const slotId = `${kind}:${query.toLowerCase().trim() || nodeId}`;
  if (st.asyncSlots.some((s) => s.slotId === slotId && s.nodeId === nodeId)) return;
  st.asyncSlots.push({
    slotId,
    nodeId,
    kind,
    query: query || "Route",
    alt: strOf("alt"),
    caption: strOf("caption"),
  });
}

function parseChildren(st: ParseState, closingTag: string | null, pathPrefix: string, depth: number): CompiledNode[] {
  if (depth > COMPILER_LIMITS.maxDepth) {
    st.diagnostics.push(`Max depth (${COMPILER_LIMITS.maxDepth}) exceeded`);
    return [];
  }
  st.maxDepth = Math.max(st.maxDepth, depth);
  const out: CompiledNode[] = [];
  let textBuf = "";
  let childIdx = 0;

  const flushText = () => {
    if (textBuf) {
      pushMarkdownWithInterpolation(st, out, textBuf, pathPrefix, childIdx++);
      textBuf = "";
    }
  };

  while (st.i < st.src.length && st.nodeCount < COMPILER_LIMITS.maxNodes) {
    const ch = st.src[st.i];

    // JSX comment `{/* ... */}`
    if (ch === "{" && st.src.startsWith("{/*", st.i)) {
      const end = st.src.indexOf("*/}", st.i + 3);
      if (end >= 0) {
        st.i = end + 3;
        continue;
      }
    }

    // Closing tag `</Tag>`
    if (ch === "<" && st.src[st.i + 1] === "/") {
      const closeMatch = /^<\/([A-Za-z][A-Za-z0-9_-]*)\s*>/.exec(st.src.slice(st.i));
      if (closeMatch) {
        flushText();
        const closeName = closeMatch[1];
        if (closingTag && closeName.toLowerCase() === closingTag.toLowerCase()) {
          st.i += closeMatch[0].length;
          return out;
        }
        // Stray closing tag: consume and continue
        st.i += closeMatch[0].length;
        continue;
      }
    }

    // Opening tag `<Tag ...>`
    if (ch === "<" && /^<[A-Za-z]/.test(st.src.slice(st.i))) {
      const openMatch = /^<([A-Za-z][A-Za-z0-9_-]*)/.exec(st.src.slice(st.i));
      if (openMatch) {
        const rawTag = openMatch[1];
        const tagEnd = findTagEndOffset(st.src, st.i);
        if (!tagEnd) {
          st.i++;
          continue;
        }
        flushText();
        const attrSlice = st.src.slice(st.i + openMatch[0].length, tagEnd.end - (tagEnd.selfClosing ? 2 : 1));
        st.i = tagEnd.end;

        const lowerTag = rawTag.toLowerCase();
        if (DANGEROUS_TAGS.has(lowerTag)) {
          st.diagnostics.push(`Blocked dangerous tag <${rawTag}>`);
          // Skip body of dangerous tag if not self-closing
          if (!tagEnd.selfClosing) {
            const closeRe = new RegExp(`</${rawTag}\\s*>`, "i");
            const cm = closeRe.exec(st.src.slice(st.i));
            if (cm) st.i += cm.index + cm[0].length;
          }
          continue;
        }

        const canonical = PRIMITIVE_MAP[lowerTag];
        if (!canonical) {
          st.diagnostics.push(`Dropped unknown component <${rawTag}>`);
          if (!tagEnd.selfClosing) {
            // Still parse children safely or skip until close
            const nested = parseChildren(st, rawTag, `${pathPrefix}.${childIdx++}`, depth + 1);
            out.push(...nested);
          }
          continue;
        }

        const nodeId = `${pathPrefix}.${childIdx++}:${canonical}`;
        if (canonical === "Pending") {
          st.nodeCount++;
          out.push({ kind: "pending", nodeId });
          continue;
        }

        const { props, explicitKey } = parseTagProps(st, attrSlice);
        // Apply directional defaults for hstack / vstack / row aliases
        if ((lowerTag === "row" || lowerTag === "hstack") && !props.direction) {
          props.direction = { kind: "literal", value: "row" };
        }

        recordAsyncSlot(st, nodeId, canonical, props);

        const children = tagEnd.selfClosing ? [] : parseChildren(st, rawTag, nodeId, depth + 1);
        st.nodeCount++;
        out.push({
          kind: "element",
          nodeId,
          tag: canonical,
          explicitKey,
          props,
          children,
          autoClosed: st.openTagSet.has(rawTag),
        });
        continue;
      }
    }

    // Inline JSX expression `{...}`
    if (ch === "{") {
      const balanced = readBalancedBraces(st.src, st.i);
      if (balanced) {
        flushText();
        st.i = balanced.end;
        const node = parseChildExpression(st, balanced.content, `${pathPrefix}.${childIdx++}`, depth);
        if (node) out.push(node);
        continue;
      }
    }

    textBuf += st.src[st.i++];
  }

  flushText();
  return out;
}

function findTagEndOffset(src: string, start: number): { end: number; selfClosing: boolean } | null {
  let i = start + 1;
  let brace = 0;
  let quote: string | null = null;
  while (i < src.length) {
    const ch = src[i];
    if (quote) {
      if (ch === "\\" && i + 1 < src.length) {
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i++;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") quote = ch;
    else if (ch === "{") brace++;
    else if (ch === "}" && brace > 0) brace--;
    else if (brace === 0 && ch === ">") {
      return { end: i + 1, selfClosing: i > start + 1 && src[i - 1] === "/" };
    }
    i++;
  }
  return null;
}

/** Infer a clean title from the first `<Heading>` or `# Heading` in the compiled tree. */
function inferTitle(nodes: readonly CompiledNode[]): string | undefined {
  for (const n of nodes) {
    if (n.kind === "element" && n.tag === "Heading") {
      if (n.props.title?.kind === "literal" && typeof n.props.title.value === "string") return n.props.title.value;
      const md = n.children.find((c) => c.kind === "markdown");
      if (md && md.kind === "markdown") return md.text.replace(/^#+\s*/, "").trim().slice(0, 120);
    }
    if (n.kind === "markdown") {
      const m = /^#{1,3}\s+(.+)$/m.exec(n.text);
      if (m) return m[1].trim().slice(0, 120);
    }
    if (n.kind === "element" && (n.tag === "Card" || n.tag === "Stack" || n.tag === "Box")) {
      if (n.props.title?.kind === "literal" && typeof n.props.title.value === "string") return n.props.title.value;
      const nested = inferTitle(n.children);
      if (nested) return nested;
    }
  }
  return undefined;
}

/**
 * Compile an MDX+JSX+JS Intelligent Live UI source into a deterministic,
 * zero-network `CompiledLiveProgram`.
 */
export function compileIntelligentUI(source: string, options: { streaming?: boolean } = {}): CompileResult {
  const streaming = options.streaming === true;
  if (source.length > COMPILER_LIMITS.maxSourceChars) {
    return { program: null, error: `Interactive view exceeds ${COMPILER_LIMITS.maxSourceChars} characters.` };
  }

  const closed = autoCloseMDX(source, streaming);
  const preamble = parsePreamble(closed.jsBlocks);

  const st: ParseState = {
    src: closed.markup,
    i: 0,
    nodeCount: 0,
    maxDepth: 0,
    handlers: { ...preamble.handlers },
    handlerSeq: 0,
    asyncSlots: [],
    diagnostics: [...preamble.diagnostics],
    openTagSet: new Set(closed.openTags),
  };

  const root = parseChildren(st, null, "r", 0);

  if (root.length === 0 && preamble.stateDecls.length === 0 && !streaming) {
    return { program: null, error: "Interactive view had no renderable components." };
  }

  return {
    program: {
      version: 1,
      title: inferTitle(root),
      stateDecls: preamble.stateDecls,
      derivedDecls: preamble.derivedDecls,
      handlers: st.handlers,
      root,
      asyncSlots: st.asyncSlots,
      streaming: streaming || closed.hasUnclosedTail || closed.openTags.length > 0,
      openTags: closed.openTags,
      diagnostics: st.diagnostics,
      stats: {
        sourceChars: source.length,
        nodeCount: st.nodeCount,
        maxDepth: st.maxDepth,
      },
    },
  };
}

/**
 * Create a bounded incremental compiler instance with per-instance memoization
 * (no module-level mutable state).
 */
export function createIncrementalCompiler(maxEntries = 64) {
  const cache: Array<{ key: string; result: CompileResult }> = [];
  return {
    compile(source: string, streaming = false): CompileResult {
      const key = `${streaming ? "1" : "0"}:${source}`;
      const hit = cache.find((e) => e.key === key);
      if (hit) return hit.result;
      const result = compileIntelligentUI(source, { streaming });
      cache.push({ key, result });
      if (cache.length > maxEntries) cache.shift();
      return result;
    },
    clear() {
      cache.length = 0;
    },
  };
}

/**
 * Plain readable lines extracted from a compiled MDX program, for clipboard
 * Copy and Markdown export.
 */
export function extractMdxSummaryLines(program: CompiledLiveProgram): string[] {
  const lines: string[] = [];
  const walk = (nodes: readonly CompiledNode[]) => {
    for (const n of nodes) {
      if (n.kind === "markdown") {
        const t = n.text.replace(/\*\*/g, "").trim();
        if (t) lines.push(t);
      } else if (n.kind === "element") {
        const strProp = (k: string) => (n.props[k]?.kind === "literal" && typeof n.props[k].value === "string" ? (n.props[k].value as string) : undefined);
        const label = strProp("label") ?? strProp("title") ?? strProp("query");
        if (n.tag === "Heading" || n.tag === "Callout") {
          if (label) lines.push(label);
        } else if (n.tag === "Metric" || n.tag === "Slider" || n.tag === "Checkbox" || n.tag === "Toggle" || n.tag === "Button") {
          if (label) lines.push(label);
        } else if (n.tag === "Image" && label) {
          lines.push(`[Image: ${label}]`);
        } else if (n.tag === "Map" && label) {
          lines.push(`[Map: ${label}]`);
        }
        walk(n.children);
      } else if (n.kind === "cond") {
        walk(n.consequent);
      } else if (n.kind === "map") {
        walk(n.body);
      }
    }
  };
  walk(program.root);
  return lines;
}
