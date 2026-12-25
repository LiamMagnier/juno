import { NextResponse } from "next/server";

import { rateLimit } from "@/lib/rate-limit";
import { getCurrentUser } from "@/lib/session";
import { loadOpenRouterPickerModelsWithFallback } from "@/lib/model-registry/service";
import type { ProviderModel } from "@/lib/code-v2/contracts";

export const runtime = "nodejs";

const TTL_MS = 10 * 60_000;
let cache: { at: number; models: ProviderModel[]; snapshotVersion: string | null } | null = null;

/**
 * The models a BYOK-only lab offers the picker (today: OpenRouter). Backed by
 * the shared model registry OpenRouter adapter with L1 memory + L2 disk cache
 * fallback so transient OpenRouter outages degrade gracefully instead of
 * failing cold after a process restart.
 */
export async function GET(_req: Request, ctx: { params: Promise<{ provider: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { provider } = await ctx.params;
  if (provider !== "openrouter") {
    return NextResponse.json({ error: "This lab's models come from the Alevr catalogue." }, { status: 400 });
  }
  const limit = await rateLimit({ key: `provider-keys:models:${user.id}`, limit: 60, windowSec: 600 });
  if (!limit.success) return NextResponse.json({ error: "Too many requests. Try again shortly." }, { status: 429 });

  if (!cache || Date.now() - cache.at > TTL_MS) {
    const loaded = await loadOpenRouterPickerModelsWithFallback();
    if (loaded.models.length > 0) {
      cache = { at: Date.now(), models: loaded.models, snapshotVersion: loaded.snapshotVersion };
    } else if (!cache) {
      return NextResponse.json({ error: "OpenRouter's model list could not be reached." }, { status: 502 });
    }
  }

  return NextResponse.json(
    { models: cache.models, snapshotVersion: cache.snapshotVersion },
    { headers: { "Cache-Control": "private, max-age=300" } },
  );
}
