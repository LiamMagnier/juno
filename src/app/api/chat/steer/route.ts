import { NextResponse } from "next/server";
import { z } from "zod";
import { enqueueMidTurnSteer, MAX_STEER_TEXT_CHARS } from "@/lib/chat/mid-turn-steer";
import { prisma } from "@/lib/prisma";
import { rateLimit } from "@/lib/rate-limit";
import { getCurrentUser } from "@/lib/session";

export const runtime = "nodejs";

const steerBodySchema = z.object({
  conversationId: z.string().trim().min(1).max(120),
  text: z.string().trim().min(1).max(MAX_STEER_TEXT_CHARS),
});

const STEER_RATE_LIMIT = { limit: 60, windowSec: 60 } as const;

export async function POST(req: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const parsed = steerBodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid steer request." }, { status: 400 });
  }

  const allowed = await rateLimit({ key: `chat-steer:${user.id}`, ...STEER_RATE_LIMIT });
  if (!allowed.success) {
    return NextResponse.json({ error: "Too many live follow-ups. Please wait a moment." }, { status: 429 });
  }

  const { conversationId, text } = parsed.data;
  const owned = await prisma.conversation.findFirst({
    where: { id: conversationId, userId: user.id },
    select: { id: true },
  });
  if (!owned) {
    return NextResponse.json({ error: "Conversation not found." }, { status: 404 });
  }

  const result = enqueueMidTurnSteer({ conversationId, userId: user.id, text });
  if (result.accepted) {
    return NextResponse.json({
      ok: true,
      accepted: true,
      mode: "injected" as const,
      queuedCount: result.queuedCount ?? 1,
    });
  }

  // Return 200 with mode="client_queue" when the turn is already finishing or
  // running on another instance so the client smoothly keeps it in the local
  // auto-send queue instead of throwing an error.
  return NextResponse.json({
    ok: true,
    accepted: false,
    mode: "client_queue" as const,
    reason: result.reason,
  });
}
