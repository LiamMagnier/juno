export { autoCloseMDX, type AutoCloseResult } from "@/lib/live-ui/compiler/auto-close";
export {
  compileIntelligentUI,
  createIncrementalCompiler,
  extractMdxSummaryLines,
} from "@/lib/live-ui/compiler/compiler";
export {
  appleMapsLink,
  createAsyncSlotResolver,
  defaultResolveAsyncSlot,
  googleDirectionsLink,
  type AsyncSlotFetcher,
} from "@/lib/live-ui/compiler/async-resolver";
export {
  ALLOWED_PRIMITIVES,
  COMPILER_LIMITS,
  type AsyncSlotPatch,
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
