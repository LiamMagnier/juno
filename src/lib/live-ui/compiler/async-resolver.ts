/**
 * Parallel Async Server/Media Slot Offloading for Intelligent Live UI.
 *
 * The moment the streaming compiler closes an `<Image query="..." />` or
 * `<Map query="..." />` start tag, `createAsyncSlotResolver` launches parallel
 * resolution while LLM tokens continue streaming — then patches the resolved
 * asset/metadata cleanly into the rendered tree with zero layout shift.
 *
 * Security invariant: NEVER loads arbitrary model-authored external URLs.
 * Map links are constructed exclusively for Apple Maps and Google Maps from
 * plain stop text; image slots resolve to deterministic editorial vector
 * plates (or an allowlisted server resolver injected by the host).
 */

import type { AsyncSlotPatch, AsyncSlotRef } from "@/lib/live-ui/compiler/types";

export type AsyncSlotFetcher = (slot: AsyncSlotRef) => Promise<AsyncSlotPatch>;

function stableHue(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h % 360;
}

function escapeXml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function buildEditorialImageSvg(query: string, hue: number): string {
  const safeLabel = escapeXml(query.trim().slice(0, 56));
  const h2 = (hue + 28) % 360;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360" role="img" aria-label="${safeLabel}">`,
    `<defs>`,
    `<linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">`,
    `<stop offset="0%" stop-color="hsl(${hue} 18% 92%)" stop-opacity="0.9"/>`,
    `<stop offset="100%" stop-color="hsl(${h2} 22% 84%)" stop-opacity="0.95"/>`,
    `</linearGradient>`,
    `</defs>`,
    `<rect width="640" height="360" fill="url(#bg)"/>`,
    `<circle cx="490" cy="110" r="96" fill="hsl(${hue} 26% 72%)" fill-opacity="0.32"/>`,
    `<path d="M0 290 Q 170 215 340 262 T 640 232 L 640 360 L 0 360 Z" fill="hsl(${h2} 20% 70%)" fill-opacity="0.34"/>`,
    `<path d="M0 322 Q 210 264 420 296 T 640 278 L 640 360 L 0 360 Z" fill="hsl(${hue} 16% 52%)" fill-opacity="0.24"/>`,
    `<rect x="28" y="28" width="584" height="304" rx="12" fill="none" stroke="hsl(${hue} 15% 30%)" stroke-opacity="0.14"/>`,
    `</svg>`,
  ].join("");
}

export function appleMapsLink(query: string): string {
  return `https://maps.apple.com/?q=${encodeURIComponent(query)}`;
}

export function googleDirectionsLink(queries: readonly string[]): string | null {
  if (queries.length < 2 || queries.length > 10) return null;
  const params = new URLSearchParams({
    api: "1",
    origin: queries[0],
    destination: queries[queries.length - 1],
  });
  if (queries.length > 2) params.set("waypoints", queries.slice(1, -1).join("|"));
  return `https://www.google.com/maps/dir/?${params.toString()}`;
}

/**
 * Default zero-egress resolver: resolves `<Image query="..." />` and
 * `<Map ... />` asynchronously in a microtask so streaming tests and offline
 * previews work deterministically without calling arbitrary external hosts.
 */
export async function defaultResolveAsyncSlot(slot: AsyncSlotRef): Promise<AsyncSlotPatch> {
  if (slot.kind === "image") {
    const hue = stableHue(slot.query);
    return {
      slotId: slot.slotId,
      kind: "image",
      status: "ready",
      title: slot.alt || slot.query,
      subtitle: slot.caption,
      accentHue: hue,
      svgMarkup: buildEditorialImageSvg(slot.query, hue),
      attribution: "Alevr Visual Plate",
    };
  }
  const stops =
    slot.stops && slot.stops.length > 0
      ? slot.stops.map((s) => ({
          name: s.name,
          time: s.time,
          note: s.note,
          query: s.query || s.name,
          appleUrl: appleMapsLink(s.query || s.name),
        }))
      : [
          {
            name: slot.query,
            query: slot.query,
            appleUrl: appleMapsLink(slot.query),
          },
        ];
  return {
    slotId: slot.slotId,
    kind: "map",
    status: "ready",
    title: slot.query,
    mapLinks: {
      appleUrl: appleMapsLink(slot.query),
      googleRouteUrl: googleDirectionsLink(stops.map((s) => s.query)),
      stops,
    },
  };
}

/**
 * Stateful per-widget async slot coordinator.
 * Deduplicates by `slotId`, fires resolution immediately as slots stream in,
 * and invokes `onPatch` whenever a slot transitions to `ready` or `error`.
 */
export function createAsyncSlotResolver(fetcher: AsyncSlotFetcher = defaultResolveAsyncSlot) {
  const patches = new Map<string, AsyncSlotPatch>();
  const inflight = new Map<string, Promise<AsyncSlotPatch>>();
  let disposed = false;

  return {
    getSnapshot(): Record<string, AsyncSlotPatch> {
      return Object.fromEntries(patches);
    },
    ensureSlots(slots: readonly AsyncSlotRef[], onPatch?: (patch: AsyncSlotPatch) => void): Promise<AsyncSlotPatch[]> {
      const tasks: Promise<AsyncSlotPatch>[] = [];
      for (const slot of slots) {
        const existing = patches.get(slot.slotId);
        if (existing?.status === "ready") {
          tasks.push(Promise.resolve(existing));
          continue;
        }
        const pending = inflight.get(slot.slotId);
        if (pending) {
          tasks.push(pending);
          continue;
        }
        const initial: AsyncSlotPatch = { slotId: slot.slotId, kind: slot.kind, status: "pending", title: slot.alt ?? slot.query };
        patches.set(slot.slotId, initial);
        const task = Promise.resolve()
          .then(() => fetcher(slot))
          .then(
            (resolved): AsyncSlotPatch => {
              if (!disposed) {
                patches.set(slot.slotId, resolved);
                onPatch?.(resolved);
              }
              inflight.delete(slot.slotId);
              return resolved;
            },
            (): AsyncSlotPatch => {
              const failed: AsyncSlotPatch = { slotId: slot.slotId, kind: slot.kind, status: "error", title: slot.alt ?? slot.query };
              if (!disposed) {
                patches.set(slot.slotId, failed);
                onPatch?.(failed);
              }
              inflight.delete(slot.slotId);
              return failed;
            },
          );
        inflight.set(slot.slotId, task);
        tasks.push(task);
      }
      return Promise.all(tasks);
    },
    dispose() {
      disposed = true;
      inflight.clear();
    },
  };
}
