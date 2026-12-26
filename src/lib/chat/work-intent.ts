/**
 * Work as an internal runtime: noticing, in an ordinary chat message, that
 * the person is asking for a long job with several deliverables, so the turn
 * can offer or start background work in the same conversation instead of the
 * person having to choose "Chat or Work" first (BRIEF §28).
 *
 * Deterministic and cheap: it reads the message for deliverables (a report, a
 * spreadsheet, a deck…), scale ("40 competitors", "every page"), multi-step
 * verbs joined by "and then", and ongoing work ("until the build passes"). It
 * never starts anything itself. Its only effect is a short line in that turn's
 * prompt telling the model what it noticed; `start_task` and its gates (plan,
 * usage window, run cap, approval card) remain the only way work starts, and
 * the model still answers in chat when the request is really a question.
 *
 * A RECURRING REQUEST IS NOT BACKGROUND WORK. "Every morning, summarise my
 * inbox" used to count as "continues over time" and pushed the model towards
 * `start_task`, which runs once: the person was told something recurring was
 * set up and nothing ran again. It is its own verdict now, and its hint points
 * at `propose_routine` (src/lib/chat/routine-tool.ts) when the turn has it.
 *
 * Pure and client-safe.
 */

export type BackgroundWorkVerdict =
  | { kind: "chat" }
  /** The message asks for something on a schedule: a routine, never a task. */
  | { kind: "recurring" }
  | {
      kind: "background";
      /** A specialist team fits: the job spans research, building and design. */
      team: boolean;
      deliverables: string[];
      reasons: string[];
    };

/** Strip French/Latin diacritics so accented and unaccented prompts match identically. */
function foldAccents(input: string): string {
  return input.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

const DELIVERABLES: readonly [string, RegExp][] = [
  [
    "report",
    /\b(report|brief(ing)?|write-?up|memo|white ?paper|analysis document|rapport|note de synthese|synthese|etude de marche|livre blanc|compte[- ]rendu|dossier d'analyse|veille)\b/i,
  ],
  [
    "spreadsheet",
    /\b(spreadsheet|xlsx|excel|google sheet|csv|table of|tableur|feuille de calcul|tableau comparatif|tableau de donnees|fichier excel|classeur)\b/i,
  ],
  [
    "deck",
    /\b(deck|slides?|presentation|pptx|keynote|diapositives?|diaporama|pitch deck|support de presentation)\b/i,
  ],
  [
    "document",
    /\b(docx|word document|proposal|plan document|pdf|document word|proposition commerciale|cahier des charges|plan d'action)\b/i,
  ],
  ["site", /\b(website|landing page|microsite|site web|site vitrine|page d'atterrissage)\b/i],
];

const SCALE =
  /\b(\d{2,})\s+(competitors?|companies|vendors|sources|pages|files|records|products|papers|accounts|leads|emails|tickets|concurrents?|entreprises?|fournisseurs?|fichiers?|produits?|articles?|comptes?|prospects?|mails?|courriels?)\b|\b(all|every|each|tous|toutes|chaque)\s+(of\s+)?(the\s+|les\s+|mes\s+|nos\s+)?(competitors?|pages|files|records|vendors|products|emails|tickets|sources|concurrents?|fichiers?|produits?|mails?|courriels?)\b/i;
const MULTI_STEP =
  /\b(research|compare|analy[sz]e|collect|gather|audit|review|benchmark|recherche[rz]?|compare[rz]?|analyse[rz]?|collecte[rz]?|rassemble[rz]?|audite[rz]?|etudie[rz]?)\b[^.?!]{0,140}\b(then|puis|ensuite|et\s+(?:ensuite\s+)?(?:fais|cree[rz]?|construis|construire|genere[rz]?|redige[rz]?|produis|produire|prepare[rz]?|compile[rz]?)|and (?:then )?(?:build|create|make|write|draft|produce|put together|turn))\b/i;
const ONGOING =
  /\b(keep an eye on|until (it|the build) (passes|is done)|monitor|garde(?:r)? un oeil sur|jusqu'a ce que|surveille(?:r)? (?:en continu|jusqu'a))\b/i;
/**
 * A schedule: "every morning", "each Monday", "every 2 hours", "on weekdays",
 * "daily at 8", or French equivalents ("tous les matins", "chaque lundi",
 * "toutes les 2 heures", "tous les jours ouvrés").
 */
const RECURRING =
  /\b(?:every|each)\s+(?:single\s+)?(?:morning|evening|night|afternoon|day|weekday|workday|week|month|year|hour|\d+\s+hours?|mon(?:day)?|tue(?:s|sday)?|wed(?:nesday)?|thu(?:rs|rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)s?\b|\bon weekdays\b|\b(?:daily|weekly|monthly|hourly|nightly)\s+(?:at|on|basis)\b|\b(?:tous\s+les|toutes\s+les|chaque)\s+(?:matins?|soirs?|nuits?|apres-midis?|jours?(?:\s+ouvres?)?|semaines?|mois|heures?|\d+\s+heures?|lundis?|mardis?|mercredis?|jeudis?|vendredis?|samedis?|dimanches?)\b|\b(?:quotidiennement|hebdomadairement|mensuellement|tous les jours a \d+)\b/i;
const QUESTION_ONLY =
  /^\s*(what|why|how|who|when|where|is|are|can|could|should|does|do|quoi|pourquoi|comment|qui|quand|ou|est-ce que|peux-tu expliquer|quel(?:le)?s?\s+(?:est|sont))\b[^.]*\?\s*$/i;

const TEAM_RESEARCH = /\b(research|market|competitor|sources|benchmark|evidence|recherche|marche|concurrent|veille|etude)\b/i;
const TEAM_BUILD = /\b(build|code|implement|spreadsheet|model|data|prototype|calculat|construi|developpe|tableur|modele|donnees|calcul)/i;
const TEAM_DESIGN = /\b(design|ux|onboarding|deck|slides|experience|visual|maquette|diapo|presentation|visuel|interface)\b/i;

/** Whether this message reads as a long, multi-deliverable job, or as a schedule. */
export function detectBackgroundWork(message: string | null | undefined): BackgroundWorkVerdict {
  const raw = (message ?? "").trim();
  const text = foldAccents(raw);
  if (text.length < 24 || QUESTION_ONLY.test(text)) return { kind: "chat" };
  if (RECURRING.test(text)) return { kind: "recurring" };
  const deliverables = DELIVERABLES.filter(([, pattern]) => pattern.test(text)).map(([name]) => name);
  const reasons: string[] = [];
  if (deliverables.length >= 2) reasons.push(`asks for ${deliverables.length} deliverables (${deliverables.join(", ")})`);
  if (SCALE.test(text)) reasons.push("covers many items");
  if (MULTI_STEP.test(text)) reasons.push("chains research into building something");
  if (ONGOING.test(text)) reasons.push("keeps going until something happens");
  // One signal is not enough: "write a report" is a chat answer. Two are a job.
  const strong = deliverables.length >= 2 || (deliverables.length === 1 && (SCALE.test(text) || MULTI_STEP.test(text)));
  if (!strong && reasons.length < 2) return { kind: "chat" };
  const spans = [TEAM_RESEARCH, TEAM_BUILD, TEAM_DESIGN].filter((pattern) => pattern.test(text)).length;
  return { kind: "background", team: spans >= 2 && (deliverables.length >= 2 || SCALE.test(text)), deliverables, reasons };
}

/** The line the turn's prompt gets when the message reads as a job; null for chat. */
export function backgroundWorkHint(verdict: BackgroundWorkVerdict): string | null {
  if (verdict.kind !== "background") return null;
  const lines = [
    `# This message looks like background work`,
    `It ${verdict.reasons.join(", ")}. Unless it is really a question or something you can finish well in this reply, start it with start_task now rather than doing a thin version in chat, then say in one sentence what you started. If one detail it cannot do without is missing, ask for that first.`,
  ];
  if (verdict.team) {
    lines.push("It spans research, building and design: pass team with the specialists it needs (researcher, engineer, designer) so a small team works on it in parallel, with a critic and a final synthesis.");
  }
  return lines.join("\n");
}

/**
 * The line a turn that can propose a routine gets when the message asks for
 * something on a schedule; null otherwise. Without `propose_routine` the turn
 * gets nothing here: the system prompt's Routines line already says a task is
 * the wrong answer and where routines are made.
 */
export function recurringWorkHint(verdict: BackgroundWorkVerdict, routineToolOn: boolean): string | null {
  if (verdict.kind !== "recurring" || !routineToolOn) return null;
  // Worded as a reading, not an order: the pattern also matches a request for
  // a cron line, a script or a plan that merely mentions a schedule, and those
  // are answered in chat.
  return [
    "# This message may ask for something on a schedule",
    "If the user wants you to do this repeatedly on your own, propose it with propose_routine for them to confirm, rather than starting a task, which runs once. If they want help with something that only mentions a schedule (a script, a cron line, a plan), answer normally. If when it should run, or what it should cover, is unclear, ask one short question first.",
  ].join("\n");
}
