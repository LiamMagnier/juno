import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import { MinimaxComposedSession, MINIMAX_VOICE_LLM_MODEL } from "../src/providers/minimax-composed.js";
import type { ProviderEvents } from "../src/providers/types.js";

test("MinimaxComposedSession defaults to MiniMax-M4 and sends MiniMax-M4 to /chat/completions", async () => {
  const previousModel = process.env.RELAY_MINIMAX_MODEL;
  const previousBase = process.env.MINIMAX_BASE_URL;
  const previousKey = process.env.MINIMAX_API_KEY;
  delete process.env.RELAY_MINIMAX_MODEL;

  const bodies: Record<string, unknown>[] = [];
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      bodies.push(JSON.parse(raw) as Record<string, unknown>);
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end('data: {"choices":[{"delta":{"content":"Hi there."}}]}\n\ndata: [DONE]\n\n');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;

  process.env.MINIMAX_BASE_URL = `http://127.0.0.1:${port}/v1`;
  process.env.MINIMAX_API_KEY = "mm-test-key";

  try {
    const session = new MinimaxComposedSession();
    assert.equal(MINIMAX_VOICE_LLM_MODEL, "MiniMax-M4");
    assert.equal(session.established().model, "MiniMax-M4");

    const transcripts: Array<{ role: string; text: string; final: boolean }> = [];
    const events: ProviderEvents = {
      onAudio: () => {},
      onTranscript: (t) => transcripts.push({ role: t.role, text: t.text, final: t.final }),
      onTurn: () => {},
      onUserSpeechStart: () => {},
      onInterrupted: () => {},
      onUsage: () => {},
      onError: () => {},
      onClosed: () => {},
    };
    // Exercise runLlmTurn without dialing the external MiniMax TTS host.
    (session as unknown as { events: ProviderEvents; openTts: () => Promise<void> }).events = events;
    (session as unknown as { openTts: () => Promise<void> }).openTts = async () => {};
    session.sendText("Hello");
    await new Promise((r) => setTimeout(r, 80));

    assert.equal(bodies.length, 1);
    assert.equal(bodies[0].model, "MiniMax-M4");
    assert.ok(transcripts.some((t) => t.role === "assistant" && t.text === "Hi there." && t.final));
    await session.close();
  } finally {
    if (previousModel === undefined) delete process.env.RELAY_MINIMAX_MODEL;
    else process.env.RELAY_MINIMAX_MODEL = previousModel;
    if (previousBase === undefined) delete process.env.MINIMAX_BASE_URL;
    else process.env.MINIMAX_BASE_URL = previousBase;
    if (previousKey === undefined) delete process.env.MINIMAX_API_KEY;
    else process.env.MINIMAX_API_KEY = previousKey;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
