/**
 * Streaming auto-closer for MDX + inline JS + JSX Live UI blocks.
 *
 * As tokens stream in from the model:
 * 1. An unclosed `---js` preamble is sliced cleanly to its last complete
 *    statement line so early state declarations compile right away.
 * 2. A half-typed trailing JSX opening tag (`<Slider label="Tip`) or unclosed
 *    curly expression (`{total *`) is held back and replaced with `<Pending />`
 *    so raw syntax never flashes on screen.
 * 3. Every open JSX container tag (`<Stack>`, `<Card>`, `<Tabs>`, etc.) whose
 *    start tag has completed (`>`) immediately receives an implicit closing tag
 *    so early controls mount and become interactive while the rest of the reply
 *    is still arriving.
 */

export interface AutoCloseResult {
  /** Extracted complete inline JS segments (`---js ... ---` or leading hook decls). */
  jsBlocks: string[];
  /** Auto-closed MDX/JSX markup body ready to parse. */
  markup: string;
  /** Tags that were implicitly closed (outermost -> innermost). */
  openTags: string[];
  /** True when a trailing fragment (tag, expression, or JS block) was still arriving. */
  hasUnclosedTail: boolean;
}

const VOID_TAGS = new Set([
  "Slider",
  "Checkbox",
  "Input",
  "Toggle",
  "Divider",
  "Progress",
  "Metric",
  "Image",
  "Map",
  "Chart",
  "Table",
  "Badge",
  "Pending",
  "hr",
  "br",
  "img",
]);

const KNOWN_OPEN_RE = /^<([A-Za-z][A-Za-z0-9_-]*)/;
const KNOWN_CLOSE_RE = /^<\/([A-Za-z][A-Za-z0-9_-]*)\s*>/;

/**
 * Extract `---js ... ---` blocks (and `---` / `---javascript` variants) from
 * raw streaming source, handling an unclosed block gracefully by keeping only
 * complete lines up to the last newline.
 */
function extractInlineJsBlocks(source: string): { jsBlocks: string[]; body: string; unclosedJs: boolean } {
  const jsBlocks: string[] = [];
  const bodyParts: string[] = [];
  let cursor = 0;
  let unclosedJs = false;
  const openRe = /^[ \t]*---[ \t]*(?:js|javascript|ts|state)[ \t]*\r?\n/gm;

  for (;;) {
    openRe.lastIndex = cursor;
    const m = openRe.exec(source);
    if (!m) {
      bodyParts.push(source.slice(cursor));
      break;
    }
    bodyParts.push(source.slice(cursor, m.index));
    const blockStart = m.index + m[0].length;
    const rest = source.slice(blockStart);
    const closeMatch = /\r?\n[ \t]*---[ \t]*(?:\r?\n|$)/.exec(rest);
    if (closeMatch) {
      jsBlocks.push(rest.slice(0, closeMatch.index));
      cursor = blockStart + closeMatch.index + closeMatch[0].length;
    } else {
      // Streaming inside a `---js` block: keep only complete lines so partial
      // identifiers never trigger syntax errors.
      const lastNl = rest.lastIndexOf("\n");
      if (lastNl >= 0) {
        const partial = rest.slice(0, lastNl).trim();
        if (partial) jsBlocks.push(partial);
      }
      unclosedJs = true;
      cursor = source.length;
      break;
    }
  }

  return { jsBlocks, body: bodyParts.join(""), unclosedJs };
}

/**
 * Pull leading bare JS hook/derived lines written directly at the top of a
 * block without `---js` delimiters (e.g. `const [tip, setTip] = useState(15);`).
 */
function peelLeadingHookLines(body: string, streaming: boolean): { extraJs: string[]; markup: string; unclosedHookLine: boolean } {
  const lines = body.split("\n");
  const extraJs: string[] = [];
  let i = 0;
  let unclosedHookLine = false;

  while (i < lines.length) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();
    if (!trimmed) {
      i++;
      continue;
    }
    if (/^(?:const|let|function)\s+/.test(trimmed)) {
      // If this is the very last line and we're still streaming, check balanced parens/braces/brackets.
      if (streaming && i === lines.length - 1 && !isBalancedCodeLine(trimmed)) {
        unclosedHookLine = true;
        i++;
        break;
      }
      // Accumulate multi-line declaration until brackets balance.
      let stmt = rawLine;
      while (!isBalancedCodeLine(stmt) && i + 1 < lines.length) {
        i++;
        stmt += "\n" + lines[i];
      }
      if (!isBalancedCodeLine(stmt) && streaming) {
        unclosedHookLine = true;
        i++;
        break;
      }
      extraJs.push(stmt);
      i++;
      continue;
    }
    break;
  }

  return { extraJs, markup: lines.slice(i).join("\n"), unclosedHookLine };
}

function isBalancedCodeLine(code: string): boolean {
  let paren = 0;
  let brace = 0;
  let bracket = 0;
  let quote: string | null = null;
  for (let i = 0; i < code.length; i++) {
    const ch = code[i];
    if (quote) {
      if (ch === "\\" && i + 1 < code.length) {
        i++;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
    } else if (ch === "(") paren++;
    else if (ch === ")") paren--;
    else if (ch === "{") brace++;
    else if (ch === "}") brace--;
    else if (ch === "[") bracket++;
    else if (ch === "]") bracket--;
  }
  return quote === null && paren === 0 && brace === 0 && bracket === 0;
}

/**
 * Scan from `<` at `start` to find the end of a JSX opening tag `>` or `/>`,
 * respecting quoted attribute strings and nested `{ ... }` expressions.
 * Returns `-1` if the opening tag has not finished streaming yet.
 */
function findTagEnd(src: string, start: number): { end: number; selfClosing: boolean } | null {
  let i = start + 1;
  let braceDepth = 0;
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
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      i++;
      continue;
    }
    if (ch === "{") {
      braceDepth++;
      i++;
      continue;
    }
    if (ch === "}") {
      if (braceDepth > 0) braceDepth--;
      i++;
      continue;
    }
    if (braceDepth === 0 && ch === ">") {
      const selfClosing = i > start + 1 && src[i - 1] === "/";
      return { end: i + 1, selfClosing };
    }
    i++;
  }
  return null;
}

/**
 * Scan from `{` at `start` to its matching `}`, respecting quotes and nested braces.
 * Returns `-1` if unclosed.
 */
function findBraceEnd(src: string, start: number): number {
  let i = start + 1;
  let depth = 1;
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
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      i++;
      continue;
    }
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return i + 1;
    }
    i++;
  }
  return -1;
}

/**
 * Auto-close a streaming (or complete) MDX+JSX+JS Intelligent UI source.
 */
export function autoCloseMDX(source: string, streaming = false): AutoCloseResult {
  const { jsBlocks, body, unclosedJs } = extractInlineJsBlocks(source);
  const { extraJs, markup: rawMarkup, unclosedHookLine } = peelLeadingHookLines(body, streaming);
  const allJs = [...jsBlocks, ...extraJs];

  const stack: string[] = [];
  let cutAt = rawMarkup.length;
  let hasUnclosedTail = unclosedJs || unclosedHookLine;
  let i = 0;

  while (i < rawMarkup.length) {
    const ch = rawMarkup[i];

    // Skip JSX comments {/* ... */}
    if (ch === "{" && rawMarkup.startsWith("{/*", i)) {
      const end = rawMarkup.indexOf("*/}", i + 3);
      if (end < 0) {
        cutAt = i;
        hasUnclosedTail = true;
        break;
      }
      i = end + 3;
      continue;
    }

    // Inline expression `{...}` outside tags
    if (ch === "{") {
      const end = findBraceEnd(rawMarkup, i);
      if (end < 0) {
        if (streaming) {
          cutAt = i;
          hasUnclosedTail = true;
        }
        break;
      }
      i = end;
      continue;
    }

    // Closing tag `</Tag>`
    if (ch === "<" && rawMarkup[i + 1] === "/") {
      const closeMatch = KNOWN_CLOSE_RE.exec(rawMarkup.slice(i));
      if (closeMatch) {
        const tag = closeMatch[1];
        const idx = stack.lastIndexOf(tag);
        if (idx >= 0) stack.splice(idx);
        i += closeMatch[0].length;
        continue;
      }
      // Partial closing tag at tail (e.g. `</Sta`)
      if (streaming && /^<\/[A-Za-z0-9_-]*\s*$/.test(rawMarkup.slice(i))) {
        cutAt = i;
        hasUnclosedTail = true;
        break;
      }
      i++;
      continue;
    }

    // Opening tag `<Tag ...>` or `<Tag ... />`
    if (ch === "<") {
      const openMatch = KNOWN_OPEN_RE.exec(rawMarkup.slice(i));
      if (openMatch) {
        const tag = openMatch[1];
        const ended = findTagEnd(rawMarkup, i);
        if (!ended) {
          // Incomplete opening tag still streaming: hold back cleanly.
          cutAt = i;
          hasUnclosedTail = true;
          break;
        }
        if (!ended.selfClosing && !VOID_TAGS.has(tag)) {
          stack.push(tag);
        }
        i = ended.end;
        continue;
      }
      // Bare `<` at end of stream
      if (streaming && i === rawMarkup.length - 1) {
        cutAt = i;
        hasUnclosedTail = true;
        break;
      }
    }

    i++;
  }

  let markup = rawMarkup.slice(0, cutAt);

  // Close dangling inline markdown emphasis/code on the final line while streaming
  if (streaming) {
    const inlineNoCode = markup.replace(/(?<!\\)`[^`]*`/g, "");
    if ((markup.match(/(?<!\\)`/g) ?? []).length % 2 === 1) markup += "`";
    if ((inlineNoCode.match(/\*\*/g) ?? []).length % 2 === 1) markup += "**";
  }

  if (streaming && (hasUnclosedTail || stack.length > 0)) {
    markup += "<Pending />";
  }

  // Supply implicit closing tags innermost -> outermost so open containers
  // render their already-arrived children immediately!
  const closing = [...stack].reverse().map((tag) => `</${tag}>`).join("");
  if (closing) markup += closing;

  return {
    jsBlocks: allJs,
    markup,
    openTags: stack,
    hasUnclosedTail,
  };
}
