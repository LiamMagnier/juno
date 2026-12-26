import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import { WebSocketServer, type WebSocket as WsSocket } from "ws";
import { GeminiLiveInteractionsSession } from "../src/providers/gemini-live-interactions.js";
import { GEMINI_DELEGATE_FUNCTION } from "../src/providers/gemini-delegate.js";
import { ALLOWED_VOICE_MODELS, PROVIDERS } from "../src/providers/registry.js";
import type { ProviderEvents, VoiceSessionSeed } from "../src/providers/types.js";

const seed: VoiceSessionSeed = { instructions: "Be concise.", transcript: [] };

interface Recorded {
  audio: { pcm: Buffer; rate: number }[];
  transcripts: { role: string; text: string; final: boolean }[];
  turns: string[];
  errors: string[];
  closed: string[];
}

function recorder(onToolCall?: ProviderEvents["onToolCall"]): { events: ProviderEvents; recorded: Recorded } {
  const recorded: Recorded = { audio: [], transcripts: [], turns: [], errors: [], closed: [] };
  return {
    recorded,
    events: {
      onAudio: (pcm, rate) => recorded.audio.push({ pcm, rate }),
      onTranscript: (t) => recorded.transcripts.push({ role: t.role, text: t.text, final: t.final }),
      onTurn: (phase) => recorded.turns.push(phase),
      onUserSpeechStart: () => recorded.turns.push("user-start"),
      onInterrupted: () => recorded.turns.push("interrupted"),
      onUsage: () => {},
      onError: (m) => recorded.errors.push(m),
      onClosed: (reason) => recorded.closed.push(reason),
      ...(onToolCall ? { onToolCall } : {}),
    },
  };
}

test("gemini-live-duplex-1 uses v1beta Live Interactions REST + WS, lowercase thinking_level, array speech_config, audio/video/tools and reconnection", async () => {
  const restRequests: { url: string; headers: Record<string, string | string[] | undefined>; body: Record<string, unknown> }[] = [];
  const rest = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      const body = JSON.parse(raw) as Record<string, unknown>;
      restRequests.push({ url: req.url ?? "", headers: req.headers, body });
      res.setHeader("content-type", "application/json");
      if (req.url === "/v1beta/interactions") {
        res.end(JSON.stringify({ id: "interactions/duplex-test-1" }));
      } else {
        res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: "Sunny and 72 degrees." }] } }] }));
      }
    });
  });
  await new Promise<void>((resolve) => rest.listen(0, "127.0.0.1", resolve));
  const restPort = (rest.address() as { port: number }).port;

  const wsFrames: Record<string, unknown>[] = [];
  const wsHeaders: Record<string, string | string[] | undefined>[] = [];
  const sockets: WsSocket[] = [];
  let fnResultResolve: ((frame: Record<string, unknown>) => void) | null = null;
  const fnResultPromise = new Promise<Record<string, unknown>>((resolve) => (fnResultResolve = resolve));
  let reconnectResolve: (() => void) | null = null;
  const reconnectPromise = new Promise<void>((resolve) => (reconnectResolve = resolve));

  const wsServer = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await new Promise<void>((resolve) => wsServer.once("listening", resolve));
  const wsPort = (wsServer.address() as { port: number }).port;
  wsServer.on("connection", (socket, request) => {
    sockets.push(socket);
    wsHeaders.push(request.headers);
    socket.on("message", (raw: Buffer) => {
      const msg = JSON.parse(raw.toString()) as Record<string, unknown>;
      wsFrames.push(msg);
      if (msg.event_type === "interaction.connect") {
        socket.send(JSON.stringify({ event_type: "interaction.connected" }));
        if (sockets.length === 2) reconnectResolve?.();
      }
      if (msg.event_type === "function_result") {
        fnResultResolve?.(msg);
      }
    });
  });

  const previous = {
    rest: process.env.RELAY_GEMINI_REST_URL,
    ws: process.env.RELAY_GEMINI_INTERACTIONS_WS_URL,
    key: process.env.GEMINI_LIVE_API_KEY,
  };
  process.env.RELAY_GEMINI_REST_URL = `http://127.0.0.1:${restPort}`;
  process.env.RELAY_GEMINI_INTERACTIONS_WS_URL = `ws://127.0.0.1:${wsPort}`;
  process.env.GEMINI_LIVE_API_KEY = "AIzaDuplexKey";

  try {
    const session = PROVIDERS.gemini.create({ thinking: false, effort: "medium", model: "gemini-live-duplex-1" });
    assert.ok(session instanceof GeminiLiveInteractionsSession);
    const { events, recorded } = recorder();
    await session.connect(seed, events);

    // Verify POST /v1beta/interactions shape matches Google Live Interactions spec.
    assert.equal(restRequests.length, 1);
    assert.equal(restRequests[0].url, "/v1beta/interactions");
    assert.equal(restRequests[0].headers["x-goog-api-key"], "AIzaDuplexKey");
    assert.equal(restRequests[0].body.model, "gemini-live-duplex-1");
    assert.equal(restRequests[0].body.store, false);
    const genCfg = restRequests[0].body.generation_config as Record<string, unknown>;
    assert.equal(genCfg.thinking_level, "medium", "Live Interactions uses lowercase thinking_level");
    assert.deepEqual(genCfg.speech_config, [{ voice: "Fola", language: "en-US" }]);

    // Verify WS upgrade auth header and interaction.connect event.
    assert.equal(wsHeaders[0]["x-goog-api-key"], "AIzaDuplexKey");
    assert.deepEqual(wsFrames[0], { event_type: "interaction.connect", interaction_id: "interactions/duplex-test-1" });
    assert.equal(session.established?.().model, "gemini-live-duplex-1");

    // Stream 16 kHz PCM + JPEG frame.
    session.sendAudio(Buffer.alloc(320, 1));
    session.sendVideoFrame(Buffer.from([0xff, 0xd8, 0xff]));
    await new Promise((r) => setTimeout(r, 40));
    assert.ok(wsFrames.some((f) => f.event_type === "input.audio.append"));
    assert.ok(wsFrames.some((f) => f.event_type === "input.video.append" && f.mime_type === "image/jpeg"));

    // Receive leading zero chunk (dropped), real 24 kHz audio, and transcripts.
    const sock = sockets[0];
    sock.send(JSON.stringify({ event_type: "output.audio.append", data: Buffer.alloc(4).toString("base64") }));
    sock.send(JSON.stringify({ event_type: "output.audio.append", data: Buffer.alloc(480, 7).toString("base64") }));
    sock.send(JSON.stringify({ event_type: "output.transcript.delta", transcript_id: "t1", source: "model", text: "Hello there" }));
    sock.send(JSON.stringify({ event_type: "output.transcript.stop", transcript_id: "t1", source: "model", text: "" }));
    sock.send(JSON.stringify({ event_type: "output.audio.stop" }));
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(recorded.audio.length, 1, "leading 4-byte zero chunk must be filtered");
    assert.equal(recorded.audio[0].rate, 24000);
    assert.deepEqual(recorded.turns, ["start", "end"]);
    assert.deepEqual(recorded.transcripts, [
      { role: "assistant", text: "Hello there", final: false },
      { role: "assistant", text: "", final: true },
    ]);

    // Function call -> Gemini Helium delegate -> function_result.
    sock.send(
      JSON.stringify({
        event_type: "function_call",
        call_id: "fc-duplex-1",
        name: GEMINI_DELEGATE_FUNCTION,
        arguments: { question: "What is the weather?" },
      })
    );
    const fnResult = await fnResultPromise;
    assert.deepEqual(fnResult, {
      event_type: "function_result",
      call_id: "fc-duplex-1",
      name: GEMINI_DELEGATE_FUNCTION,
      is_error: false,
      result: { answer: "Sunny and 72 degrees." },
    });

    // Reconnection preserves interaction_id cleanly.
    sock.send(JSON.stringify({ event_type: "interaction.requires_reconnection" }));
    await reconnectPromise;
    assert.equal(sockets.length, 2, "must reconnect to the same interaction id");
    assert.ok(
      wsFrames.filter((f) => f.event_type === "interaction.connect" && f.interaction_id === "interactions/duplex-test-1")
        .length === 2
    );

    await session.close();
  } finally {
    if (previous.rest === undefined) delete process.env.RELAY_GEMINI_REST_URL;
    else process.env.RELAY_GEMINI_REST_URL = previous.rest;
    if (previous.ws === undefined) delete process.env.RELAY_GEMINI_INTERACTIONS_WS_URL;
    else process.env.RELAY_GEMINI_INTERACTIONS_WS_URL = previous.ws;
    if (previous.key === undefined) delete process.env.GEMINI_LIVE_API_KEY;
    else process.env.GEMINI_LIVE_API_KEY = previous.key;
    await new Promise<void>((resolve) => wsServer.close(() => resolve()));
    await new Promise<void>((resolve) => rest.close(() => resolve()));
  }
});

test("gemini-live-duplex-1 gracefully falls back to gemini-live-1 on BidiGenerateContent if POST /v1beta/interactions returns 404", async () => {
  const rest = createServer((_req, res) => {
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: { message: "Interactions endpoint not enabled" } }));
  });
  await new Promise<void>((resolve) => rest.listen(0, "127.0.0.1", resolve));
  const restPort = (rest.address() as { port: number }).port;

  const bidiFrames: Record<string, unknown>[] = [];
  const bidiServer = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await new Promise<void>((resolve) => bidiServer.once("listening", resolve));
  const bidiPort = (bidiServer.address() as { port: number }).port;
  bidiServer.on("connection", (socket) => {
    socket.once("message", (raw: Buffer) => {
      bidiFrames.push(JSON.parse(raw.toString()) as Record<string, unknown>);
      socket.send(JSON.stringify({ setupComplete: {} }));
    });
  });

  const previous = {
    rest: process.env.RELAY_GEMINI_REST_URL,
    live: process.env.RELAY_GEMINI_LIVE_URL,
    key: process.env.GEMINI_LIVE_API_KEY,
  };
  process.env.RELAY_GEMINI_REST_URL = `http://127.0.0.1:${restPort}`;
  process.env.RELAY_GEMINI_LIVE_URL = `ws://127.0.0.1:${bidiPort}`;
  process.env.GEMINI_LIVE_API_KEY = "AIzaFallbackKey";

  try {
    const session = new GeminiLiveInteractionsSession({ effort: "high", model: "gemini-live-duplex-1" });
    await session.connect(seed, recorder().events);

    const setup = (bidiFrames[0] as { setup: Record<string, unknown> }).setup;
    assert.equal(setup.model, "models/gemini-live-1");
    assert.deepEqual((setup.generationConfig as Record<string, unknown>).thinkingConfig, { thinkingLevel: "HIGH" });

    const established = session.established();
    assert.equal(established.model, "gemini-live-1");
    assert.match(established.notice ?? "", /Gemini Live 1 Duplex is unavailable/);
    await session.close();
  } finally {
    if (previous.rest === undefined) delete process.env.RELAY_GEMINI_REST_URL;
    else process.env.RELAY_GEMINI_REST_URL = previous.rest;
    if (previous.live === undefined) delete process.env.RELAY_GEMINI_LIVE_URL;
    else process.env.RELAY_GEMINI_LIVE_URL = previous.live;
    if (previous.key === undefined) delete process.env.GEMINI_LIVE_API_KEY;
    else process.env.GEMINI_LIVE_API_KEY = previous.key;
    await new Promise<void>((resolve) => bidiServer.close(() => resolve()));
    await new Promise<void>((resolve) => rest.close(() => resolve()));
  }
});

test("ALLOWED_VOICE_MODELS only exposes the curated working conversational voice models", () => {
  assert.deepEqual(ALLOWED_VOICE_MODELS, {
    gemini: ["gemini-live-1", "gemini-live-duplex-1"],
    openai: ["gpt-live-1.2"],
    xai: ["grok-voice-3.0"],
    qwen: ["qwen3.5-omni-flash-realtime"],
    minimax: ["MiniMax-M4"],
  });
});
