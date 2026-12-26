/**
 * Alevr Line: bespoke, hand-drawn icon set with per-part hover micro-motion.
 *
 * Pure data, zero React, zero runtime dependencies — safe for Server Components,
 * static SSR, tests, and native asset pipelines.
 *
 * THE GRID & OPTICAL CRAFT (Claude-caliber warm-geometric minimalism):
 *   - 24×24 viewBox, live area 3..21 (18u optical canvas), optical centre (12, 12).
 *   - Visual-mass equalization: circles sit at r = 8.25–8.5 (16.5–17u diameter)
 *     to match 15–16u squares and 13×18 pages in perceived weight.
 *   - Warm continuous corners: 2.25u–2.5u on primary containers, 1.25u–2u on
 *     compact sub-shapes, round caps and round joins everywhere.
 *   - Shared geometric builders (`pencil`, `slider`, `ringedPlanet`, `gear`,
 *     `BUBBLE`, `PAGE`, `FOLDER_*`) ensure one unmistakable hand across the
 *     entire product.
 *   - True negative-space knockouts on every slashed/layered glyph (zero `<mask>`
 *     DOM IDs, zero ID collisions across hidden or repeated instances).
 *   - True filled `"on"` drawings (`on?: string`) for stateful controls
 *     (pin, star, bookmark, thumbs, play, pause, stop, chat, square, circle,
 *     heart, shield, bell, check-circle).
 *
 * PER-PART MICRO-MOTION (`m` -> `data-m`, played by `signature.css §6`):
 *   - Each drawing separates its moving part(s) (`.gm`, `.gm2`, `.gw`, `.gink`,
 *     `.gtrack`, `.gdraw`, `.gline`) around true mechanical pivots (`MO`/`M2O`).
 *   - Held poses ease out smoothly and reverse seamlessly on pointer leave;
 *     one-shots (`beat`, `hop`, `swing`, `wave`, `dots`, `ripple`, `draw`,
 *     `lines`, `pop`, `blink`, `wiggle`) return cleanly to rest.
 */

export type GlyphMotion =
  | "r" | "l" | "u" | "d" | "ne"
  | "rot" | "turn" | "spin" | "ccw" | "cw"
  | "lid" | "lift" | "shift" | "tilt" | "swing" | "wiggle"
  | "pop" | "draw" | "blink" | "wave" | "squeeze" | "grow" | "shrink"
  | "write" | "beat" | "open" | "lean" | "slide" | "orbit" | "hop" | "spread"
  | "divide-l" | "divide-r" | "press" | "peel" | "ripple" | "dots" | "lines";

export type Glyph = {
  /** Inner SVG markup on the 24-unit grid. */
  b: string;
  /** The per-part hover gesture (`data-m`). */
  m?: GlyphMotion;
  /** The solid filled "on" drawing (pinned, starred, active, liked). */
  on?: string;
};

// --- primitives ------------------------------------------------------------

const P = (...d: string[]) => d.map((x) => `<path d="${x}"/>`).join("");
const R = (x: number, y: number, w: number, h: number, r = 2.5) =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}"/>`;
const C = (cx: number, cy: number, r: number) => `<circle cx="${cx}" cy="${cy}" r="${r}"/>`;
/** Optical point: filled, zero stroke. */
const D = (cx: number, cy: number, r = 1.1) => `<circle class="gd" cx="${cx}" cy="${cy}" r="${r}"/>`;
/** Filled shape for an "on" drawing. */
const F = (d: string) => `<path class="gf" d="${d}"/>`;
/** Primary moving part. */
const M = (...parts: string[]) => `<g class="gm">${parts.join("")}</g>`;
/** Secondary moving part (paired gestures: spread, peel, shift, squeeze, swing). */
const M2 = (...parts: string[]) => `<g class="gm2">${parts.join("")}</g>`;
/** Stroke that draws itself along its normalized path length. */
const DRAW = (d: string) => `<path class="gdraw" pathLength="1" d="${d}"/>`;
/** Ink trail left behind a writing pen: transparent at rest, drawn on `write`. */
const INK = (d: string) => `<path class="gink" pathLength="1" d="${d}"/>`;
/** Moving part pivoted around its own mechanical hinge rather than (12, 12). */
const MO = (x: number, y: number, ...parts: string[]) =>
  `<g class="gm" style="transform-origin:${x}px ${y}px">${parts.join("")}</g>`;
const M2O = (x: number, y: number, ...parts: string[]) =>
  `<g class="gm2" style="transform-origin:${x}px ${y}px">${parts.join("")}</g>`;
const flipY = (inner: string) => `<g transform="matrix(1 0 0 -1 0 24)">${inner}</g>`;

/** Round coordinates to 2 decimal places so SVG markup stays crisp and deterministic. */
const n2 = (v: number) => String(Math.round(v * 100) / 100);

/**
 * Shared 45° diagonal pencil pointing down-left: tip at (x, y), tapered nib `cone`,
 * shaft half-width `half`, rounded cap at `length`, optional ferrule band at `band`.
 * Keeps New chat, Edit, Edit3, and SquarePen in one identical hand.
 */
function pencil(x: number, y: number, length: number, half: number, cone: number, band?: number): string {
  const s = Math.SQRT1_2;
  const at = (a: number, b: number) => `${n2(x + (a + b) * s)} ${n2(y + (b - a) * s)}`;
  const body = `M${x} ${y}L${at(cone, half)}L${at(length, half)}A${half} ${half} 0 0 0 ${at(length, -half)}L${at(cone, -half)}Z`;
  return band ? `${body}M${at(band, half)}L${at(band, -half)}` : body;
}

/**
 * Precision slider track split cleanly around its knob via dashoffset (`--o0` -> `--o1`)
 * so the gap travels in exact lockstep with the sliding knob (`--kx`).
 */
function slider(y: number, x0: number, x1: number, knob: number, moved: number, r: number, part: "gm" | "gm2"): string {
  const len = x1 - x0;
  const gap = 2 * (r + 0.55);
  const dash = len + gap;
  const offset = (k: number) => n2(dash - (k - x0) + gap / 2);
  return (
    `<path class="gtrack" pathLength="${n2(len)}" style="stroke-dasharray:${n2(dash)} ${n2(gap)};--o0:${offset(knob)};--o1:${offset(moved)}" d="M${x0} ${y}H${x1}"/>` +
    `<g class="${part}" style="--kx:${n2(moved - knob)}px">${C(knob, y, r)}</g>`
  );
}

/**
 * Orbit: stationary central planet with a tilted elliptical orbital ring and satellite
 * wrapped in `.gm` so the orbital ring rotates smoothly around the planet on hover.
 */
function orbitGlyph(planet: number, rx: number, ry: number, tilt: number): string {
  const air = 1.65;
  const back = Math.sqrt(((planet + air) ** 2 - ry ** 2) / (rx ** 2 - ry ** 2));
  const ringPt = (t: number) => `${n2(12 + rx * Math.cos(t))} ${n2(12 + ry * Math.sin(t))}`;
  const t1 = -Math.acos(back);
  const t2 = -(Math.PI - Math.acos(back));
  const ringArc = `M${ringPt(t1)}A${rx} ${ry} 0 1 1 ${ringPt(t2)}`;
  const satAngle = 0.62;
  const sx = Number(n2(12 + rx * Math.cos(satAngle)));
  const sy = Number(n2(12 + ry * Math.sin(satAngle)));
  return C(12, 12, planet) + M(`<g transform="rotate(${tilt} 12 12)">${P(ringArc)}${D(sx, sy, 1.25)}</g>`);
}

const dashed = (inner: string) => `<g class="gdash">${inner}</g>`;
const wave = (...bars: string[]) => bars.map((d, i) => `<g class="gw" style="--i:${i}"><path d="${d}"/></g>`).join("");

/** Precision gear silhouette: n teeth, tip radius Rt, root radius r, tip half-angle and flank width (deg). */
function gear(n: number, Rt: number, r: number, tip: number, flank: number): string {
  const pt = (rad: number, deg: number) => {
    const a = ((deg - 90) * Math.PI) / 180;
    return `${(12 + rad * Math.cos(a)).toFixed(2)} ${(12 + rad * Math.sin(a)).toFixed(2)}`;
  };
  const step = 360 / n;
  let d = "";
  for (let k = 0; k < n; k++) {
    const t = k * step;
    const a0 = t - tip - flank;
    d += k === 0 ? `M${pt(r, a0)}` : ` A${r} ${r} 0 0 1 ${pt(r, a0)}`;
    d += ` L${pt(Rt, t - tip)} A${Rt} ${Rt} 0 0 1 ${pt(Rt, t + tip)} L${pt(r, t + tip + flank)}`;
  }
  d += ` A${r} ${r} 0 0 1 ${pt(r, -tip - flank)}Z`;
  return d;
}

// --- shared silhouettes ----------------------------------------------------

const BUBBLE = "M7.8 18.87A8.35 8.35 0 1 0 4.15 14.5Q4.18 17.55 3.55 20.15Q5.85 20 7.8 18.87Z";
const SQUARE_BUBBLE = "M6.5 4.25h11a2.25 2.25 0 0 1 2.25 2.25v8a2.25 2.25 0 0 1-2.25 2.25H9.3L4.75 20v-3.3A2.25 2.25 0 0 1 4.25 14.5v-8A2.25 2.25 0 0 1 6.5 4.25Z";
const PAGE = "M13.75 3.25H7.5a2.25 2.25 0 0 0-2.25 2.25v13a2.25 2.25 0 0 0 2.25 2.25h9a2.25 2.25 0 0 0 2.25-2.25V8.25Z";
const PAGE_FOLD = "M13.75 3.25V7.25a1 1 0 0 0 1 1h4";
const FOLDER = "M3.5 7.25A2.25 2.25 0 0 1 5.75 5h3.3a2 2 0 0 1 1.48.65l1.02 1.15a2 2 0 0 0 1.48.65h5.22A2.25 2.25 0 0 1 20.5 9.7v7.55a2.25 2.25 0 0 1-2.25 2.25H5.75A2.25 2.25 0 0 1 3.5 17.25Z";
/** Folder back (with index tab) and separate front cover with generous air so the cover lifts cleanly on `open`. */
const FOLDER_BACK = "M5.75 19.5A2.25 2.25 0 0 1 3.5 17.25V6.75A2.25 2.25 0 0 1 5.75 4.5h3.35a2 2 0 0 1 1.48.65l1.02 1.15a2 2 0 0 0 1.48.65h5.17a2.25 2.25 0 0 1 2.25 2.25v1.3";
const FOLDER_FRONT = "M3.5 10.5h17v6.75a2.25 2.25 0 0 1-2.25 2.25H5.75A2.25 2.25 0 0 1 3.5 17.25Z";
const MONITOR = R(3, 4.25, 18, 12.25, 2.5) + P("M12 16.5V20", "M8 20h8");
const CLOUD = "M7.5 19h9.25a4.25 4.25 0 0 0 .55-8.46A5.75 5.75 0 0 0 6.2 9.6 4.75 4.75 0 0 0 7.5 19Z";
const SHIELD = "M12 3.5l7 2.55v5.2c0 4.5-2.9 7.75-7 9.25-4.1-1.5-7-4.75-7-9.25v-5.2Z";
const RING = C(12, 12, 8.5);
const LOOP_CCW = "M4.5 12a7.5 7.5 0 1 0 2.2-5.3L4.5 9";
const PLAY = "M8 5.4v13.2a1 1 0 0 0 1.5.86l10.4-6.6a1 1 0 0 0 0-1.7L9.5 4.54A1 1 0 0 0 8 5.4Z";
const STAR = "M12 3.8l2.45 5 5.5.8-3.98 3.88.94 5.48L12 16.36l-4.91 2.6.94-5.48L4.05 9.6l5.5-.8Z";
const HEART = "M12 19.75s-7.5-4.7-7.5-10a4.35 4.35 0 0 1 7.5-3 4.35 4.35 0 0 1 7.5 3c0 5.3-7.5 10-7.5 10Z";
const PIN = "M9.5 3.5h5M10.25 3.5v5.25L7.25 12.5v2h9.5v-2l-3-3.75V3.5";
const THUMB = "M7 10.5l3.6-6.6a2.1 2.1 0 0 1 3.75 1.6l-.85 3.75h4.75a2.2 2.2 0 0 1 2.13 2.75l-1.55 6.1A2.4 2.4 0 0 1 16.5 20H7Z";
const THUMB_CUFF = R(3, 10, 4, 10, 1.5);
const BOT = R(4.5, 8, 15, 11.5, 3.5) + P("M12 8V5") + D(12, 4.25, 1.2) + P("M3 12.5v2.75", "M21 12.5v2.75");
const PANEL_BOX = R(3, 4, 18, 16, 2.5);
const BELL_BODY = "M5 17h14c-1.2-1.25-1.75-2.75-1.75-4.75V9.25a5.25 5.25 0 0 0-10.5 0v3C6.75 14.25 6.2 15.75 5 17Z";
const BOOKMARK_BODY = "M7 3.5h10a1.75 1.75 0 0 1 1.75 1.75v15.25L12 16.5l-6.75 4V5.25A1.75 1.75 0 0 1 7 3.5Z";
const HEARTBEAT = "M3.25 12h3.5l2.6-6.5 5.1 13 2.8-6.5h3.5";
const SLASH = "M3.5 3.5l17 17";

// --- the drawings, by concept ----------------------------------------------

export const GLYPHS: Record<string, Glyph> = {
  // places & navigation
  chat: {
    b: MO(3.55, 20.15, P(BUBBLE)),
    on: MO(3.55, 20.15, F(BUBBLE)),
    m: "tilt",
  },
  chats: {
    b: P("M8.5 8V6.25a2.5 2.5 0 0 1 2.5-2.5h7a2.5 2.5 0 0 1 2.5 2.5v5.25a2.5 2.5 0 0 1-2.5 2.5h-.75") +
      MO(4.75, 20, P("M3.5 10.75a2.5 2.5 0 0 1 2.5-2.5h7.25a2.5 2.5 0 0 1 2.5 2.5v4.5a2.5 2.5 0 0 1-2.5 2.5H9.25L5 20.25v-2.5a2.5 2.5 0 0 1-1.5-2.5Z")),
    m: "tilt",
  },
  "chat-question": {
    b: MO(3.55, 20.15, P(BUBBLE, "M9.75 9.75a2.25 2.25 0 1 1 3.1 2.08c-.5.22-.85.64-.85 1.17v.25") + D(12, 15.6, 0.95)),
    m: "tilt",
  },
  "new-chat": {
    b: P("M12.25 4.25H6.5A2.5 2.5 0 0 0 4 6.75v10.75A2.5 2.5 0 0 0 6.5 20h10.75a2.5 2.5 0 0 0 2.5-2.5v-5.75") +
      INK("M8.6 16.75h2.9") +
      M(P(pencil(9.5, 14.5, 12.2, 1.55, 2.7))),
    m: "write",
  },
  code: {
    b: M(P("M7.75 7.5L3.5 12l4.25 4.5")) + M2(P("M16.25 7.5L20.5 12l-4.25 4.5")),
    m: "spread",
  },
  design: {
    // Cut-paper stacked rounded square over optically balanced circle (clean negative-space separation).
    b: M2(P("M9.35 8.65A5.35 5.35 0 1 1 15.35 14.65")) + M(R(4, 9.75, 10.25, 10.25, 2.25)),
    m: "peel",
  },
  library: {
    // Three airy Claude-grade books (two upright sharing one crisp spine + one leaning right at 13°) with wide open interiors.
    b: R(3.25, 4.25, 4.35, 15.75, 1) +
      P("M7.6 6h3.25a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H7.6") +
      MO(14.0, 19.6, `<g transform="rotate(13 14.0 19.6)">${R(14.0, 6.2, 3.85, 13.4, 1)}</g>`),
    m: "lean",
  },
  projects: {
    // Architectural stacked-cards folder (Claude-grade): crisp rounded back card peeking cleanly above an airy open front card.
    b: P("M6.25 8V6.25A2.25 2.25 0 0 1 8.5 4h7a2.25 2.25 0 0 1 2.25 2.25V8") +
      MO(12, 20, R(3.5, 8, 17, 12, 2.5)),
    m: "open",
  },
  "activity-feed": {
    b: M(P(HEARTBEAT)),
    m: "beat",
  },
  crew: {
    b: C(9, 8, 3.25) + P("M3 19.75a6 6 0 0 1 12 0") + M(C(16.75, 8.75, 2.5), P("M15.4 14.3a4.85 4.85 0 0 1 5.6 5.45")),
    m: "hop",
  },
  orbit: {
    b: orbitGlyph(4.0, 9.25, 3.45, -24),
    m: "orbit",
  },
  agent: {
    b: BOT + `<g class="gm">${D(9.25, 13.75, 1.2)}${D(14.75, 13.75, 1.2)}</g>`,
    m: "blink",
  },

  // call & voice
  mic: {
    b: M(R(9, 3.25, 6, 10.75, 3)) + P("M5.25 10.75a6.75 6.75 0 0 0 13.5 0", "M12 17.5V20.75"),
    m: "lift",
  },
  "mic-off": {
    // True negative-space knockout around the 45° slash (zero <mask> IDs).
    b: P(
      "M9 6.25a3 3 0 0 1 6 0v5.1",
      "M14.8 14.0a3 3 0 0 1-5.8-.9V9.1",
      "M5.25 10.75a6.75 6.75 0 0 0 11.4 4.9",
      "M18.75 10.75c0 1.2-.32 2.33-.88 3.3",
      "M12 17.5V20.75",
      SLASH,
    ),
  },
  customize: {
    b: slider(7.5, 3.5, 20.5, 14.75, 9.25, 2.35, "gm") + slider(16.5, 3.5, 20.5, 9.25, 14.75, 2.35, "gm2"),
    m: "slide",
  },
  stop: {
    b: M(R(5.75, 5.75, 12.5, 12.5, 2.5)),
    on: M(`<rect class="gf" x="5.75" y="5.75" width="12.5" height="12.5" rx="2.5"/>`),
    m: "press",
  },
  "end-call": {
    b: M(P("M3.4 13.6c4.7-4.3 12.5-4.3 17.2 0l-.5 2.3a1.2 1.2 0 0 1-1.5.9l-2.7-.8a1.2 1.2 0 0 1-.85-1.1v-1.6a9.5 9.5 0 0 0-6.1 0v1.6a1.2 1.2 0 0 1-.85 1.1l-2.7.8a1.2 1.2 0 0 1-1.5-.9Z")),
    m: "d",
  },

  // direction & navigation
  "chevron-down": { b: M(P("M7 9.75l5 5 5-5")), m: "d" },
  "chevron-up": { b: M(P("M7 14.25l5-5 5 5")), m: "u" },
  "chevron-left": { b: M(P("M14.25 7l-5 5 5 5")), m: "l" },
  "chevron-right": { b: M(P("M9.75 7l5 5-5 5")), m: "r" },
  "chevrons-up-down": { b: M(P("M8 9.25l4-4 4 4")) + M2(P("M8 14.75l4 4 4-4")), m: "squeeze" },
  "arrow-left": { b: M(P("M19 12H5", "M11 6l-6 6 6 6")), m: "l" },
  "arrow-right": { b: M(P("M5 12h14", "M13 6l6 6-6 6")), m: "r" },
  "arrow-up": { b: M(P("M12 19.25V4.75", "M6.25 10.5L12 4.75l5.75 5.75")), m: "u" },
  "arrow-down": { b: M(P("M12 4.75v14.5", "M6.25 13.5L12 19.25l5.75-5.75")), m: "d" },
  "arrow-up-right": { b: M(P("M7 17L17 7", "M8.5 7H17v8.5")), m: "ne" },
  "arrow-up-line": { b: P("M5 4.25h14") + M(P("M12 19.75V9", "M7 13.5l5-5 5 5")), m: "u" },
  "arrow-down-line": { b: P("M5 19.75h14") + M(P("M12 4.25V15", "M7 10.5l5 5 5-5")), m: "d" },
  "corner-down-right": { b: P("M5 5v6a2.75 2.75 0 0 0 2.75 2.75H19") + M(P("M15 9.75l4 4-4 4")), m: "r" },
  enter: { b: P("M19 5v6a2.75 2.75 0 0 1-2.75 2.75H5") + M(P("M9 9.75l-4 4 4 4")), m: "l" },
  at: { b: C(12, 12, 3.5) + P("M15.5 12v1.25a2.5 2.5 0 0 0 5 0V12a8.5 8.5 0 1 0-3.4 6.8"), m: "turn" },
  external: { b: P("M10.5 4.5H7a2.5 2.5 0 0 0-2.5 2.5v10A2.5 2.5 0 0 0 7 19.5h10a2.5 2.5 0 0 0 2.5-2.5v-3.5") + M(P("M14.5 4.5h5v5", "M19.5 4.5l-8 8")), m: "ne" },
  "sign-out": { b: P("M10 4.5H7a2.5 2.5 0 0 0-2.5 2.5v10A2.5 2.5 0 0 0 7 19.5h3") + M(P("M15.5 8l4 4-4 4", "M19.5 12h-10")), m: "r" },
  undo: { b: M(P("M9 14L4 9l5-5", "M4 9h10.5a5.5 5.5 0 0 1 0 11H11")), m: "l" },
  redo: { b: M(P("M15 14l5-5-5-5", "M20 9H9.5a5.5 5.5 0 0 0 0 11H13")), m: "r" },
  refresh: { b: M(P("M4.5 12a7.5 7.5 0 0 1 12.8-5.3L19.5 9", "M19.5 4.5V9H15", "M19.5 12a7.5 7.5 0 0 1-12.8 5.3L4.5 15", "M4.5 19.5V15H9")), m: "spin" },
  retry: { b: M(P(LOOP_CCW, "M4.5 4.5V9H9")), m: "ccw" },
  repeat: { b: P("M4 11V9.5a2.75 2.75 0 0 1 2.75-2.75H19.5", "M20 13v1.5a2.75 2.75 0 0 1-2.75 2.75H4.5") + M(P("M16.5 3.75l3 3-3 3")) + M2(P("M7.5 20.25l-3-3 3-3")), m: "shift" },
  history: { b: P(LOOP_CCW, "M4.5 4.5V9H9") + M(P("M12 8v4l2.75 1.75")), m: "turn" },
  expand: { b: M(P("M14 4.5h5.5V10", "M19.5 4.5l-5.5 5.5")) + M2(P("M10 19.5H4.5V14", "M4.5 19.5l5.5-5.5")), m: "grow" },
  collapse: { b: M(P("M19.5 4.5L14 10", "M14 5.5V10h4.5")) + M2(P("M4.5 19.5L10 14", "M10 18.5V14H5.5")), m: "shrink" },
  unfold: { b: P("M4.5 12h15") + M(P("M12 9V3.5", "M9 6.5l3-3 3 3")) + M2(P("M12 15v5.5", "M9 17.5l3 3 3-3")), m: "grow" },
  fold: { b: P("M4.5 12h15") + M(P("M12 3.5V9", "M9 6l3 3 3-3")) + M2(P("M12 20.5V15", "M9 18l3-3 3 3")), m: "shrink" },
  menu: { b: P("M4 6.5h16", "M4 12h16", "M4 17.5h16") },
  more: {
    b: `<g class="gw" style="--i:0">${D(5.5, 12, 1.45)}</g><g class="gw" style="--i:1">${D(12, 12, 1.45)}</g><g class="gw" style="--i:2">${D(18.5, 12, 1.45)}</g>`,
    m: "dots",
  },
  "more-vertical": {
    b: `<g class="gw" style="--i:0">${D(12, 5.5, 1.45)}</g><g class="gw" style="--i:1">${D(12, 12, 1.45)}</g><g class="gw" style="--i:2">${D(12, 18.5, 1.45)}</g>`,
    m: "dots",
  },
  grip: { b: D(9, 6, 1.25) + D(15, 6, 1.25) + D(9, 12, 1.25) + D(15, 12, 1.25) + D(9, 18, 1.25) + D(15, 18, 1.25) },
  sidebar: { b: PANEL_BOX + M(P("M9 4v16")), m: "divide-l" },
  "panel-right": { b: PANEL_BOX + M(P("M15 4v16")), m: "divide-r" },

  // actions
  plus: { b: M(P("M12 4.75v14.5", "M4.75 12h14.5")), m: "turn" },
  minus: { b: P("M5 12h14") },
  close: { b: M(P("M6.5 6.5l11 11", "M17.5 6.5l-11 11")), m: "rot" },
  check: { b: DRAW("M4.75 12.75L9.5 17.5 19.25 7"), m: "draw" },
  copy: { b: M2(P("M15.5 8.5V5.75a2.25 2.25 0 0 0-2.25-2.25h-7.5A2.25 2.25 0 0 0 3.5 5.75v7.5a2.25 2.25 0 0 0 2.25 2.25H8.5")) + M(R(8.5, 8.5, 12, 12, 2.25)), m: "peel" },
  trash: {
    b: MO(5, 6.5, P("M4 6.5h16", "M9.5 6.5V5a1.5 1.5 0 0 1 1.5-1.5h2A1.5 1.5 0 0 1 14.5 5v1.5")) +
      P("M6 6.5l.85 11.7A2.4 2.4 0 0 0 9.25 20.5h5.5a2.4 2.4 0 0 0 2.4-2.3L18 6.5", "M10 10.5v6", "M14 10.5v6"),
    m: "lid",
  },
  archive: { b: MO(4, 6.5, R(3.5, 4, 17, 4.5, 1.75)) + P("M5 8.5v8.75A2.75 2.75 0 0 0 7.75 20h8.5A2.75 2.75 0 0 0 19 17.25V8.5", "M10 12.5h4"), m: "lid" },
  unarchive: { b: R(3.5, 4, 17, 4.5, 1.75) + P("M5 8.5v8.75A2.75 2.75 0 0 0 7.75 20h8.5A2.75 2.75 0 0 0 19 17.25V8.5") + M(P("M12 17.25v-5", "M9.75 14.25L12 12l2.25 2.25")), m: "u" },
  download: { b: M(P("M12 4.25v11", "M7 10.5l5 5 5-5")) + P("M5 19.75h14"), m: "d" },
  upload: { b: M(P("M12 15.5V4.25", "M7 9.25l5-5 5 5")) + P("M5 19.75h14"), m: "u" },
  "cloud-upload": { b: P(CLOUD) + M(P("M12 16.5v-5", "M9.75 13.75L12 11.5l2.25 2.25")), m: "u" },
  "file-upload": { b: P(PAGE, PAGE_FOLD) + M(P("M12 17.5v-5.75", "M9.5 14.25L12 11.75l2.5 2.5")), m: "u" },
  save: { b: P("M4 6.75A2.75 2.75 0 0 1 6.75 4h9.75L20 7.5v9.75A2.75 2.75 0 0 1 17.25 20H6.75A2.75 2.75 0 0 1 4 17.25Z", "M8 4v3.5h6.5V4", "M8 20v-5h8v5"), m: "pop" },
  send: { b: M(P("M20.25 3.75l-9.75 9.75", "M20.25 3.75L13.9 20.25l-3.4-6.75-6.75-3.4Z")), m: "ne" },
  share: { b: P("M8 9.75H7a2.25 2.25 0 0 0-2.25 2.25v6.25A2.25 2.25 0 0 0 7 20.5h10a2.25 2.25 0 0 0 2.25-2.25V12A2.25 2.25 0 0 0 17 9.75h-1") + M(P("M12 14.25V3.5", "M8.25 7.25L12 3.5l3.75 3.75")), m: "u" },
  printer: { b: P("M7 9V4.5h10V9", "M7 16.5H6a2.5 2.5 0 0 1-2.5-2.5v-2.5A2.5 2.5 0 0 1 6 9h12a2.5 2.5 0 0 1 2.5 2.5V14a2.5 2.5 0 0 1-2.5 2.5h-1") + M(R(7, 13.5, 10, 6.5, 1)), m: "d" },
  search: { b: MO(10.75, 10.75, C(10.75, 10.75, 7), P("M15.7 15.7l4.55 4.55")), m: "tilt" },
  research: { b: P("M4 5.5h16", "M4 10.5h5", "M4 15.5h5") + MO(15, 14, C(15, 14, 3.75), P("M17.7 16.7L20.25 19.25")), m: "tilt" },
  edit: { b: INK("M4.25 20.75h3.2") + M(P(pencil(4.5, 19.5, 17.8, 1.75, 3.2, 13.8))), m: "write" },
  attach: { b: M(P("M19.6 11.4l-7.4 7.4a5.1 5.1 0 0 1-7.2-7.2l8.2-8.2a3.55 3.55 0 0 1 5 5l-7.9 7.9a1.95 1.95 0 0 1-2.75-2.75l7.15-7.15")), m: "tilt" },

  // files & folders
  document: {
    b: P(PAGE, PAGE_FOLD) + `<path class="gline" pathLength="1" style="--i:0" d="M9 12.75h6"/><path class="gline" pathLength="1" style="--i:1" d="M9 16.25h4"/>`,
    m: "lines",
  },
  "file-code": { b: P(PAGE, PAGE_FOLD) + M(P("M10.5 12.25l-2 2 2 2")) + M2(P("M13.5 12.25l2 2-2 2")), m: "spread" },
  "file-plus": { b: P(PAGE, PAGE_FOLD) + M(P("M12 11.5v5.5", "M9.25 14.25h5.5")), m: "turn" },
  zip: { b: P("M12 3.25l8 4.4v8.7l-8 4.4-8-4.4v-8.7Z", "M4 7.65l8 4.35 8-4.35", "M12 12v8.75", "M8 5.45l8 4.4"), m: "pop" },
  folder: { b: P(FOLDER_BACK) + MO(3, 19.75, P(FOLDER_FRONT)), m: "open" },
  "folder-open": { b: P("M3.5 17V7.25A2.5 2.5 0 0 1 6 4.75h3.1a2 2 0 0 1 1.45.6l1.3 1.3a2 2 0 0 0 1.45.6H17.5a2.5 2.5 0 0 1 2.5 2.5v.75", "M5.35 19.5h11.9a2 2 0 0 0 1.9-1.4l1.55-5a1.8 1.8 0 0 0-1.7-2.35H7.9a2 2 0 0 0-1.9 1.4L3.5 19.5") },
  "folder-code": { b: P(FOLDER) + M(P("M10.25 11.5L8.5 13.25l1.75 1.75")) + M2(P("M13.75 11.5l1.75 1.75-1.75 1.75")), m: "spread" },
  "folder-lock": { b: P(FOLDER) + R(9.75, 12.25, 4.5, 3.5, 0.9) + M(P("M10.75 12.25v-.75a1.25 1.25 0 0 1 2.5 0v.75")), m: "u" },
  "folder-move": { b: P(FOLDER) + M(P("M8.25 13.25h7", "M12.75 10.75l2.5 2.5-2.5 2.5")), m: "r" },
  "folder-plus": { b: P(FOLDER) + M(P("M12 10.75v5", "M9.5 13.25h5")), m: "turn" },
  grid: { b: R(4, 4, 6.5, 6.5, 2) + R(13.5, 4, 6.5, 6.5, 2) + R(4, 13.5, 6.5, 6.5, 2) + M(R(13.5, 13.5, 6.5, 6.5, 2)), m: "pop" },
  list: { b: P("M9 6.5h11", "M9 12h11", "M9 17.5h11") + D(5, 6.5) + D(5, 12) + D(5, 17.5) },
  "list-plus": { b: P("M4 6.5h16", "M4 12h9", "M4 17.5h7") + M(P("M18 14.5v6", "M15 17.5h6")), m: "turn" },
  "list-minus": { b: P("M4 6.5h16", "M4 12h9", "M4 17.5h7", "M15 17.5h6") },
  plan: { b: P("M12 6.5h8", "M12 12.5h8", "M12 18.5h8") + DRAW("M4 6.5l1.5 1.5 3-3") + P("M4 12.5l1.5 1.5 3-3") + D(6, 18.5), m: "draw" },

  // media
  image: { b: R(3.5, 4.25, 17, 15.5, 2.75) + M(C(9, 9.5, 1.65)) + P("M20.5 15.25l-4.35-4.35a1.65 1.65 0 0 0-2.33 0L5.75 19.75"), m: "u" },
  "image-plus": { b: P("M20.5 11V7a2.5 2.5 0 0 0-2.5-2.5H6A2.5 2.5 0 0 0 3.5 7v10A2.5 2.5 0 0 0 6 19.5h6", "M3.5 16l4-4a1.5 1.5 0 0 1 2.1 0L13 15.5") + C(9, 9.5, 1.5) + M(P("M18 14v6", "M15 17h6")), m: "turn" },
  "image-off": {
    b: P(
      "M7.25 4.5H18A2.5 2.5 0 0 1 20.5 7v10.25",
      "M16.75 19.5H6A2.5 2.5 0 0 1 3.5 17V6.75",
      "M5.25 19.5l5.75-5.75",
      "M14.75 11.75a1.5 1.5 0 0 1 1.55.35l4.2 3.15",
      SLASH,
    ),
  },
  camera: { b: P("M4 9a2.5 2.5 0 0 1 2.5-2.5h1.4a1.5 1.5 0 0 0 1.25-.67l.8-1.16A1.5 1.5 0 0 1 11.2 4h1.6a1.5 1.5 0 0 1 1.25.67l.8 1.16a1.5 1.5 0 0 0 1.25.67h1.4A2.5 2.5 0 0 1 20 9v8a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 17Z") + M(C(12, 12.75, 3.5)), m: "pop" },
  film: { b: R(4, 3.5, 16, 17, 2.5) + P("M8 3.5v17", "M16 3.5v17", "M4 12h16", "M4 7.75h4", "M16 7.75h4", "M4 16.25h4", "M16 16.25h4") },
  video: { b: R(3, 6, 13, 12, 2.5) + M(P("M16 10.5l4.2-2.6a.5.5 0 0 1 .8.4v7.4a.5.5 0 0 1-.8.4L16 13.5")), m: "r" },
  music: { b: M(P("M9 18V6l11-2v12") + C(6.5, 18, 2.5) + C(17.5, 16, 2.5)), m: "tilt" },
  voice: { b: wave("M4 10v4", "M8 6.75v10.5", "M12 4.25v15.5", "M16 7.5v9", "M20 10v4"), m: "wave" },
  "read-aloud": {
    b: P("M3.5 9.75v4.5a1.25 1.25 0 0 0 1.25 1.25H7.4l4.05 3.3a.65.65 0 0 0 1.05-.5V5.7a.65.65 0 0 0-1.05-.5L7.4 8.5H4.75A1.25 1.25 0 0 0 3.5 9.75Z") +
      `<g class="gw" style="--i:0"><path d="M16 9.25a4 4 0 0 1 0 5.5"/></g><g class="gw" style="--i:1"><path d="M18.75 6.5a8 8 0 0 1 0 11"/></g>`,
    m: "ripple",
  },
  play: { b: M(P(PLAY)), on: M(F(PLAY)), m: "r" },
  pause: {
    b: R(6.5, 5, 3.5, 14, 1.25) + R(14, 5, 3.5, 14, 1.25),
    on: `<rect class="gf" x="6.5" y="5" width="3.5" height="14" rx="1.25"/><rect class="gf" x="14" y="5" width="3.5" height="14" rx="1.25"/>`,
  },
  "pause-circle": { b: RING + P("M10 9v6", "M14 9v6") },
  run: { b: RING + M(P("M10 8.9v6.2a.6.6 0 0 0 .92.5l4.9-3.1a.6.6 0 0 0 0-1l-4.9-3.1a.6.6 0 0 0-.92.5Z")), m: "r" },
  "stop-circle": { b: RING + M(R(9, 9, 6, 6, 1.25)), m: "press" },
  "skip-back": { b: M(P("M18.5 5.6v12.8a.8.8 0 0 1-1.25.66L8.6 12.66a.8.8 0 0 1 0-1.32l8.65-6.4a.8.8 0 0 1 1.25.66Z")) + P("M5.5 5v14"), m: "l" },

  // devices
  phone: { b: R(6.5, 3.25, 11, 17.5, 2.5) + P("M10.5 17.75h3") },
  tablet: { b: R(4.5, 3.25, 15, 17.5, 2.5) + P("M10.5 17.75h3") },
  laptop: { b: M(R(4.5, 5, 15, 10.5, 2)) + P("M3 19h18"), m: "lift" },
  computer: { b: MONITOR },
  "screen-share": { b: MONITOR + M(P("M12 13V8", "M9.5 10.5L12 8l2.5 2.5")), m: "u" },
  "screen-off": {
    b: P(
      "M7.5 4.25h11A2.5 2.5 0 0 1 21 6.75v7.25a2.5 2.5 0 0 1-.4 1.35",
      "M14.5 16.5H5.5A2.5 2.5 0 0 1 3 14V6.75c0-.6.2-1.15.55-1.58",
      "M12 16.5V20",
      "M8 20h8",
      SLASH,
    ),
  },
  screenshot: { b: M(P("M3.75 8V6.25A2.5 2.5 0 0 1 6.25 3.75H8", "M16 3.75h1.75a2.5 2.5 0 0 1 2.5 2.5V8", "M20.25 16v1.75a2.5 2.5 0 0 1-2.5 2.5H16", "M8 20.25H6.25a2.5 2.5 0 0 1-2.5-2.5V16")) + C(12, 12, 2.65), m: "squeeze" },
  keyboard: { b: R(3, 6, 18, 12, 2.5) + P("M7.5 14.5h9") + D(7.25, 10, 1) + D(10.4, 10, 1) + D(13.6, 10, 1) + D(16.75, 10, 1) },
  offline: {
    b: D(12, 18.75, 1.25) + P(
      "M8.75 15.5a4.6 4.6 0 0 1 5.65-.6",
      "M5.35 12.2a9.4 9.4 0 0 1 4.15-2.1",
      "M14.3 10.05a9.4 9.4 0 0 1 4.35 2.15",
      "M3 9.25a13.5 13.5 0 0 1 2.6-1.55",
      "M10.4 6.55a13.5 13.5 0 0 1 10.6 2.7",
      SLASH,
    ),
  },

  // selection & canvas
  selection: { b: dashed(R(4, 4, 16, 16, 2.5)) },
  "select-area": { b: dashed(P("M12 4H6.75A2.75 2.75 0 0 0 4 6.75v10.5A2.75 2.75 0 0 0 6.75 20H10", "M20 10V6.75A2.75 2.75 0 0 0 17.25 4H16")) + M(P("M13 13l7.5 2.6-3.3 1.3-1.3 3.3Z")), m: "ne" },
  crop: { b: P("M7 3.25v11.75a2 2 0 0 0 2 2h11.75", "M3.25 7H15a2 2 0 0 1 2 2v11.75") },
  crosshair: { b: RING + M(P("M12 3v3.5", "M12 17.5V21", "M3 12h3.5", "M17.5 12H21")), m: "squeeze" },
  target: { b: RING + C(12, 12, 4.5) + M(D(12, 12, 1.25)), m: "pop" },
  frame: { b: P("M8 3.25v17.5", "M16 3.25v17.5", "M3.25 8h17.5", "M3.25 16h17.5") },
  pointer: { b: M(P("M5.5 4.5l13 5.2a.5.5 0 0 1 0 .93l-5.3 2.07-2.07 5.3a.5.5 0 0 1-.93 0Z")), m: "ne" },
  hand: { b: M(P("M8 13V6.25a1.5 1.5 0 0 1 3 0V11.5", "M11 11V4.75a1.5 1.5 0 0 1 3 0V11", "M14 11V6.25a1.5 1.5 0 0 1 3 0V14a7 7 0 0 1-7 7h-.4a6 6 0 0 1-4.85-2.47L3.3 15.2a1.5 1.5 0 0 1 2.35-1.86L8 15.5")), m: "wiggle" },
  eraser: { b: P("M9 20.5h11") + MO(9, 17, P("M4.6 14.1l9.5-9.5a2 2 0 0 1 2.8 0l3 3a2 2 0 0 1 0 2.8L12 18.3a3 3 0 0 1-2.1.9H8.2a3 3 0 0 1-2.1-.9l-1.5-1.5a2 2 0 0 1 0-2.7Z", "M9.5 9.2l5.8 5.8")), m: "wiggle" },
  line: { b: P("M17 5L7 19") },
  type: { b: P("M5 7.5V5h14v2.5", "M12 5v14", "M9.5 19h5") },
  sigma: { b: P("M18 7.5V4.5H6.5l5.5 7.5-5.5 7.5H18v-3") },
  layers: { b: M(P("M12 3.75l8.25 4.4L12 12.5 3.75 8.15Z")) + P("M3.75 12.15L12 16.5l8.25-4.35", "M3.75 16.15L12 20.5l8.25-4.35"), m: "lift" },
  component: { b: M(P("M12 3.25l2.75 2.75L12 8.75 9.25 6Z", "M12 15.25l2.75 2.75L12 20.75 9.25 18Z")) + M2(P("M6 9.25L8.75 12 6 14.75 3.25 12Z", "M18 9.25L20.75 12 18 14.75 15.25 12Z")), m: "squeeze" },
  group: { b: P("M3.5 7.5V6a2.5 2.5 0 0 1 2.5-2.5h1.5", "M16.5 3.5H18A2.5 2.5 0 0 1 20.5 6v1.5", "M20.5 16.5V18a2.5 2.5 0 0 1-2.5 2.5h-1.5", "M7.5 20.5H6A2.5 2.5 0 0 1 3.5 18v-1.5") + R(7, 7, 6, 5, 1.25) + R(11, 12, 6, 5, 1.25) },
  layout: { b: R(3.5, 3.5, 17, 6.5, 2) + R(3.5, 13, 8, 7.5, 2) + R(14.5, 13, 6, 7.5, 2) },
  columns: { b: R(3.5, 4, 17, 16, 2.5) + P("M12 4v16") },
  sheet: { b: R(3.5, 4, 17, 16, 2.5) + P("M3.5 9.5h17", "M3.5 14.75h17", "M10 9.5V20") },
  deck: { b: P("M3 4.25h18", "M4.5 4.25v9a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-9", "M12 15.25v3", "M8.5 20.75l3.5-2.5 3.5 2.5") + M(P("M8.5 11.25l2.5-2.5 2 2 2.5-2.5")), m: "u" },
  "align-left": { b: P("M4 3.5v17") + M(R(7.5, 6, 11, 4, 1.5) + R(7.5, 14, 7, 4, 1.5)), m: "l" },
  "align-right": { b: P("M20 3.5v17") + M(R(5.5, 6, 11, 4, 1.5) + R(9.5, 14, 7, 4, 1.5)), m: "r" },
  "align-center": { b: P("M12 3.5v2.5", "M12 10v4", "M12 18v2.5") + R(6, 6, 12, 4, 1.5) + R(8, 14, 8, 4, 1.5) },
  "align-top": { b: P("M3.5 4h17") + M(R(6, 7.5, 4, 11, 1.5) + R(14, 7.5, 4, 7, 1.5)), m: "u" },
  "align-bottom": { b: P("M3.5 20h17") + M(R(6, 5.5, 4, 11, 1.5) + R(14, 9.5, 4, 7, 1.5)), m: "d" },
  "align-middle": { b: P("M3.5 12h2.5", "M10 12h4", "M18 12h2.5") + R(6, 6, 4, 12, 1.5) + R(14, 8, 4, 8, 1.5) },
  "distribute-horizontal": { b: P("M4 3.5v17", "M20 3.5v17") + R(9, 7, 6, 10, 1.5) },
  "distribute-vertical": { b: P("M3.5 4h17", "M3.5 20h17") + R(7, 9, 10, 6, 1.5) },

  // dev & engineering
  terminal: { b: R(3, 4.5, 18, 15, 2.5) + P("M7 9.5l3 2.5-3 2.5") + M(P("M12.5 15h4.5")), m: "blink" },
  braces: {
    b: M(P("M8.5 4H7.75a2 2 0 0 0-2 2v3.5A2.5 2.5 0 0 1 3.5 12a2.5 2.5 0 0 1 2.25 2.5V18a2 2 0 0 0 2 2h.75")) +
      M2(P("M15.5 4h.75a2 2 0 0 1 2 2v3.5A2.5 2.5 0 0 0 20.5 12a2.5 2.5 0 0 0-2.25 2.5V18a2 2 0 0 1-2 2h-.75")),
    m: "spread",
  },
  branch: { b: C(6.5, 5.75, 2.25) + C(6.5, 18.25, 2.25) + M(C(17.5, 7.75, 2.25)) + P("M6.5 8v8", "M17.5 10c0 3.5-2.5 4.75-6 5.25-2.6.4-4.2.9-5 1"), m: "u" },
  fork: { b: C(6.5, 5.5, 2.25) + C(17.5, 5.5, 2.25) + M(C(12, 18.5, 2.25)) + P("M6.5 7.75V9a3 3 0 0 0 3 3h5a3 3 0 0 0 3-3V7.75", "M12 12v4.25"), m: "d" },
  commit: { b: P("M3.5 12h5.25", "M15.25 12h5.25") + M(C(12, 12, 3.25)), m: "pop" },
  "pull-request": { b: C(6.5, 5.5, 2.25) + C(6.5, 18.5, 2.25) + C(17.5, 18.5, 2.25) + P("M6.5 7.75v8.5", "M17.5 16.25V9a3 3 0 0 0-3-3H11") + M(P("M13.25 3.5L10.75 6l2.5 2.5")), m: "l" },
  diff: { b: C(6, 6, 2.25) + C(18, 18, 2.25) + P("M18 15.75V9a3 3 0 0 0-3-3h-3", "M6 8.25V15a3 3 0 0 0 3 3h3") + M(P("M14 3.5L11.5 6 14 8.5")) + M2(P("M10 15.5l2.5 2.5-2.5 2.5")), m: "shift" },
  workflow: { b: M(R(3.5, 3.5, 7, 7, 2)) + R(13.5, 13.5, 7, 7, 2) + P("M7 10.5V14a3 3 0 0 0 3 3h3.5"), m: "pop" },
  database: { b: P("M4.5 6c0-1.4 3.36-2.5 7.5-2.5s7.5 1.1 7.5 2.5-3.36 2.5-7.5 2.5S4.5 7.4 4.5 6Z", "M4.5 6v12c0 1.4 3.36 2.5 7.5 2.5s7.5-1.1 7.5-2.5V6", "M4.5 12c0 1.4 3.36 2.5 7.5 2.5s7.5-1.1 7.5-2.5") },
  cube: { b: M(P("M12 3.25l8 4.4v8.7l-8 4.4-8-4.4v-8.7Z", "M4 7.65l8 4.35 8-4.35", "M12 12v8.75")), m: "pop" },
  app: {
    // Sleek Claude-style 45° diagonal plug with crisp prong separation.
    b: P("M10.75 7.75l5.5 5.5-2.15 2.15a3.89 3.89 0 0 1-5.5-5.5Z", "M8.6 15.4L4.5 19.5") +
      M(P("M12 9l3.25-3.25", "M15 12l3.25-3.25")),
    m: "ne",
  },
  wrench: { b: MO(14, 10, P("M14.6 6.4a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.1-3.1a5.75 5.75 0 0 1-7.6 7.6l-6.4 6.4a2.1 2.1 0 0 1-3-3l6.4-6.4a5.75 5.75 0 0 1 7.6-7.6Z")), m: "wiggle" },
  settings: { b: M(P(gear(8, 8.75, 6.85, 8.5, 7))) + C(12, 12, 3), m: "turn" },
  activity: { b: M(P(HEARTBEAT)), m: "beat" },
  compass: { b: RING + M(P("M15.6 8.4l-2.1 5.1-5.1 2.1 2.1-5.1Z")), m: "turn" },

  // status & security
  help: { b: RING + M(P("M9.6 9.6a2.4 2.4 0 1 1 3.3 2.25c-.5.2-.9.65-.9 1.2v.45") + D(12, 16.4, 0.95)), m: "tilt" },
  info: { b: RING + P("M12 11v5.5") + D(12, 7.9, 0.95) },
  alert: { b: RING + P("M12 7.5v5.25") + D(12, 16.25, 0.95) },
  warning: { b: P("M10.27 4.4a2 2 0 0 1 3.46 0l7.07 12.35A2 2 0 0 1 19.07 19.75H4.93a2 2 0 0 1-1.73-3L10.27 4.4Z", "M12 9.5v4") + D(12, 16.6, 0.95) },
  "error-circle": { b: RING + M(P("M9.25 9.25l5.5 5.5", "M14.75 9.25l-5.5 5.5")), m: "rot" },
  success: { b: RING + DRAW("M8.25 12.25l2.5 2.5 5-5"), m: "draw" },
  ban: { b: RING + P("M6 6l12 12") },
  verified: { b: P("M12 3.25l2.05 1.5 2.55-.15.78 2.45 2.1 1.42-.83 2.38.83 2.38-2.1 1.42-.78 2.45-2.55-.15L12 20.75l-2.05-1.5-2.55.15-.78-2.45-2.1-1.42.83-2.38-.83-2.38 2.1-1.42.78-2.45 2.55.15Z") + DRAW("M9 12l2 2 4-4"), m: "draw" },
  loader: { b: P("M12 3.5a8.5 8.5 0 1 0 8.5 8.5") },
  circle: { b: RING, on: `<circle class="gf" cx="12" cy="12" r="8.5"/>` },
  "circle-dashed": { b: dashed(RING) },
  square: { b: M(R(4.5, 4.5, 15, 15, 2.5)), on: M(`<rect class="gf" x="4.5" y="4.5" width="15" height="15" rx="2.5"/>`), m: "press" },
  upgrade: { b: RING + M(P("M12 16V8", "M8.5 11.5L12 8l3.5 3.5")), m: "u" },
  shield: {
    b: P(SHIELD) + DRAW("M9 12l2 2 4-4"),
    on: F(SHIELD) + `<path class="gdraw" pathLength="1" d="M9 12l2 2 4-4" stroke="hsl(var(--background, 0 0% 100%))"/>`,
    m: "draw",
  },
  "shield-alert": { b: P(SHIELD, "M12 8.5v4") + D(12, 15.5, 0.95) },
  "shield-off": {
    b: P(
      "M8.35 4.85L12 3.5l7 2.55v5.2c0 1.45-.3 2.8-.85 4",
      "M16.15 17.65c-1.15 1.2-2.55 2.15-4.15 2.85-4.1-1.5-7-4.75-7-9.25V7.9",
      SLASH,
    ),
  },
  lock: { b: R(5, 10.5, 14, 9.75, 2.5) + M(P("M8 10.5V7.5a4 4 0 0 1 8 0v3")) + D(12, 15.35, 1.25), m: "u" },
  unlock: { b: R(5, 10.5, 14, 9.75, 2.5) + M(P("M8 10.5V7.5a4 4 0 0 1 7.75-1.4")) + D(12, 15.35, 1.25), m: "u" },
  key: { b: MO(8, 15.5, C(8, 15.5, 4.5), P("M11.25 12.25L20 3.5", "M16.5 7l2.5 2.5", "M18.25 5.25l2 2")), m: "turn" },
  fingerprint: { b: P("M5 11.5a7 7 0 0 1 12.6-4.2", "M19 10.5c.1.5.1 1 .1 1.5v1", "M8.25 19.5A11 11 0 0 1 7.5 15.5v-3.5a4.5 4.5 0 0 1 9 0v1", "M12 11.75v3a9 9 0 0 0 1.75 5.5", "M16.5 16.5c-.1 1.2-.3 2.4-.7 3.5", "M4.75 15.5c-.15-.6-.25-1.1-.25-1.75") },

  // people & editorial
  people: { b: C(9, 8, 3.25) + P("M3 19.75a6 6 0 0 1 12 0") + M(P("M15.75 4.9a3.15 3.15 0 0 1 0 6.2", "M17.9 13.75a5.75 5.75 0 0 1 3.1 6")), m: "hop" },
  profile: { b: M(C(12, 8, 3.75)) + P("M5 20a7 7 0 0 1 14 0"), m: "lift" },
  "profile-edit": { b: C(10, 8, 3.5) + P("M3.5 20a6.5 6.5 0 0 1 9.25-5.9") + MO(15.5, 18.5, P("M18.6 13.4a1.4 1.4 0 0 1 2 2L16 20l-2.5.5.5-2.5Z")), m: "wiggle" },
  mail: { b: R(3.5, 5, 17, 14, 2.5) + M(P("M4.5 7l7.5 5.75L19.5 7")), m: "d" },
  inbox: { b: P("M3.5 13.5l2.55-7.1A2.75 2.75 0 0 1 8.65 4.5h6.7a2.75 2.75 0 0 1 2.6 1.9l2.55 7.1V17a2.5 2.5 0 0 1-2.5 2.5H6A2.5 2.5 0 0 1 3.5 17Z") + M(P("M3.5 13.5H8l1 2h6l1-2h4.5")), m: "d" },
  bell: {
    b: MO(12, 3.5, P(BELL_BODY), M2O(12, 3.5, P("M10 20a2.1 2.1 0 0 0 4 0"))),
    on: MO(12, 3.5, F(BELL_BODY), M2O(12, 3.5, P("M10 20a2.1 2.1 0 0 0 4 0"))),
    m: "swing",
  },
  megaphone: { b: MO(7, 13, P("M4 10v4a1 1 0 0 0 1 1h2.25l8.75 4.5V4.5L7.25 9H5a1 1 0 0 0-1 1Z", "M7.25 15l1 4.5h2.5", "M19.5 9.5v5")), m: "tilt" },
  broadcast: {
    b: D(12, 12, 1.55) +
      `<g class="gw" style="--i:0"><path d="M8.5 15.5a5 5 0 0 1 0-7"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/></g>` +
      `<g class="gw" style="--i:1"><path d="M5.6 18.4a9 9 0 0 1 0-12.8"/><path d="M18.4 5.6a9 9 0 0 1 0 12.8"/></g>`,
    m: "wave",
  },
  citation: { b: P("M20.5 6H3.5", "M20.5 12H8.5", "M20.5 18H8.5", "M3.5 11v8") },
  instructions: {
    b: P("M8 20.5h8.5a2.75 2.75 0 0 0 2.75-2.75V6.25A2.75 2.75 0 0 0 16.5 3.5h-9A2.75 2.75 0 0 0 4.75 6.25V17", "M4.75 17a3.25 3.25 0 0 0 3.25 3.5") +
      `<path class="gline" pathLength="1" style="--i:0" d="M9 8h6"/><path class="gline" pathLength="1" style="--i:1" d="M9 11.5h6"/><path class="gline" pathLength="1" style="--i:2" d="M9 15h3.5"/>`,
    m: "lines",
  },
  memory: { b: P("M13.25 4H7.75A2.5 2.5 0 0 0 5.25 6.5v11A2.5 2.5 0 0 0 7.75 20h8.5a2.5 2.5 0 0 0 2.5-2.5v-5.75", "M3.75 9.25h2.75", "M3.75 14.75h2.75") + MO(15.25, 10.5, P(pencil(12, 12.5, 10.6, 1.5, 2.5))), m: "wiggle" },
  sources: { b: P("M12 6.5C10.2 5 7.7 4.5 3.5 4.5v14c4.2 0 6.7.5 8.5 2 1.8-1.5 4.3-2 8.5-2v-14c-4.2 0-6.7.5-8.5 2Z", "M12 6.5v14"), m: "pop" },
  learn: { b: M(P("M12 4.5L3 8.75 12 13l9-4.25Z")) + P("M6.5 10.75v4.5c0 1.4 2.5 3 5.5 3s5.5-1.6 5.5-3v-4.5", "M21 8.75v5"), m: "lift" },
  thought: {
    // Refined humanist twin-lobe brain — airy and instantly legible down to 14px.
    b: M(
      P(
        "M12 5.25a3.25 3.25 0 0 0-6.25 1.15A3.2 3.2 0 0 0 4 9.5a3.35 3.35 0 0 0 1.15 2.5A3.25 3.25 0 0 0 6.75 18a3.2 3.2 0 0 0 5.25.5V5.25Z",
        "M12 5.25a3.25 3.25 0 0 1 6.25 1.15A3.2 3.2 0 0 1 20 9.5a3.35 3.35 0 0 1-1.15 2.5A3.25 3.25 0 0 1 17.25 18a3.2 3.2 0 0 1-5.25.5",
        "M8.5 10.25a2.1 2.1 0 0 0 1.75 1.75",
        "M15.5 10.25a2.1 2.1 0 0 1-1.75 1.75",
      ),
    ),
    m: "pop",
  },
  "deep-field": {
    // Sleek angled precision telescope on a clean 2-leg tripod — unmistakably crisp down to 14px.
    b: MO(11.5, 12.25, P("M4.3 11.6L16.5 4.0L19.1 9.0L5.7 14.4Z")) +
      P("M11.5 12.4L7.5 20", "M11.5 12.4L15.75 20"),
    m: "tilt",
  },

  // time, nature & stateful marks
  clock: { b: RING + M(P("M12 7.5V12l3 2")), m: "turn" },
  timer: { b: C(12, 13.5, 7.25) + P("M10 3h4", "M17.5 8l1.5-1.5") + MO(12, 13.5, P("M12 13.5V9.75")), m: "turn" },
  calendar: { b: R(4, 5, 16, 15, 2.5) + P("M8.5 3.25v3.5", "M15.5 3.25v3.5", "M4 10h16") + D(8.5, 14) + D(12, 14) + D(15.5, 14) + D(8.5, 17) + D(12, 17), m: "pop" },
  sun: { b: C(12, 12, 3.75) + M(P("M12 3v2", "M12 19v2", "M3 12h2", "M19 12h2", "M5.6 5.6l1.4 1.4", "M17 17l1.4 1.4", "M5.6 18.4L7 17", "M17 7l1.4-1.4")), m: "turn" },
  moon: { b: M(P("M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5Z")), m: "tilt" },
  cloud: { b: M(P(CLOUD)), m: "r" },
  globe: { b: RING + P("M3.5 12h17") + M(P("M12 3.5c2.45 2.4 3.75 5.2 3.75 8.5s-1.3 6.1-3.75 8.5c-2.45-2.4-3.75-5.2-3.75-8.5S9.55 5.9 12 3.5Z")), m: "squeeze" },
  map: { b: P("M9 4.5L3.5 6.5v13l5.5-2 6 2 5.5-2v-13l-5.5 2Z", "M9 4.5v13", "M15 6.5v13"), m: "pop" },
  link: { b: M(P("M9.5 17H7.25a4.75 4.75 0 0 1 0-9.5H9.5")) + M2(P("M14.5 7.5h2.25a4.75 4.75 0 0 1 0 9.5H14.5")) + P("M8.5 12.25h7"), m: "squeeze" },
  "link-off": {
    b: P(
      "M9.5 17H7.25a4.75 4.75 0 0 1-1.9-9.1",
      "M14.5 7.5h2.25a4.75 4.75 0 0 1 2.2 8.95",
      "M8.5 12.25h1.5",
      SLASH,
    ),
  },
  star: { b: M(P(STAR)), on: M(F(STAR)), m: "pop" },
  heart: { b: M(P(HEART)), on: M(F(HEART)), m: "pop" },
  bolt: { b: M(P("M13 3.25L5.25 13.5h6.25L11 20.75l7.75-10.25H12.5Z")), m: "pop" },
  pin: {
    b: MO(12, 20, P(PIN, "M12 14.5v6")),
    on: MO(12, 20, F("M10.25 3.5h3.5v5.25l3 3.75v2h-9.5v-2l3-3.75Z") + P("M9.5 3.5h5", "M12 14.5v6")),
    m: "tilt",
  },
  unpin: {
    b: P(
      "M9.5 3.5h5",
      "M13.75 3.5v5.25l3 3.75v.6",
      "M10.25 3.5v2.6",
      "M9.4 10.35L7.25 12.5v2h6.25",
      "M12 14.5v6",
      SLASH,
    ),
  },
  bookmark: { b: M(P(BOOKMARK_BODY)), on: M(F(BOOKMARK_BODY)), m: "pop" },
  "thumbs-up": {
    b: MO(7, 20, P(THUMB) + THUMB_CUFF),
    on: MO(7, 20, F(THUMB) + P(THUMB) + `<rect class="gf" x="3" y="10" width="4" height="10" rx="1.5"/>` + THUMB_CUFF),
    m: "tilt",
  },
  "thumbs-down": {
    b: flipY(MO(7, 20, P(THUMB) + THUMB_CUFF)),
    on: flipY(MO(7, 20, F(THUMB) + P(THUMB) + `<rect class="gf" x="3" y="10" width="4" height="10" rx="1.5"/>` + THUMB_CUFF)),
    m: "tilt",
  },
  eye: { b: P("M3 12s3.4-6.25 9-6.25S21 12 21 12s-3.4 6.25-9 6.25S3 12 3 12Z") + M(C(12, 12, 3)), m: "blink" },
  "eye-off": {
    b: P(
      "M9.9 6.05A9.5 9.5 0 0 1 12 5.75c5.6 0 9 6.25 9 6.25a15.2 15.2 0 0 1-2.55 3.2",
      "M15.65 17.4A9.3 9.3 0 0 1 12 18.25c-5.6 0-9-6.25-9-6.25a15.3 15.3 0 0 1 3.75-4.1",
      "M10.1 10.1a2.75 2.75 0 0 0 3.8 3.8",
      SLASH,
    ),
  },
  appearance: { b: M(P("M12 3.25l4.25 7.25h-8.5Z")) + C(7.5, 16.5, 3.75) + R(13, 12.75, 7.5, 7.5, 2), m: "pop" },
  coins: { b: C(9.5, 9.5, 5.5) + M(P("M17 9.9a5.5 5.5 0 1 1-7.1 7.1")), m: "shift" },
  billing: { b: R(3, 5.5, 18, 13, 2.5) + P("M3 10h18") + M(P("M7 14.75h3")), m: "r" },
  receipt: { b: P("M6 3.5h12v17l-2-1.3-2 1.3-2-1.3-2 1.3-2-1.3-2 1.3Z", "M9 8h6", "M9 11.5h6", "M9 15h3.5") },
  calculator: { b: R(5, 3.25, 14, 17.5, 2.5) + R(8, 6.25, 8, 3.25, 1) + D(8.75, 13.25) + D(12, 13.25) + D(15.25, 13.25) + D(8.75, 16.75) + D(12, 16.75) + D(15.25, 16.75) },
};

/**
 * Per-export overrides for distinct silhouettes that map to a shared concept key
 * (preserves native asset catalog compatibility while giving every web export
 * its own crisp bespoke drawing and motion).
 */
export const DISPLAY_OVERRIDES: Record<string, Glyph> = {
  Sparkles: {
    b: M(P("M10.75 3.5c.55 3.6 2.7 5.75 6.25 6.25-3.55.5-5.7 2.65-6.25 6.25-.55-3.6-2.7-5.75-6.25-6.25 3.55-.5 5.7-2.65 6.25-6.25Z")) +
      M2(P("M17.75 14.5c.25 1.5 1.15 2.4 2.65 2.65-1.5.25-2.4 1.15-2.65 2.65-.25-1.5-1.15-2.4-2.65-2.65 1.5-.25 2.4-1.15 2.65-2.65Z")),
    m: "pop",
  },
  Flame: {
    b: M(P("M12 20.75a6.25 6.25 0 0 0 6.25-6.25c0-3.4-2.3-5.4-3.5-8.2-1 1.9-2 2.9-3.3 3.4-.2-2.4-.8-4.3-1.45-6.2C7.45 6 5.75 9.75 5.75 14.5A6.25 6.25 0 0 0 12 20.75Z")),
    m: "pop",
  },
  CheckCircle2: {
    b: RING + DRAW("M8.25 12.25l2.5 2.5 5-5"),
    on: `<circle class="gf" cx="12" cy="12" r="8.5"/><path class="gdraw" pathLength="1" d="M8.25 12.25l2.5 2.5 5-5" stroke="hsl(var(--background, 0 0% 100%))"/>`,
    m: "draw",
  },
  PartyPopper: {
    b: P("M4.5 19.5l3.8-10.3 6.5 6.5Z", "M13 4.5c.5 1 .4 2-.3 2.8", "M17.5 9.5c1.2-.6 2.4-.5 3 .3") + M(D(15.5, 4.5) + D(19.5, 6) + D(19, 13.5)),
    m: "pop",
  },
  Cpu: {
    b: R(6.5, 6.5, 11, 11, 2.25) + M(R(9.5, 9.5, 5, 5, 1)) + P("M9.5 3.5v3", "M14.5 3.5v3", "M9.5 17.5v3", "M14.5 17.5v3", "M3.5 9.5h3", "M3.5 14.5h3", "M17.5 9.5h3", "M17.5 14.5h3"),
    m: "pop",
  },
  BriefcaseBusiness: {
    b: R(3.5, 7, 17, 12.5, 2.5) + M(P("M8.75 7V5.5a2 2 0 0 1 2-2h2.5a2 2 0 0 1 2 2V7")) + P("M3.5 12.5h17"),
    m: "u",
  },
  SearchX: {
    b: MO(10.5, 10.5, C(10.5, 10.5, 6.75), P("M15.3 15.3l4.95 4.95", "M8.5 8.5l4 4", "M12.5 8.5l-4 4")),
    m: "tilt",
  },
  FileSearch: {
    b: P("M13.75 3.25H7.5a2.25 2.25 0 0 0-2.25 2.25v13a2.25 2.25 0 0 0 2.25 2.25h4.25", PAGE_FOLD, "M18.75 8.25v3") +
      MO(15.5, 15.5, C(15.5, 15.5, 3), P("M17.65 17.65l2.6 2.6")),
    m: "tilt",
  },
  MailWarning: {
    b: P("M20.5 12V7.5A2.5 2.5 0 0 0 18 5H6a2.5 2.5 0 0 0-2.5 2.5v9A2.5 2.5 0 0 0 6 19h7", "M4.5 7l7.5 5.75L19.5 7", "M18.5 14.5v3") + D(18.5, 20.25, 0.95),
  },
  BookmarkPlus: {
    b: M(P(BOOKMARK_BODY, "M12 7.5v5", "M9.5 10h5")),
    on: M(F(BOOKMARK_BODY) + `<path d="M12 7.5v5M9.5 10h5" stroke="hsl(var(--background, 0 0% 100%))"/>`),
    m: "pop",
  },
  PenTool: {
    b: MO(12, 20, P("M5.5 14L12 3.75 18.5 14 12 20.25Z", "M12 3.75v7") + C(12, 12.4, 1.5)),
    m: "wiggle",
  },
  Edit3: {
    b: P("M11.5 20.25h8") + INK("M4.5 20.25h5") + M(P(pencil(4.75, 18.25, 16.2, 1.9, 2.9, 12.6))),
    m: "write",
  },
  SquarePen: {
    b: P("M12.25 4.25H6.5A2.5 2.5 0 0 0 4 6.75v10.75A2.5 2.5 0 0 0 6.5 20h10.75a2.5 2.5 0 0 0 2.5-2.5v-5.75") +
      INK("M8.6 16.75h2.9") +
      M(P(pencil(9.5, 14.5, 12.2, 1.55, 2.7))),
    m: "write",
  },
  MessageSquare: {
    b: MO(4.75, 20, P(SQUARE_BUBBLE)),
    on: MO(4.75, 20, F(SQUARE_BUBBLE)),
    m: "tilt",
  },
  MessageSquareText: {
    b: P(SQUARE_BUBBLE) + `<path class="gline" pathLength="1" style="--i:0" d="M8.5 9h7"/><path class="gline" pathLength="1" style="--i:1" d="M8.5 12.5h4.5"/>`,
    on: F(SQUARE_BUBBLE) + `<path d="M8.5 9h7M8.5 12.5h4.5" stroke="hsl(var(--background, 0 0% 100%))"/>`,
    m: "lines",
  },
  FileSpreadsheet: {
    b: P(PAGE, PAGE_FOLD, "M8.5 12.5h7", "M8.5 16h7", "M12 10.5v7.5"),
  },
  GitPullRequestDraft: {
    b: C(6.5, 5.5, 2.25) + C(6.5, 18.5, 2.25) + C(17.5, 18.5, 2.25) + P("M6.5 7.75v8.5") + dashed(P("M17.5 15.5V7")),
  },
  JunoCode: {
    b: M(P("M7.75 7.5L3.5 12l4.25 4.5")) + M2(P("M16.25 7.5L20.5 12l-4.25 4.5")) + P("M13.75 5.25l-3.5 13.5"),
    m: "spread",
  },
  // One unified panel frame; the divider glides toward the direction the panel moves.
  PanelLeft: { ...GLYPHS.sidebar, m: "divide-r" },
  PanelLeftOpen: { ...GLYPHS.sidebar, m: "divide-r" },
  SidebarOpen: { ...GLYPHS.sidebar, m: "divide-r" },
  PanelRightOpen: { ...GLYPHS["panel-right"], m: "divide-l" },
};
