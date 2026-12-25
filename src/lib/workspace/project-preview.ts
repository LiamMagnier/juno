/**
 * Pure Multi-File Web Project Preview Assembler for `WorkspaceRightPane`.
 *
 * Converts a multi-file `PatchSession` (`index.html` + CSS + JS, or a modular
 * React / TypeScript / JSX project) into a self-contained HTML document safe
 * to pass directly into `SandboxDocumentFrame` (opaque-origin iframe, ZERO
 * `srcDoc`, ZERO `allow-same-origin`).
 *
 * Pure module (zero DOM, zero React, zero `server-only`) so unit tests can
 * verify HTML inlining, CSS resolution, React virtual-module bundling, and CSP
 * meta placement deterministically in milliseconds.
 */

import { sandboxPolicyMeta, type SandboxProfile } from "@/lib/sandbox-policy";
import { BABEL_CDN, SANDBOX_SHIM, esc, escapeHtml } from "@/lib/sandbox/console-doc";
import type { FileSnapshotLike } from "./patch-apply";

const TAILWIND_CDN = "https://cdn.tailwindcss.com";
const REACT_CDN = "https://unpkg.com/react@18.3.1/umd/react.development.js";
const REACT_DOM_CDN = "https://unpkg.com/react-dom@18.3.1/umd/react-dom.development.js";

const BASE_PREVIEW_STYLE = `<style>body{margin:0;font-family:ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;color:#111}</style>`;

const PREVIEW_CONSOLE_BRIDGE = `<script>
(function(){
  function ser(a){try{return typeof a==='string'?a:(a instanceof Error?(a.stack||a.message):JSON.stringify(a,null,2));}catch(e){return String(a);}}
  function send(level,args){try{parent.postMessage({type:'juno:console',level:level,text:Array.prototype.map.call(args,ser).join(' ')},'*');}catch(e){}}
  ['log','info','warn','error','debug'].forEach(function(k){var o=console[k]?console[k].bind(console):function(){};console[k]=function(){send(k==='debug'?'log':k,arguments);o.apply(null,arguments);};});
  window.addEventListener('error',function(e){send('error',[e.message+(e.filename?' ('+e.lineno+':'+e.colno+')':'')]);});
  window.addEventListener('unhandledrejection',function(e){send('error',['Unhandled promise rejection: '+ser(e.reason)]);});
})();
</${"script"}>`;

const PREVIEW_LINK_BRIDGE = `<script>
(function(){
  document.addEventListener('click',function(e){
    if(e.defaultPrevented||e.button!==0||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return;
    var a=e.target&&e.target.closest?e.target.closest('a[href]'):null;
    if(!a)return;
    var href=a.getAttribute('href')||'';
    if(/^#/.test(href))return;
    var url;
    try{url=new URL(a.href,location.href);}catch(err){return;}
    if(url.protocol!=='http:'&&url.protocol!=='https:')return;
    e.preventDefault();
    try{parent.postMessage({type:'juno:open',url:url.href},'*');}catch(err){}
  },true);
})();
</${"script"}>`;

const LUCIDE_PROXY_SHIM = `
var __WsLucideShapes = {
  ArrowRight:[['path',{d:'M5 12h14'}],['path',{d:'m13 6 6 6-6 6'}]],
  ArrowUpRight:[['path',{d:'M7 17 17 7'}],['path',{d:'M7 7h10v10'}]],
  Check:[['path',{d:'m5 12 4 4L19 6'}]],
  ChevronRight:[['path',{d:'m9 18 6-6-6-6'}]],
  ChevronDown:[['path',{d:'m6 9 6 6 6-6'}]],
  Menu:[['line',{x1:4,x2:20,y1:12,y2:12}],['line',{x1:4,x2:20,y1:6,y2:6}],['line',{x1:4,x2:20,y1:18,y2:18}]],
  X:[['path',{d:'M18 6 6 18'}],['path',{d:'m6 6 12 12'}]],
  Sparkles:[['path',{d:'M12 3 14 9l6 3-6 3-2 6-2-6-6-3 6-3 2-6z'}]],
  Search:[['circle',{cx:11,cy:11,r:8}],['path',{d:'m21 21-4.3-4.3'}]],
  Star:[['polygon',{points:'12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2'}]],
  Mail:[['rect',{x:3,y:5,width:18,height:14,rx:2}],['path',{d:'m3 7 9 6 9-6'}]],
  Play:[['polygon',{points:'6 3 20 12 6 21 6 3'}]],
  default:[['circle',{cx:12,cy:12,r:8}],['path',{d:'M8 12h8'}],['path',{d:'M12 8v8'}]]
};
function __wsMakeIcon(name){
  return function WsLucideIcon(props){
    props = props || {};
    var size = props.size || props.width || props.height || 20;
    var attrs = {};
    Object.keys(props).forEach(function(k){
      if(k!=='children'&&k!=='size'&&k!=='absoluteStrokeWidth'&&k!=='color') attrs[k]=props[k];
    });
    attrs.width = attrs.width || size;
    attrs.height = attrs.height || size;
    attrs.viewBox = attrs.viewBox || '0 0 24 24';
    attrs.fill = attrs.fill || 'none';
    attrs.stroke = attrs.stroke || props.color || 'currentColor';
    attrs.strokeWidth = attrs.strokeWidth || 2;
    attrs.strokeLinecap = attrs.strokeLinecap || 'round';
    attrs.strokeLinejoin = attrs.strokeLinejoin || 'round';
    attrs['aria-hidden'] = attrs['aria-hidden'] || 'true';
    var shape = __WsLucideShapes[name] || __WsLucideShapes.default;
    return React.createElement('svg', attrs, shape.map(function(part, i){
      return React.createElement(part[0], Object.assign({ key: i }, part[1]));
    }));
  };
}
var __WsLucideProxy = new Proxy({}, {
  get: function(_, prop){
    if(prop === '__esModule') return true;
    return __wsMakeIcon(String(prop));
  }
});
`;

export interface WorkspacePreviewDocument {
  html: string;
  entryPath: string;
  mode: "html" | "react" | "svg" | "css";
  fileCount: number;
}

function normalizePath(p: string): string {
  return p.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "");
}

function resolveRelativePath(fromFile: string, specifier: string): string {
  const cleanSpec = specifier.split(/[?#]/)[0].trim();
  if (cleanSpec.startsWith("/")) return normalizePath(cleanSpec);
  const baseDir = fromFile.includes("/") ? fromFile.slice(0, fromFile.lastIndexOf("/")) : "";
  const combined = baseDir ? `${baseDir}/${cleanSpec}` : cleanSpec;
  const parts = combined.split("/");
  const stack: string[] = [];
  for (const seg of parts) {
    if (!seg || seg === ".") continue;
    if (seg === "..") stack.pop();
    else stack.push(seg);
  }
  return stack.join("/");
}

function isExternalUrl(ref: string): boolean {
  return /^(?:https?:|data:|blob:|mailto:|tel:|\/\/)/i.test(ref.trim());
}

function findHtmlEntry(paths: readonly string[]): string | null {
  const preferred = ["index.html", "public/index.html", "src/index.html"];
  for (const p of preferred) {
    if (paths.includes(p)) return p;
  }
  return paths.find((p) => /\.html?$/i.test(p)) ?? null;
}

function findReactEntry(paths: readonly string[]): string | null {
  const preferred = [
    "src/App.tsx",
    "src/App.jsx",
    "App.tsx",
    "App.jsx",
    "src/app/page.tsx",
    "app/page.tsx",
    "src/pages/index.tsx",
    "src/main.tsx",
    "src/main.jsx",
    "src/index.tsx",
    "src/index.jsx",
  ];
  for (const p of preferred) {
    if (paths.includes(p)) return p;
  }
  return paths.find((p) => /\.(?:tsx|jsx)$/i.test(p)) ?? null;
}

function htmlReferencesTsxOrJsx(html: string): boolean {
  return /<script[^>]+src=["'][^"']+\.(?:tsx|jsx|ts)(?:[?#][^"']*)?["']/i.test(html);
}

function insertPolicyFirst(doc: string, profile: SandboxProfile): string {
  const meta = sandboxPolicyMeta(profile);
  const charset = doc.match(/<meta[^>]+charset[^>]*>/i);
  if (charset && charset.index !== undefined) {
    const at = charset.index + charset[0].length;
    return doc.slice(0, at) + meta + doc.slice(at);
  }
  const head = doc.match(/<head[^>]*>/i);
  if (head && head.index !== undefined) {
    const at = head.index + head[0].length;
    return doc.slice(0, at) + meta + doc.slice(at);
  }
  return meta + doc;
}

function wrapWithSandboxChrome(doc: string, profile: SandboxProfile): string {
  const withPolicy = insertPolicyFirst(doc, profile);
  const chrome = SANDBOX_SHIM + PREVIEW_CONSOLE_BRIDGE + PREVIEW_LINK_BRIDGE;
  const headClose = withPolicy.search(/<\/head>/i);
  if (headClose !== -1) {
    return withPolicy.slice(0, headClose) + chrome + withPolicy.slice(headClose);
  }
  return chrome + withPolicy;
}

function stripTailwindAtRules(css: string): string {
  return css
    .replace(/^\s*@tailwind\s+[^;]+;\s*$/gm, "")
    .replace(/^\s*@import\s+["']tailwindcss(?:\/[^"']*)?["']\s*;\s*$/gm, "");
}

function lookupFile(
  files: Readonly<Record<string, FileSnapshotLike>>,
  entryPath: string,
  ref: string,
): FileSnapshotLike | null {
  const resolved = resolveRelativePath(entryPath, ref);
  if (files[resolved]) return files[resolved];
  const bare = normalizePath(ref.split(/[?#]/)[0]);
  if (files[bare]) return files[bare];
  // Also check `public/<ref>` for Vite/Next style `/styles.css` references
  if (files[`public/${resolved}`]) return files[`public/${resolved}`];
  return null;
}

function buildHtmlMultiFileDoc(
  files: Readonly<Record<string, FileSnapshotLike>>,
  entryPath: string,
  profile: SandboxProfile,
): string {
  let html = files[entryPath].content;
  const inlinedCss = new Set<string>();
  const inlinedJs = new Set<string>();

  // 1. Inline relative <link rel="stylesheet" href="...">
  html = html.replace(/<link\b([^>]*?)>/gi, (full, attrs: string) => {
    const rel = /\brel\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1]?.toLowerCase() ?? "";
    const href = /\bhref\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1] ?? "";
    if (!href || isExternalUrl(href)) return full;
    if (!rel.includes("stylesheet") && !href.endsWith(".css")) return full;
    const target = lookupFile(files, entryPath, href);
    if (!target) return full;
    inlinedCss.add(target.path);
    return `<style data-ws-file="${escapeHtml(target.path)}">\n${target.content}\n</style>`;
  });

  // 2. Inline relative <script src="..."></script>
  const localJsFiles: Record<string, string> = {};
  for (const [p, f] of Object.entries(files)) {
    if (/\.(?:mjs|cjs|js)$/i.test(p)) localJsFiles[p] = f.content;
  }

  let hasEsModuleScript = false;
  const entryScriptsToBoot: string[] = [];

  html = html.replace(/<script\b([^>]*?)>([\s\S]*?)<\/script>/gi, (full, attrs: string, inlineBody: string) => {
    const src = /\bsrc\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1] ?? "";
    if (!src || isExternalUrl(src)) return full;
    const target = lookupFile(files, entryPath, src);
    if (!target) return full;
    inlinedJs.add(target.path);
    const isModule =
      /\btype\s*=\s*["']module["']/i.test(attrs) ||
      /^\s*(?:import|export)\b/m.test(target.content);
    if (isModule) {
      hasEsModuleScript = true;
      entryScriptsToBoot.push(target.path);
      return `<!-- inlined module: ${escapeHtml(target.path)} -->`;
    }
    return `<script data-ws-file="${escapeHtml(target.path)}">\n${esc(target.content)}\n${inlineBody ? esc(inlineBody) : ""}</${"script"}>`;
  });

  // 3. Inline workspace SVG <img src="./icon.svg"> as data URLs
  html = html.replace(/(<img\b[^>]*?\bsrc\s*=\s*["'])([^"']+)(["'])/gi, (full, pre: string, src: string, post: string) => {
    if (isExternalUrl(src) || !src.toLowerCase().endsWith(".svg")) return full;
    const target = lookupFile(files, entryPath, src);
    if (!target) return full;
    return `${pre}data:image/svg+xml;charset=utf-8,${encodeURIComponent(target.content)}${post}`;
  });

  // 4. If workspace has standalone .css files that weren't explicitly linked, attach them cleanly
  const unlinkedCss = Object.keys(files)
    .filter((p) => /\.css$/i.test(p) && !inlinedCss.has(p))
    .sort();
  if (unlinkedCss.length > 0 && inlinedCss.size === 0) {
    const extraCss = unlinkedCss
      .map((p) => `<style data-ws-file="${escapeHtml(p)}">\n${files[p].content}\n</style>`)
      .join("\n");
    const headEnd = html.search(/<\/head>/i);
    html = headEnd !== -1 ? html.slice(0, headEnd) + extraCss + html.slice(headEnd) : extraCss + html;
  }

  // 5. If any inlined script uses ES module imports/exports, compile & run through
  //    Babel standalone + virtual require() so multi-file JS modules work seamlessly
  //    inside an opaque-origin sandbox.
  if (hasEsModuleScript && entryScriptsToBoot.length > 0) {
    const moduleBoot = `
<script src="${BABEL_CDN}"></${"script"}>
<script type="application/json" id="__ws_js_files">${esc(JSON.stringify(localJsFiles))}</${"script"}>
<script>
(function(){
  if(!window.Babel){console.error('Could not load Babel compiler for ES module preview.');return;}
  var files = JSON.parse(document.getElementById('__ws_js_files').textContent || '{}');
  var cache = {};
  function norm(from, spec){
    var clean = spec.split(/[?#]/)[0];
    if(clean.startsWith('/')) clean = clean.replace(/^\\/+/, '');
    else {
      var dir = from.indexOf('/') >= 0 ? from.slice(0, from.lastIndexOf('/')) : '';
      var parts = (dir ? dir + '/' + clean : clean).split('/');
      var stack = [];
      for(var i=0;i<parts.length;i++){
        var s = parts[i];
        if(!s || s === '.') continue;
        if(s === '..') stack.pop();
        else stack.push(s);
      }
      clean = stack.join('/');
    }
    var candidates = [clean, clean + '.js', clean + '.mjs', clean + '/index.js'];
    for(var j=0;j<candidates.length;j++){ if(Object.prototype.hasOwnProperty.call(files, candidates[j])) return candidates[j]; }
    return null;
  }
  function loadMod(path){
    if(cache[path]) return cache[path].exports;
    var mod = { exports: {} };
    cache[path] = mod;
    var out = Babel.transform(files[path], {
      filename: path,
      presets: [[Babel.availablePresets['env'], { modules: 'commonjs' }]]
    }).code;
    var fn = new Function('require', 'module', 'exports', out);
    fn(function(spec){
      var target = norm(path, spec);
      if(!target) throw new Error('Module not found in workspace: ' + spec);
      return loadMod(target);
    }, mod, mod.exports);
    return mod.exports;
  }
  var entries = ${JSON.stringify(entryScriptsToBoot)};
  function boot(){
    for(var i=0;i<entries.length;i++){
      try{ loadMod(entries[i]); }catch(e){ console.error(e); }
    }
  }
  if(document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
</${"script"}>`;
    const bodyEnd = html.search(/<\/body>/i);
    html = bodyEnd !== -1 ? html.slice(0, bodyEnd) + moduleBoot + html.slice(bodyEnd) : html + moduleBoot;
  }

  if (!/<html[\s>]/i.test(html)) {
    html = `<!doctype html><html><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>${BASE_PREVIEW_STYLE}</head><body>${html}</body></html>`;
  }
  return wrapWithSandboxChrome(html, profile);
}

function buildReactMultiFileDoc(
  files: Readonly<Record<string, FileSnapshotLike>>,
  entryPath: string,
  profile: SandboxProfile,
): string {
  const paths = Object.keys(files).sort();

  // Extract optional <title> and external Google Fonts links from workspace index.html if present.
  const htmlEntry = findHtmlEntry(paths);
  let titleText = "Project Preview";
  const externalFontLinks: string[] = [];
  if (htmlEntry) {
    const rawHtml = files[htmlEntry].content;
    const t = rawHtml.match(/<title[^>]*>([^<]{1,120})<\/title>/i);
    if (t?.[1]?.trim()) titleText = t[1].trim();
    for (const m of rawHtml.matchAll(/<link\b[^>]*href=["'](https:\/\/fonts\.googleapis\.com\/[^"']+)["'][^>]*>/gi)) {
      externalFontLinks.push(m[0]);
    }
  }

  // Collect workspace CSS (index.css / globals.css first)
  const cssPaths = paths
    .filter((p) => /\.css$/i.test(p))
    .sort((a, b) => {
      const aGlobal = /(?:globals?|index|main|styles?)\.css$/i.test(a) ? 0 : 1;
      const bGlobal = /(?:globals?|index|main|styles?)\.css$/i.test(b) ? 0 : 1;
      return aGlobal - bGlobal || a.localeCompare(b);
    });
  const combinedCss = cssPaths
    .map((p) => `/* ${p} */\n${stripTailwindAtRules(files[p].content)}`)
    .join("\n\n");

  // Collect all JS/TS/JSX/TSX/JSON modules in the workspace
  const moduleFiles: Record<string, string> = {};
  for (const p of paths) {
    if (/\.(?:tsx|ts|jsx|js|mjs|cjs|json)$/i.test(p)) {
      moduleFiles[p] = files[p].content;
    }
  }

  const doc = `<!doctype html><html><head><meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>${escapeHtml(titleText)}</title>
${externalFontLinks.join("\n")}
<script src="${TAILWIND_CDN}"></script>
<script src="${REACT_CDN}"></script>
<script src="${REACT_DOM_CDN}"></script>
<script src="${BABEL_CDN}"></script>
${BASE_PREVIEW_STYLE}
${combinedCss ? `<style data-ws-bundle="css">\n${combinedCss}\n</style>` : ""}
</head>
<body><div id="root"></div>
<script type="application/json" id="__ws_modules">${esc(JSON.stringify(moduleFiles))}</${"script"}>
<script>
(function(){
  var root = document.getElementById('root');
  function fail(msg){
    root.innerHTML = '<pre data-juno-error style="margin:0;padding:16px;color:#b91c1c;white-space:pre-wrap;font:13px/1.6 ui-monospace,SFMono-Regular,monospace">' + String(msg).replace(/[&<]/g, function(c){ return c === '&' ? '&amp;' : '&lt;'; }) + '</pre>';
  }
  function errText(e){
    var m = e && e.message ? String(e.message) : '';
    var s = e && e.stack ? String(e.stack) : '';
    return (m && s && s.indexOf(m) === -1) ? (m + '\\n' + s) : (s || m || String(e));
  }
  if(!window.React || !window.ReactDOM){ fail('Could not load React runtime (offline?).'); return; }
  if(!window.Babel){ fail('Could not load Babel compiler (offline?).'); return; }
  ${LUCIDE_PROXY_SHIM}

  var rawFiles = JSON.parse(document.getElementById('__ws_modules').textContent || '{}');
  var cache = {};
  var exts = ['', '.tsx', '.ts', '.jsx', '.js', '.json', '/index.tsx', '/index.ts', '/index.jsx', '/index.js'];

  function resolveModule(from, spec){
    if(spec === 'react' || spec === 'react/jsx-runtime') return '__builtin:react';
    if(spec === 'react-dom' || spec === 'react-dom/client') return '__builtin:react-dom';
    if(spec === 'lucide-react') return '__builtin:lucide-react';
    if(/\\.css$/i.test(spec)) return '__builtin:css';
    var clean = spec;
    if(clean.startsWith('@/')) clean = 'src/' + clean.slice(2);
    else if(clean.startsWith('/')) clean = clean.replace(/^\\/+/, '');
    else if(clean.startsWith('.')){
      var dir = from.indexOf('/') >= 0 ? from.slice(0, from.lastIndexOf('/')) : '';
      var parts = (dir ? dir + '/' + clean : clean).split('/');
      var stack = [];
      for(var i=0;i<parts.length;i++){
        var seg = parts[i];
        if(!seg || seg === '.') continue;
        if(seg === '..') stack.pop();
        else stack.push(seg);
      }
      clean = stack.join('/');
    }
    for(var j=0;j<exts.length;j++){
      var cand = clean + exts[j];
      if(Object.prototype.hasOwnProperty.call(rawFiles, cand)) return cand;
    }
    if(clean.startsWith('src/')){
      var noSrc = clean.slice(4);
      for(var k=0;k<exts.length;k++){
        var cand2 = noSrc + exts[k];
        if(Object.prototype.hasOwnProperty.call(rawFiles, cand2)) return cand2;
      }
    }
    return null;
  }

  function requireMod(from, spec){
    var resolved = resolveModule(from, spec);
    if(resolved === '__builtin:react'){
      return Object.assign({ __esModule: true, default: window.React }, window.React);
    }
    if(resolved === '__builtin:react-dom'){
      return Object.assign({ __esModule: true, default: window.ReactDOM }, window.ReactDOM);
    }
    if(resolved === '__builtin:lucide-react') return __WsLucideProxy;
    if(resolved === '__builtin:css') return {};
    if(!resolved) throw new Error('Cannot resolve module "' + spec + '" from "' + from + '"');
    return loadMod(resolved);
  }

  function loadMod(path){
    if(cache[path]) return cache[path].exports;
    if(/\\.json$/i.test(path)){
      var data = JSON.parse(rawFiles[path]);
      cache[path] = { exports: data };
      return data;
    }
    var mod = { exports: {} };
    cache[path] = mod;
    var source = rawFiles[path];
    var out = Babel.transform(source, {
      filename: path.endsWith('.js') || path.endsWith('.jsx') ? path : (path.endsWith('.tsx') ? path : path + '.tsx'),
      presets: [
        [Babel.availablePresets['react'], { runtime: 'classic' }],
        [Babel.availablePresets['typescript'], { onlyRemoveTypeImports: true }],
        [Babel.availablePresets['env'], { modules: 'commonjs' }]
      ]
    }).code;
    var fn = new Function('require', 'module', 'exports', 'React', 'ReactDOM', out);
    fn(function(spec){ return requireMod(path, spec); }, mod, mod.exports, window.React, window.ReactDOM);
    return mod.exports;
  }

  try {
    var entry = ${JSON.stringify(entryPath)};
    var exportsObj = loadMod(entry);
    if(root.childNodes.length === 0){
      var C = exportsObj && (exportsObj.default || exportsObj.App || exportsObj.Page);
      if(!C && exportsObj){
        var keys = Object.keys(exportsObj);
        for(var i=0;i<keys.length;i++){
          if(/^[A-Z]/.test(keys[i]) && typeof exportsObj[keys[i]] === 'function'){ C = exportsObj[keys[i]]; break; }
        }
      }
      if(!C){ fail('No default React component exported from ' + entry); return; }
      class ErrorBoundary extends React.Component {
        constructor(props){ super(props); this.state = { error: null }; }
        static getDerivedStateFromError(error){ return { error: error }; }
        componentDidCatch(error){ console.error(errText(error)); }
        render(){
          if(this.state.error) return React.createElement('pre', { 'data-juno-error': true, style: { margin: 0, padding: 16, color: '#b91c1c', whiteSpace: 'pre-wrap', font: '13px/1.6 ui-monospace,SFMono-Regular,monospace' } }, errText(this.state.error));
          return this.props.children;
        }
      }
      ReactDOM.createRoot(root).render(React.createElement(ErrorBoundary, null, React.createElement(C)));
    }
  } catch (e) {
    console.error(errText(e));
    fail(errText(e));
  }
})();
</${"script"}></body></html>`;

  return wrapWithSandboxChrome(doc, profile);
}

/**
 * Returns true when a multi-file `PatchSession` contains renderable web assets
 * (HTML, React/TSX/JSX, SVG, or CSS) that can preview live in `WorkspaceRightPane`.
 */
export function canPreviewPatchSession(
  files: Readonly<Record<string, FileSnapshotLike>> | null | undefined,
): boolean {
  if (!files) return false;
  const paths = Object.keys(files);
  if (paths.length === 0) return false;
  return Boolean(
    findHtmlEntry(paths) ||
      findReactEntry(paths) ||
      paths.some((p) => /\.(?:svg|css)$/i.test(p)),
  );
}

/**
 * Assembles a multi-file `PatchSession` into a single sandbox-isolated HTML
 * document ready for `SandboxDocumentFrame` (opaque origin, ZERO `srcDoc`,
 * ZERO `allow-same-origin`).
 */
export function assembleWorkspacePreviewDocument(
  files: Readonly<Record<string, FileSnapshotLike>> | null | undefined,
  profile: SandboxProfile = "private",
): WorkspacePreviewDocument | null {
  if (!files) return null;
  const paths = Object.keys(files).sort();
  if (paths.length === 0) return null;

  const htmlEntry = findHtmlEntry(paths);
  const reactEntry = findReactEntry(paths);

  // If the project has TSX/JSX React components (e.g., Vite/React project with
  // index.html referencing src/main.tsx, or src/App.tsx), bundle via the React
  // virtual-module runtime so imports across components work seamlessly.
  if (reactEntry && (!htmlEntry || htmlReferencesTsxOrJsx(files[htmlEntry].content))) {
    return {
      html: buildReactMultiFileDoc(files, reactEntry, profile),
      entryPath: reactEntry,
      mode: "react",
      fileCount: paths.length,
    };
  }

  if (htmlEntry) {
    return {
      html: buildHtmlMultiFileDoc(files, htmlEntry, profile),
      entryPath: htmlEntry,
      mode: "html",
      fileCount: paths.length,
    };
  }

  if (reactEntry) {
    return {
      html: buildReactMultiFileDoc(files, reactEntry, profile),
      entryPath: reactEntry,
      mode: "react",
      fileCount: paths.length,
    };
  }

  const svgEntry = paths.find((p) => /\.svg$/i.test(p));
  if (svgEntry) {
    const doc = `<!doctype html><html><head><meta charset="utf-8"/>${BASE_PREVIEW_STYLE}<style>body{display:grid;place-items:center;min-height:100vh;background:#fff}svg{max-width:100%;height:auto}</style></head><body>${files[svgEntry].content}</body></html>`;
    return {
      html: wrapWithSandboxChrome(doc, profile),
      entryPath: svgEntry,
      mode: "svg",
      fileCount: paths.length,
    };
  }

  const cssEntry = paths.find((p) => /\.css$/i.test(p));
  if (cssEntry) {
    const doc = `<!doctype html><html><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><style>${files[cssEntry].content}</style></head><body><main style="font-family:ui-sans-serif,system-ui,sans-serif;padding:24px;max-width:720px;margin:0 auto;line-height:1.6"><h1>Heading one</h1><h2>Heading two</h2><p>Paragraph with <a href="#">link</a>, <strong>bold</strong>, and <code>code</code>.</p><button>Button</button></main></body></html>`;
    return {
      html: wrapWithSandboxChrome(doc, profile),
      entryPath: cssEntry,
      mode: "css",
      fileCount: paths.length,
    };
  }

  return null;
}
