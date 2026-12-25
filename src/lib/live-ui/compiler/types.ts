/**
 * Deterministic IR types for Alevr's Intelligent Live UI compiler
 * (MDX + inline JS + JSX primitives -> safe, bounded, reconcilable program).
 */

import type { SandboxExpr, SandboxStmt } from "@/lib/live-ui/runtime/sandbox-eval";

export const COMPILER_LIMITS = {
  maxSourceChars: 32_000,
  maxNodes: 240,
  maxDepth: 16,
  maxStateHooks: 24,
  maxDerived: 40,
  maxHandlers: 64,
  maxPropsPerNode: 24,
  maxAsyncSlots: 16,
  maxTextChars: 4_000,
} as const;

export const ALLOWED_PRIMITIVES = [
  "Box",
  "Stack",
  "Grid",
  "Heading",
  "Text",
  "Button",
  "Slider",
  "Checkbox",
  "Input",
  "Select",
  "Toggle",
  "Tabs",
  "Tab",
  "Card",
  "Metric",
  "Badge",
  "Chart",
  "Table",
  "Callout",
  "Divider",
  "Progress",
  "Image",
  "Map",
  "Pending",
] as const;

export type LivePrimitiveName = (typeof ALLOWED_PRIMITIVES)[number];

export interface CompiledStateDecl {
  /** Hook variable name, e.g. "tip" */
  name: string;
  /** Hook setter name, e.g. "setTip" */
  setter: string;
  /** Stable slot index in declaration order */
  hookIndex: number;
  /** Initial value expression AST */
  initialExpr: SandboxExpr;
  /** Raw source for debugging / diagnostics */
  rawInitial: string;
}

export interface CompiledDerivedDecl {
  /** Variable name, e.g. "total" */
  name: string;
  /** Pure derived expression AST */
  expr: SandboxExpr;
  /** Optional dependency identifiers from useMemo */
  deps?: string[];
}

export interface CompiledHandler {
  id: string;
  /** Parameter names (e.g. ["val"] or ["e"]) */
  params: string[];
  /** Statement body executed inside the zero-network sandbox */
  body: SandboxStmt[];
}

export type CompiledPropValue =
  | { kind: "literal"; value: string | number | boolean | null }
  | { kind: "expr"; expr: SandboxExpr }
  | { kind: "handler"; handlerId: string };

export type CompiledNode =
  | {
      kind: "element";
      /** Stable structural identity for reconciler diffing */
      nodeId: string;
      tag: LivePrimitiveName;
      /** Optional explicit key expression */
      explicitKey?: SandboxExpr;
      props: Record<string, CompiledPropValue>;
      children: CompiledNode[];
      /** True while this container's closing tag was implicitly supplied during streaming */
      autoClosed?: boolean;
    }
  | {
      kind: "markdown";
      nodeId: string;
      text: string;
    }
  | {
      kind: "expr";
      nodeId: string;
      expr: SandboxExpr;
    }
  | {
      kind: "cond";
      nodeId: string;
      test: SandboxExpr;
      consequent: CompiledNode[];
      alternate: CompiledNode[];
    }
  | {
      kind: "map";
      nodeId: string;
      listExpr: SandboxExpr;
      itemVar: string;
      indexVar?: string;
      body: CompiledNode[];
    }
  | {
      kind: "pending";
      nodeId: string;
    };

export interface AsyncSlotRef {
  /** Stable slot signature ("image:paris cafe" or "map:lisbon") */
  slotId: string;
  nodeId: string;
  kind: "image" | "map";
  query: string;
  alt?: string;
  caption?: string;
  stops?: Array<{ name: string; time?: string; note?: string; query?: string }>;
}

export interface AsyncSlotPatch {
  slotId: string;
  kind: "image" | "map";
  status: "pending" | "ready" | "error";
  title?: string;
  subtitle?: string;
  /** Safe inline SVG data URI or validated URL (never arbitrary third-party JS) */
  svgMarkup?: string;
  accentHue?: number;
  aspect?: string;
  attribution?: string;
  mapLinks?: {
    appleUrl: string;
    googleRouteUrl: string | null;
    stops: Array<{ name: string; time?: string; note?: string; query: string; appleUrl: string }>;
  };
}

export interface CompiledLiveProgram {
  version: 1;
  title?: string;
  stateDecls: CompiledStateDecl[];
  derivedDecls: CompiledDerivedDecl[];
  handlers: Record<string, CompiledHandler>;
  root: CompiledNode[];
  asyncSlots: AsyncSlotRef[];
  streaming: boolean;
  openTags: string[];
  diagnostics: string[];
  stats: {
    sourceChars: number;
    nodeCount: number;
    maxDepth: number;
  };
}

export interface CompileResult {
  program: CompiledLiveProgram | null;
  error?: string;
}
