import "server-only";

import { getMemoryProfile, getSuppressions } from "@/lib/memory";
import type { DurableMemoryInput } from "../compactor";

export interface LoadDurableMemoryInput {
  userId: string;
  projectId?: string | null;
  query?: string;
  conversationProvider?: string | null;
}

/**
 * Loads user-scoped durable memory + active suppressions from `src/lib/memory.ts`
 * (which queries strictly via ownership-guarded `prisma`) for `ContextCompactor`.
 */
export async function loadDurableMemoryForHarness(
  input: LoadDurableMemoryInput,
): Promise<DurableMemoryInput> {
  const [profile, suppressions] = await Promise.all([
    getMemoryProfile(input.userId, {
      projectId: input.projectId ?? null,
      query: input.query,
      conversationProvider: input.conversationProvider ?? null,
    }),
    getSuppressions(input.userId),
  ]);

  return {
    summary: profile.summary ?? null,
    facts: profile.used.map((m) => m.content),
    suppressions,
  };
}
