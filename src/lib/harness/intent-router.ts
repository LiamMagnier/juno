/**
 * Automatic Unified Intent & Capability Router for Alevr's ONE Harness.
 *
 * Pure, deterministic, zero-latency (`server-only`-free, zero module-level
 * mutable state) router that inspects every user turn and seamlessly engages
 * the right capabilities across:
 *   - `chat`  (default: conversational Q&A, writing, research, Intelligent Live UI, Canvas)
 *   - `code`  (repo/file edits, debugging, stack traces, refactoring, PR/diff review,
 *              test/lint/build runs, active workspace or PatchSession)
 *   - `work`  (autonomous multi-step deliverables, recurring workflows, browser/computer-use,
 *              multi-connector orchestration, active Orbit sandbox)
 *
 * Supports smooth mid-conversation escalation (e.g., starting in Chat and
 * escalating naturally into Code or Work/Orbit on turn 3 without switching apps
 * or losing context) and sticky continuity on terse follow-ups.
 */

import { detectBackgroundWork } from "@/lib/chat/work-intent";
import type { HarnessMode } from "./types";

export type UnifiedMode = "chat" | "code" | "work";

export type UnifiedCapability =
  | "canvas"
  | "live_ui"
  | "code_tools"
  | "patch_session"
  | "verifier_critic"
  | "orbit_sandbox"
  | "hitl_gates"
  | "artifact_promotion"
  | "recurring_workflow"
  | "browser_use"
  | "multi_connector";

export type UnifiedSuggestedPaneTab = "files" | "diff" | "terminal" | "preview" | "activity";

export interface UnifiedAttachmentHint {
  fileName?: string | null;
  mimeType?: string | null;
  kind?: string | null;
}

export interface UnifiedIntentInput {
  text: string | null | undefined;
  attachments?: readonly UnifiedAttachmentHint[];
  hasWorkspaceTarget?: boolean;
  hasActivePatchSession?: boolean;
  hasActiveSandbox?: boolean;
  hasCodeFences?: boolean;
  recentModes?: readonly UnifiedMode[];
  explicitOverride?: UnifiedMode | null;
  /** Armed third-party connectors (Slack, Linear, GitHub, Gmail, etc.). */
  activeConnectorCount?: number;
  /** Local synced Mac folder grant attached to the turn. */
  hasLocalFolder?: boolean;
  /** Stored conversation kind (`code` conversations default to workspace context). */
  conversationKind?: "chat" | "code";
}

export interface UnifiedIntentDecision {
  mode: UnifiedMode;
  /** Canonical HarnessMode for `src/lib/harness` (`orbit` for work turns). */
  harnessMode: HarnessMode;
  /** Calibrated confidence score in [0, 1]. */
  confidence: number;
  /** Previous mode when this turn transitioned mid-conversation; null otherwise. */
  escalatedFrom: UnifiedMode | null;
  /** True when `explicitOverride` forced the routed mode. */
  overridden: boolean;
  /** Capabilities auto-engaged for this turn. */
  capabilities: readonly UnifiedCapability[];
  /** Suggested tab to open in `WorkspaceRightPane` when technical output streams. */
  suggestedPaneTab: UnifiedSuggestedPaneTab | null;
  /** Whether `WorkspaceRightPane` should auto-open when patch/sandbox events arrive. */
  autoOpenPane: boolean;
  /** True when the turn asks to build/edit a real multi-file Code project workspace (not a quick 1-file Live-UI widget). */
  wantsProjectWorkspace: boolean;
  /** True when the user explicitly asked for Code mode / a real project instead of a single-file chat artifact. */
  explicitCodeRequest: boolean;
  /** True when the turn is a strong Intelligent Live UI / interactive widget prompt. */
  liveUiSignal: boolean;
  /** True when the turn asks for a recurring schedule/routine. */
  recurringSignal: boolean;
  /** Compact, secret-free reason tags explaining the routing decision. */
  reasons: readonly string[];
  /** Deterministic raw scores per mode for inspection and tests. */
  scores: Readonly<Record<UnifiedMode, number>>;
}

export interface UnifiedModePillView {
  mode: "code" | "work";
  label: string;
  detail: string;
  escalated: boolean;
  suggestedPaneTab: UnifiedSuggestedPaneTab | null;
}

/**
 * Wire-safe additive metadata attached to `ClientActivityEvent` when the
 * unified harness auto-engages Code or Work/Orbit mode.
 */
export interface UnifiedHarnessActivityMeta {
  mode: UnifiedMode;
  harnessMode: HarnessMode;
  confidence: number;
  escalatedFrom: UnifiedMode | null;
  overridden: boolean;
  /** True when the model itself chose to escalate via workspace or Orbit tools mid-turn. */
  modelChosen?: boolean;
  suggestedPaneTab: UnifiedSuggestedPaneTab | null;
  autoOpenPane: boolean;
  wantsProjectWorkspace?: boolean;
  explicitCodeRequest?: boolean;
  capabilities: readonly UnifiedCapability[];
  reasons: readonly string[];
}

/** Reads the newest additive `harness` metadata attached to a message's activity rows. */
export function readUnifiedHarnessActivityMeta(
  activity: readonly unknown[] | undefined,
): UnifiedHarnessActivityMeta | null {
  if (!activity || activity.length === 0) return null;
  for (let i = activity.length - 1; i >= 0; i -= 1) {
    const entry = activity[i];
    if (!entry || typeof entry !== "object") continue;
    const raw = (entry as { harness?: unknown }).harness;
    if (!raw || typeof raw !== "object") continue;
    const h = raw as Partial<UnifiedHarnessActivityMeta>;
    if (h.mode !== "chat" && h.mode !== "code" && h.mode !== "work") continue;
    return {
      mode: h.mode,
      harnessMode:
        h.harnessMode === "chat" || h.harnessMode === "code" || h.harnessMode === "work" || h.harnessMode === "orbit"
          ? h.harnessMode
          : h.mode === "work"
            ? "orbit"
            : h.mode,
      confidence: typeof h.confidence === "number" ? h.confidence : 0.8,
      escalatedFrom:
        h.escalatedFrom === "chat" || h.escalatedFrom === "code" || h.escalatedFrom === "work"
          ? h.escalatedFrom
          : null,
      overridden: h.overridden === true,
      suggestedPaneTab:
        h.suggestedPaneTab === "files" ||
        h.suggestedPaneTab === "diff" ||
        h.suggestedPaneTab === "terminal" ||
        h.suggestedPaneTab === "preview" ||
        h.suggestedPaneTab === "activity"
          ? h.suggestedPaneTab
          : null,
      autoOpenPane: h.autoOpenPane === true,
      ...(typeof h.modelChosen === "boolean" ? { modelChosen: h.modelChosen } : {}),
      ...(typeof h.wantsProjectWorkspace === "boolean" ? { wantsProjectWorkspace: h.wantsProjectWorkspace } : {}),
      ...(typeof h.explicitCodeRequest === "boolean" ? { explicitCodeRequest: h.explicitCodeRequest } : {}),
      capabilities: Array.isArray(h.capabilities) ? h.capabilities : [],
      reasons: Array.isArray(h.reasons) ? h.reasons : [],
    };
  }
  return null;
}

// ── Pattern Tables (immutable literals, zero runtime state) ─────────────────

const NON_CODE_FENCE_LANGS: ReadonlySet<string> = new Set([
  "live-ui",
  "juno-live",
  "intelligent-ui",
  "live",
  "live-html",
  "mermaid",
  "markdown",
  "md",
  "txt",
  "text",
  "plain",
  "plaintext",
]);

/** Fold Latin/French diacritics so accented & unaccented text match identically. */
function normalizeIntentText(input: string): string {
  return input.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

const CODE_FILE_EXT_RE =
  /\.(?:[cm]?[jt]sx?|py|rs|go|swift|java|kt|kts|rb|php|cs|cpp|cc|cxx|c|h|hpp|sh|bash|zsh|ps1|sql|css|scss|less|html|vue|svelte|astro|graphql|gql|prisma|proto|dockerfile|makefile|diff|patch|toml|ya?ml|jsonc?)\b/i;

const CODE_PATH_RE =
  /(?:^|[\s`"'(])(?:src|lib|app|tests?|packages?|components?|scripts?|runner|native|server|client|api|cmd|pkg|internal)\/[\w./-]+|(?:^|[\s`"'(])[\w.-]+\.(?:tsx?|jsx?|py|rs|go|swift|java|cpp|c|h|rb|sh|sql|prisma|css|json|toml|ya?ml)\b(?::\d+)?/i;

const STACK_TRACE_RE =
  /\b(?:TypeError|ReferenceError|SyntaxError|RangeError|EvalError|URIError|AggregateError|AssertionError|NullPointerException|KeyError|ValueError|AttributeError|IndexError|ImportError|ModuleNotFoundError|Segmentation fault|UnhandledPromiseRejection|ENOENT|EACCES|EPERM|ECONNREFUSED|TS\d{4}|ERR_[A-Z0-9_]+)\b|Traceback \(most recent call last\)|^\s*at\s+[\w.$<>]+\s+\([^)]+:\d+:\d+\)/m;

const CODE_ACTION_RE =
  /\b(?:refactor(?:ise[rz]?|ing)?|debug(?:ge[rz]?)?|fix\s+(?:the\s+|this\s+|a\s+)?(?:bug|error|crash|regression|type\s*error|failing|broken|build|lint|test|issue)|corrige[rz]?\s+(?:le\s+|la\s+|ce\s+|cette\s+|l'|un\s+|une\s+|mon\s+)?(?:bug|erreur|plantage|crash|regression|build|lint|test|probleme|code)|repare[rz]?\s+(?:le\s+|ce\s+)?(?:bug|build|code|test)|implement(?:e[rz]?)?|patch|cherry-?pick|merge\s+conflict|conflit\s+de\s+fusion|code\s+review|revue\s+de\s+code|review\s+(?:this\s+|the\s+)?(?:pr|pull\s+request|diff|patch|commit)|git\s+(?:diff|commit|rebase|bisect|stash|checkout|branch|blame)|stack\s*trace|trace\s+d'erreur|unit\s+tests?|integration\s+tests?|tests?\s+unitaires?|tests?\s+d'integration|ecris\s+des\s+tests|typecheck|type-?check|eslint|prettier|vitest|jest|pytest|cargo\s+(?:test|build|clippy|check)|tsc\b|npm\s+(?:test|run)|pnpm\s+(?:test|run)|next\s+build|migration|schema\.prisma|dockerfile|ci\/cd|regex|sql\s+query|requete\s+sql|api\s+route|route\s+api|endpoint|component|composant|hook|reducer)\b/i;

/**
 * Explicit user request (EN + FR) to engage Code mode or build a real multi-file project
 * (e.g., "no use code like i want a real project", "use code mode", "passe en mode code",
 * "crée une vraie appli", "vrai projet multi-fichiers").
 */
const EXPLICIT_CODE_REQUEST_RE =
  /\b(?:(?:no,?\s*)?use\s+code(?:\s+mode|\s+workspace)?|switch\s+to\s+code(?:\s+mode)?|in\s+code\s+mode|open\s+(?:in\s+)?code(?:\s+mode|\s+workspace)?|code\s+workspace|(?:want|need|give\s+me|build|create|make|start|scaffold|set\s+up)\s+(?:me\s+)?(?:a\s+|an\s+)?real\s+(?:multi-?file\s+)?(?:code\s+)?(?:project|web\s*app|webapp|app|application|website|web\s*site|site|repo|codebase|workspace)|real\s+(?:code\s+)?project|multi-?file\s+(?:project|web\s*app|webapp|app|website|site|codebase|workspace)|not\s+(?:a\s+|an\s+)?(?:single[- ]file|html\s+artifact|artifact)|(?:passe[rz]?|bascul(?:e|er)|mets[- ]toi|utilise[rz]?|ouvre[rz]?)\s+(?:en\s+|le\s+|dans\s+le\s+)?mode\s+code|espace\s+(?:de\s+)?code|(?:un\s+|une\s+)?vrai[e]?\s+(?:projet|appli(?:cation)?|site(?:\s+web)?|web\s*app|codebase)|projet\s+multi[- ]fichiers?|pas\s+un\s+(?:simple\s+)?(?:fichier\s+html|artefact|artifact))\b/i;

/**
 * Real software/website/app project creation requests (EN + FR) that deserve a
 * structured multi-file Code workspace rather than a single-file HTML blob:
 *   - "Code me the best looking website"
 *   - "Fais-moi un site", "Crée une vraie appli", "Code un dashboard"
 *   - "Build me a real web app", "Create a React/Next.js/Vite project"
 * Deliberately does NOT match single-file interactive Live-UI widgets
 * ("interactive mortgage calculator with sliders", "calculatrice interactive",
 * "flashcards", "quiz") or Work/Orbit prose deliverables ("report and spreadsheet").
 */
const CODE_BUILD_PROJECT_RE =
  /\b(?:code(?:r)?\s+(?:me\s+|moi\s+)?(?:a\s+|an\s+|the\s+|un\s+|une\s+|le\s+|la\s+)?(?:[\w-]+\s+){0,5}(?:website|web\s*site|web\s*app|webapp|app|appli|application|site(?:\s+web|\s+vitrine)?|landing\s+page|portfolio|dashboard|tableau\s+de\s+bord|storefront|boutique(?:\s+en\s+ligne)?|e-?commerce|game|jeu|project|projet|saas|blog|clone|frontend|backend|server|serveur|cli|api|extension)|(?:build|create|make|develop|scaffold|bootstrap|generate|architect|init(?:ialize)?|set\s+up|start)\s+(?:me\s+)?(?:a\s+|an\s+|the\s+|new\s+)?(?:[\w./-]+\s+){0,5}(?:(?:react|next\.?js|vite|vue|svelte|astro|angular|express|fastapi|flask|django|node\.?js|typescript|tailwind|full[- ]?stack|multi[- ]?file)\s+(?:[\w./-]+\s+){0,3})?(?:website|web\s*site|web\s*app|webapp|application|landing\s+page|portfolio\s+(?:site|website|app)|e-?commerce\s+(?:site|store|app|website)|saas\s+(?:app|website|landing|dashboard|project)|full[- ]?stack\s+(?:app|project|site)|code\s+project|web\s+project|starter\s+project|frontend\s+(?:app|project)|backend\s+(?:api|server|service|project)|rest\s+api|graphql\s+api|cli\s+tool|chrome\s+extension|vscode\s+extension)|(?:build|create|scaffold|init(?:ialize)?|set\s+up|start)\s+(?:me\s+)?(?:a\s+|an\s+|new\s+)?(?:react|next\.?js|vite|vue|svelte|astro|angular|node\.?js|typescript|python|rust|go)(?:\/(?:react|next\.?js|vite|vue|svelte|typescript|tailwind))*\s+(?:project|app|repo|workspace|template|site|website)|(?:fais|faire|cree[rz]?|construis|construire|developpe[rz]?|genere[rz]?|monte[rz]?|prepare[rz]?|lance[rz]?)(?:[- ]moi)?\s+(?:un\s+|une\s+|le\s+|la\s+|mon\s+|notre\s+)?(?:[\w./-]+\s+){0,4}(?:site(?:\s+web|\s+vitrine|\s+internet)?|appli(?:cation)?(?:\s+web)?|web\s*app|webapp|landing\s+page|portfolio|dashboard|tableau\s+de\s+bord|boutique(?:\s+en\s+ligne)?|e-?commerce|saas|projet\s+(?:web|code|react|next\.?js|vite|vue|svelte|node|typescript|python|full[- ]?stack)|api(?:\s+rest|\s+graphql)?|backend|frontend|serveur|extension\s+chrome))\b/i;

const CODE_DIFF_RE =
  /\b(?:diff|pull\s+request|\bpr\b|patch|hunk|rollback|revert|code\s+review|revue\s+de\s+code|git\s+diff|changes?\s+between|annule[rz]?\s+(?:les\s+)?(?:changements?|modifications?)|reviens\s+en\s+arriere)\b/i;

const CODE_TERMINAL_RE =
  /\b(?:run\s+(?:the\s+|all\s+)?(?:(?:unit|integration|e2e|failing)\s+)?(?:tests?|lint|typecheck|build|checks?|suite|script)|(?:lance[rz]?|execute[rz]?|fais\s+tourner)\s+(?:les\s+|le\s+)?(?:tests?|lint|typecheck|build|script)|stack\s*trace|trace\s+d'erreur|exit\s+code|code\s+de\s+sortie|stdout|stderr|terminal|console|shell|command|commande|pytest|vitest|jest|eslint|tsc|cargo|npm\s+test|pnpm\s+test|failing\s+test|test\s+qui\s+echoue)\b/i;

const CODE_CONTINUATION_RE =
  /^\s*(?:(?:now|maintenant)\s+)?(?:fix|update|edit|change|rename|refactor|test|run|check|revert|rollback|undo|commit|apply|corrige|modifie|change|renomme|refactorise|teste|lance|verifie|annule|applique|reessaie|nettoie|also\s+(?:update|fix|add|remove|test)|ajoute\s+(?:aussi\s+)?(?:un\s+)?(?:test|type|fichier)|looks?\s+good|c'est\s+bon|try\s+again|add\s+(?:a\s+)?(?:test|unit\s+test|check|type)|make\s+it\s+pass|clean\s+(?:it|that)\s+up)\b/i;

const WORK_BROWSER_RE =
  /\b(?:open\s+(?:a\s+|the\s+)?browser|navigate\s+to|browse\s+to|click\s+(?:through|on)|fill\s+(?:out|in)\s+the\s+form|log\s+in(?:to)?\s+|scrape\s+(?:the\s+|all\s+)?|headless\s+browser|computer\s+use|use\s+the\s+browser|take\s+a\s+screenshot\s+of|automate\s+(?:in\s+)?(?:the\s+)?browser|ouvre[rz]?\s+(?:un\s+|le\s+)?navigateur|va\s+sur\s+(?:le\s+site|la\s+page)|navigue[rz]?\s+vers|remplis?\s+(?:le\s+)?formulaire|connecte[- ]toi\s+a|prends?\s+une\s+capture\s+d'ecran|automatise[rz]?\s+(?:dans\s+)?le\s+navigateur|utilise[rz]?\s+(?:l'ordinateur|le\s+navigateur))\b/i;

const WORK_ORBIT_RE =
  /\b(?:orbit\s+(?:sandbox|agent|mission|run|task)|isolated\s+sandbox|sandbox\s+isole|run\s+in\s+(?:a\s+|the\s+)?(?:sandbox|background|orbit)|background\s+(?:task|job|workflow)|autonomous\s+(?:workflow|task|agent|run)|delegate\s+(?:this|a\s+task|to\s+orbit)|launch\s+(?:a\s+|an\s+)?(?:background\s+|autonomous\s+|orbit\s+)?(?:task|agent|mission)|monitor\s+(?:every|until|continuously)|pause\s+(?:the\s+)?sandbox|resume\s+(?:the\s+)?sandbox|(?:lance[rz]?|demarre[rz]?|execute[rz]?|envoie[rz]?)\s+(?:un\s+|une\s+)?(?:agent(?:\s+autonome|\s+orbit)?|tache(?:\s+de\s+fond|\s+en\s+arriere-plan|\s+autonome)?|mission(?:\s+orbit)?|workflow\s+autonome|orbit)|(?:fais|faire|lance[rz]?|execute[rz]?|tourne[rz]?)\s+(?:ca\s+|cela\s+|le\s+)?en\s+arriere[- ]plan|(?:en\s+autonomie|de\s+maniere\s+autonome)|delegue[rz]?\s+(?:ca|cela|cette\s+tache|a\s+(?:un\s+agent|orbit))|surveille[rz]?\s+(?:en\s+continu|toutes\s+les)|mets?\s+en\s+pause\s+le\s+sandbox)\b/i;

const WORK_CONNECTOR_NAMES_RE =
  /\b(?:slack|linear|notion|gmail|google\s+(?:calendar|drive|docs|sheets)|jira|confluence|hubspot|salesforce|stripe|airtable|asana|trello|discord|outlook|zendesk|intercom|figma|github\s+(?:issues?|prs?))\b/gi;

const WORK_CONNECTOR_VERB_RE =
  /\b(?:check|triage|sync|fetch|pull|collect|gather|summarize|send|post|file|create|update|assign|email|notify|schedule|export|audit|compile|verifie[rz]?|trie[rz]?|synchronise[rz]?|recupere[rz]?|rassemble[rz]?|resume[rz]?|envoie[rz]?|envoyer|publie[rz]?|cree[rz]?|mets?\s+a\s+jour|assigne[rz]?|notifie[rz]?|planifie[rz]?|exporte[rz]?|audite[rz]?|compile[rz]?)\b/i;

const WORK_CONTINUATION_RE =
  /^\s*(?:keep\s+going|continue|poursuis|check\s+the\s+next|passe\s+au\s+suivant|export\s+(?:as|to)|exporte\s+(?:en|vers)|pause|mets\s+en\s+pause|resume|reprends|stop\s+the\s+(?:task|sandbox|run)|arrete\s+la\s+(?:tache|mission|sandbox)|add\s+that\s+to\s+the\s+(?:report|sheet|deck|task)|ajoute\s+ca\s+au\s+(?:rapport|tableau|document)|also\s+(?:post|send|email|export|include))\b/i;

const LIVE_UI_SIGNAL_RE =
  /\b(?:interactive\s+(?:calculator|widget|chart|graph|dashboard|timeline|flashcards?|quiz|simulator|converter|explorer|planner|budget|timer|tool|visualizer|diagram|table)|(?:calculatrice|calculateur|simulateur|convertisseur|quiz|graphique|tableau|widget)\s+interactif(?:ve)?|avec\s+des\s+curseurs?|cartes?\s+memoire|with\s+sliders?|mortgage\s+calculator|compound\s+interest\s+calculator|loan\s+calculator|roi\s+calculator|unit\s+converter|quiz\s+me|flashcards?\s+(?:for|on|to)|visuali[sz]e\s+interactively|visualise[rz]?\s+de\s+maniere\s+interactive|live\s+ui|interactive\s+walkthrough)\b/i;

const PURE_CHAT_DEESCALATE_RE =
  /^\s*(?:(?:thanks?!?\s+|merci!?\s+)?)(?:by\s+the\s+way|au\s+fait|unrelated|hors\s+sujet|quick\s+question|question\s+rapide|what(?:'s|\s+is|\s+are)\s+(?:the\s+)?(?:capital|weather|recipe|history|meaning|best\s+time|difference\s+between)|quel(?:le)?s?\s+(?:est|sont)\s+(?:la\s+|le\s+)?(?:capitale|meteo|recette|histoire|signification|meilleur\s+moment|difference\s+entre)|explain\s+(?:like\s+i'?m|how|why|what)|explique(?:[- ]moi)?\s+(?:comment|pourquoi|ce\s+qu|simplement)|tell\s+me\s+(?:a\s+story|about)|raconte(?:[- ]moi)?|write\s+(?:a\s+)?(?:poem|email|letter|essay|blog\s+post|story)|ecris\s+(?:un\s+|une\s+)?(?:poeme|email|mail|lettre|essai|histoire))\b/i;

/** Detect whether `text` includes at least one non-trivial code fence (excluding Live UI/Markdown fences). */
export function hasCodeFenceInText(text: string | null | undefined): boolean {
  if (!text || !text.includes("```")) return false;
  const matches = text.matchAll(/```([a-zA-Z0-9_+-]*)\s*\n/g);
  for (const m of matches) {
    const lang = (m[1] ?? "").toLowerCase();
    if (!lang) return true;
    if (!NON_CODE_FENCE_LANGS.has(lang)) return true;
  }
  return false;
}

function hasCodeAttachment(attachments: readonly UnifiedAttachmentHint[] | undefined): boolean {
  if (!attachments || attachments.length === 0) return false;
  for (const att of attachments) {
    const name = att.fileName ?? "";
    const mime = (att.mimeType ?? "").toLowerCase();
    if (name && CODE_FILE_EXT_RE.test(name)) return true;
    if (
      mime.startsWith("text/x-") ||
      mime === "application/javascript" ||
      mime === "text/javascript" ||
      mime === "application/typescript" ||
      mime === "application/x-python-code" ||
      mime === "text/x-diff" ||
      mime === "text/x-patch"
    ) {
      return true;
    }
  }
  return false;
}

function distinctConnectorMentions(text: string): number {
  const matches = text.match(WORK_CONNECTOR_NAMES_RE);
  if (!matches) return 0;
  const seen = new Set<string>();
  for (const raw of matches) {
    seen.add(raw.toLowerCase().replace(/\s+/g, " "));
  }
  return seen.size;
}

function capabilitiesFor(
  mode: UnifiedMode,
  flags: { liveUiSignal: boolean; recurringSignal: boolean; browserSignal: boolean; multiConnectorSignal: boolean },
): UnifiedCapability[] {
  if (mode === "code") {
    return ["code_tools", "patch_session", "verifier_critic", "artifact_promotion"];
  }
  if (mode === "work") {
    const caps: UnifiedCapability[] = ["orbit_sandbox", "hitl_gates", "artifact_promotion"];
    if (flags.recurringSignal) caps.push("recurring_workflow");
    if (flags.browserSignal) caps.push("browser_use");
    if (flags.multiConnectorSignal) caps.push("multi_connector");
    return caps;
  }
  return flags.liveUiSignal ? ["live_ui", "canvas"] : ["canvas", "live_ui"];
}

function suggestedPaneTabFor(
  mode: UnifiedMode,
  text: string,
  flags: { hasActivePatchSession: boolean; hasActiveSandbox: boolean; browserSignal: boolean },
): UnifiedSuggestedPaneTab | null {
  if (mode === "chat") return null;
  if (mode === "code") {
    if (CODE_DIFF_RE.test(text)) return "diff";
    if (CODE_TERMINAL_RE.test(text) || STACK_TRACE_RE.test(text)) return "terminal";
    if (flags.hasActivePatchSession && /\b(review|compare|hunk|revert|rollback)\b/i.test(text)) return "diff";
    return "files";
  }
  // mode === "work"
  if (flags.browserSignal || /\b(preview|dashboard|screenshot|webpage|site)\b/i.test(text)) return "preview";
  if (flags.hasActiveSandbox || /\b(sandbox|terminal|logs?|stdout|stderr|script|shell)\b/i.test(text)) return "terminal";
  return "activity";
}

function computeConfidence(winner: number, runnerUp: number): number {
  if (winner <= 0) return 0.72;
  const margin = Math.max(0, winner - runnerUp);
  const raw = 0.55 + Math.min(0.42, winner * 0.06 + margin * 0.07);
  return Math.round(raw * 100) / 100;
}

/**
 * Deterministic, zero-latency unified intent & capability classifier.
 * Never mutates input or external state.
 */
export function classifyUnifiedIntent(input: UnifiedIntentInput): UnifiedIntentDecision {
  const rawText = (input.text ?? "").trim();
  const text = normalizeIntentText(rawText);
  const recent = input.recentModes ?? [];
  const previousMode: UnifiedMode | null = recent.length > 0 ? recent[recent.length - 1] : null;
  const hasWorkspace = Boolean(input.hasWorkspaceTarget || input.hasLocalFolder || input.conversationKind === "code");
  const hasPatch = Boolean(input.hasActivePatchSession);
  const hasSandbox = Boolean(input.hasActiveSandbox);
  const codeFences = Boolean(input.hasCodeFences || hasCodeFenceInText(rawText));
  const codeAttachment = hasCodeAttachment(input.attachments);
  const connectorCount = input.activeConnectorCount ?? 0;

  const liveUiSignal = LIVE_UI_SIGNAL_RE.test(text);
  const explicitCodeRequest = EXPLICIT_CODE_REQUEST_RE.test(text);
  const codeBuildProject = CODE_BUILD_PROJECT_RE.test(text);
  const browserSignal = WORK_BROWSER_RE.test(text);
  const orbitSignal = WORK_ORBIT_RE.test(text);
  const bgVerdict = detectBackgroundWork(rawText);
  const recurringSignal = bgVerdict.kind === "recurring";
  const mentionedConnectors = distinctConnectorMentions(text);
  const multiConnectorSignal =
    (mentionedConnectors >= 2 && WORK_CONNECTOR_VERB_RE.test(text)) ||
    (connectorCount >= 2 && WORK_CONNECTOR_VERB_RE.test(text) && mentionedConnectors >= 1);

  // 1. Explicit user/caller override always wins cleanly.
  if (input.explicitOverride) {
    const mode = input.explicitOverride;
    const escalatedFrom = previousMode && previousMode !== mode ? previousMode : null;
    return {
      mode,
      harnessMode: mode === "work" ? "orbit" : mode,
      confidence: 1,
      escalatedFrom,
      overridden: true,
      capabilities: capabilitiesFor(mode, { liveUiSignal, recurringSignal, browserSignal, multiConnectorSignal }),
      suggestedPaneTab: suggestedPaneTabFor(mode, text, {
        hasActivePatchSession: hasPatch,
        hasActiveSandbox: hasSandbox,
        browserSignal,
      }),
      autoOpenPane: mode !== "chat",
      wantsProjectWorkspace: mode === "code",
      explicitCodeRequest: mode === "code" ? true : explicitCodeRequest,
      liveUiSignal,
      recurringSignal,
      reasons: [`explicit_override:${mode}`],
      scores: {
        chat: mode === "chat" ? 10 : 0,
        code: mode === "code" ? 10 : 0,
        work: mode === "work" ? 10 : 0,
      },
    };
  }

  let chatScore = 1.0; // Default conversational baseline
  let codeScore = 0;
  let workScore = 0;
  const codeReasons: string[] = [];
  const workReasons: string[] = [];
  const chatReasons: string[] = [];

  // ── Code signals ──────────────────────────────────────────────────────────
  const hasCodePath = CODE_PATH_RE.test(text);
  const hasStackTrace = STACK_TRACE_RE.test(text);
  const hasCodeAction = CODE_ACTION_RE.test(text);
  const hasCodeDiff = CODE_DIFF_RE.test(text);
  const hasCodeTerminal = CODE_TERMINAL_RE.test(text);
  const pureChatDeescalate =
    PURE_CHAT_DEESCALATE_RE.test(text) &&
    !hasCodePath &&
    !hasStackTrace &&
    !hasCodeAction &&
    !explicitCodeRequest &&
    !codeBuildProject &&
    !codeFences &&
    !codeAttachment &&
    !browserSignal &&
    !orbitSignal &&
    bgVerdict.kind === "chat";

  if (explicitCodeRequest) {
    codeScore += 5.0;
    codeReasons.push("explicit_code_request");
  }
  if (codeBuildProject) {
    codeScore += 3.4;
    codeReasons.push("code_project_build");
  }
  if (hasStackTrace) {
    codeScore += 4.2;
    codeReasons.push("stack_trace");
  }
  if (hasCodePath) {
    codeScore += 3.2;
    codeReasons.push("code_path");
  }
  if (hasCodeAction) {
    codeScore += 2.8;
    codeReasons.push("code_action");
  }
  if (hasCodeDiff) {
    codeScore += 2.6;
    codeReasons.push("diff_or_pr");
  }
  if (hasCodeTerminal) {
    codeScore += 2.5;
    codeReasons.push("test_lint_build");
  }
  if (codeFences) {
    codeScore += 2.8;
    codeReasons.push("code_fences");
  }
  if (codeAttachment) {
    codeScore += 2.6;
    codeReasons.push("code_attachment");
  }

  // Workspace / PatchSession anchors
  if (hasWorkspace && !pureChatDeescalate) {
    codeScore += 2.8;
    codeReasons.push("workspace_target");
  }
  if (hasPatch && !pureChatDeescalate) {
    codeScore += 3.0;
    codeReasons.push("active_patch_session");
  }

  // Sticky continuity for short terse follow-ups in an active Code conversation
  if (previousMode === "code" && !pureChatDeescalate) {
    if (CODE_CONTINUATION_RE.test(text)) {
      codeScore += 2.6;
      codeReasons.push("code_continuity");
    } else if (text.length < 72 && (hasCodeAction || hasCodePath || hasCodeDiff || hasCodeTerminal || hasWorkspace || hasPatch)) {
      codeScore += 2.0;
      codeReasons.push("code_continuity");
    } else if (hasCodeAction || hasCodePath || hasCodeDiff || hasCodeTerminal) {
      codeScore += 1.0;
    }
  }

  // ── Work / Orbit signals ──────────────────────────────────────────────────
  if (bgVerdict.kind === "background") {
    workScore += 4.8;
    workReasons.push("multi_step_deliverables");
  } else if (bgVerdict.kind === "recurring") {
    workScore += 4.5;
    workReasons.push("recurring_workflow");
  }
  if (browserSignal) {
    workScore += 4.2;
    workReasons.push("browser_computer_use");
  }
  if (orbitSignal) {
    workScore += 4.2;
    workReasons.push("orbit_sandbox_request");
  }
  if (multiConnectorSignal) {
    workScore += 3.8;
    workReasons.push("multi_connector_orchestration");
  }
  if (hasSandbox && !pureChatDeescalate) {
    workScore += 3.2;
    workReasons.push("active_sandbox");
  }
  if (previousMode === "work" && !pureChatDeescalate && (WORK_CONTINUATION_RE.test(text) || hasSandbox)) {
    workScore += 2.2;
    workReasons.push("work_continuity");
  }

  // ── Chat & Intelligent Live UI signals ────────────────────────────────────
  if (
    liveUiSignal &&
    !explicitCodeRequest &&
    !codeBuildProject &&
    !hasCodePath &&
    !hasStackTrace &&
    !hasWorkspace &&
    !hasPatch &&
    !codeAttachment
  ) {
    chatScore += 3.6;
    chatReasons.push("intelligent_live_ui");
  }
  if (pureChatDeescalate) {
    chatScore += 3.5;
    chatReasons.push("conversational_shift");
  }
  if (text.length === 0 && !hasWorkspace && !hasPatch && !hasSandbox) {
    chatReasons.push("default_chat");
  }

  // ── Resolve winning mode ──────────────────────────────────────────────────
  const CODE_THRESHOLD = 2.4;
  const WORK_THRESHOLD = 2.8;

  let mode: UnifiedMode = "chat";
  if (workScore >= WORK_THRESHOLD && workScore >= codeScore && workScore > chatScore) {
    mode = "work";
  } else if (codeScore >= CODE_THRESHOLD && codeScore > chatScore) {
    mode = "code";
  } else {
    mode = "chat";
  }

  const escalatedFrom = previousMode && previousMode !== mode ? previousMode : null;
  const scores: Record<UnifiedMode, number> = {
    chat: Math.round(chatScore * 100) / 100,
    code: Math.round(codeScore * 100) / 100,
    work: Math.round(workScore * 100) / 100,
  };
  const sorted = [scores.chat, scores.code, scores.work].sort((a, b) => b - a);
  const reasons =
    mode === "code"
      ? [...codeReasons, ...(escalatedFrom ? [`escalated_from:${escalatedFrom}`] : [])]
      : mode === "work"
        ? [...workReasons, ...(escalatedFrom ? [`escalated_from:${escalatedFrom}`] : [])]
        : [...(chatReasons.length ? chatReasons : ["conversational_default"]), ...(escalatedFrom ? [`escalated_from:${escalatedFrom}`] : [])];

  const suggestedPaneTab = suggestedPaneTabFor(mode, text, {
    hasActivePatchSession: hasPatch,
    hasActiveSandbox: hasSandbox,
    browserSignal,
  });

  const wantsProjectWorkspace =
    mode === "code" &&
    (explicitCodeRequest || codeBuildProject || hasWorkspace || hasPatch || hasCodePath || previousMode === "code");

  return {
    mode,
    harnessMode: mode === "work" ? "orbit" : mode,
    confidence: computeConfidence(sorted[0], sorted[1]),
    escalatedFrom,
    overridden: false,
    capabilities: capabilitiesFor(mode, { liveUiSignal, recurringSignal, browserSignal, multiConnectorSignal }),
    suggestedPaneTab,
    autoOpenPane: mode === "code" || (mode === "work" && (hasSandbox || browserSignal || orbitSignal)),
    wantsProjectWorkspace,
    explicitCodeRequest,
    liveUiSignal,
    recurringSignal,
    reasons,
    scores,
  };
}

/**
 * Reconstructs prior turn modes from conversation history so mid-conversation
 * escalation (`chat -> code`, `chat -> work`) stays consistent across turns
 * and reloads without persisting separate mode state.
 */
export function extractRecentModesFromHistory(
  messages: readonly { role: string; content: string; activity?: unknown }[],
  opts?: { conversationKind?: "chat" | "code"; maxTurns?: number },
): UnifiedMode[] {
  const maxTurns = opts?.maxTurns ?? 6;
  const modes: UnifiedMode[] = [];

  for (const msg of messages) {
    if (msg.role === "ASSISTANT" && Array.isArray(msg.activity)) {
      for (const item of msg.activity) {
        if (!item || typeof item !== "object") continue;
        const harness = (item as { harness?: { mode?: unknown } }).harness;
        if (harness && (harness.mode === "chat" || harness.mode === "code" || harness.mode === "work")) {
          modes.push(harness.mode);
        }
      }
      continue;
    }
    if (msg.role === "USER" && msg.content.trim()) {
      const prior = modes.slice(-3);
      const verdict = classifyUnifiedIntent({
        text: msg.content,
        recentModes: prior,
        conversationKind: opts?.conversationKind,
      });
      modes.push(verdict.mode);
    }
  }

  return modes.slice(-maxTurns);
}

/**
 * Compact UI pill descriptor for the unified conversation header.
 * Returns `null` in default `chat` mode so everyday chat stays calm and uncluttered.
 */
export function formatUnifiedModePill(decision: UnifiedIntentDecision): UnifiedModePillView | null {
  if (decision.mode === "chat") return null;
  if (decision.mode === "code") {
    return {
      mode: "code",
      label: "Code",
      detail: decision.wantsProjectWorkspace
        ? decision.escalatedFrom === "chat"
          ? "Escalated to Code · multi-file project workspace ready"
          : "Code project workspace, diff & live preview active"
        : decision.escalatedFrom === "chat"
          ? "Code tools, patch diff & verifier engaged"
          : "Code workspace & reversible patches active",
      escalated: decision.escalatedFrom !== null,
      suggestedPaneTab: decision.suggestedPaneTab,
    };
  }
  return {
    mode: "work",
    label: "Work · Orbit",
    detail: decision.recurringSignal
      ? "Recurring workflow & approval gates engaged"
      : decision.escalatedFrom === "chat"
        ? "Orbit isolated sandbox & HITL gates engaged"
        : "Autonomous Orbit execution active",
    escalated: decision.escalatedFrom !== null,
    suggestedPaneTab: decision.suggestedPaneTab,
  };
}
