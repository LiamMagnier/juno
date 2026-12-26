import assert from "node:assert/strict";
import test from "node:test";
import {
  CALL_VOICE_MODELS,
  DEFAULT_VOICE_MODEL,
  DEFAULT_VOICE_REASONING_EFFORT,
  parseVoiceReasoningEffort,
  VOICE_CATALOG,
  VOICE_GEMINI_DELEGATE_MODEL,
  VOICE_OPENAI_DELEGATE_MODEL,
  VOICE_PROVIDER_MODELS,
  VOICE_REASONING_EFFORT_LABELS,
  VOICE_REASONING_EFFORTS,
  voiceEffortPlan,
  voiceModelLabel,
  voiceProviderForModel,
} from "../src/lib/voice-relay-protocol";
import { UI_PREF_DEFAULTS } from "../src/lib/ui-prefs";

test("each voice provider names its current working live model and keeps legacy labels readable", () => {
  assert.equal(VOICE_PROVIDER_MODELS.openai, "gpt-live-1.2");
  assert.equal(VOICE_PROVIDER_MODELS.gemini, "gemini-live-1");
  assert.equal(VOICE_PROVIDER_MODELS.qwen, "qwen3.5-omni-flash-realtime");
  assert.equal(VOICE_PROVIDER_MODELS.minimax, "MiniMax-M4");
  assert.equal(VOICE_PROVIDER_MODELS.xai, "grok-voice-3.0");
  assert.equal(DEFAULT_VOICE_MODEL, "gemini-live-1");
  assert.equal(UI_PREF_DEFAULTS.voiceModel, "gemini-live-1");

  assert.equal(voiceModelLabel("gpt-live-1.2"), "GPT-Live 1.2");
  assert.equal(voiceModelLabel("gpt-live-1"), "GPT-Live 1");
  assert.equal(voiceModelLabel("gpt-realtime-2.1"), "GPT-Realtime 2.1");
  assert.equal(voiceModelLabel(VOICE_PROVIDER_MODELS.gemini), "Gemini Live 1");
  assert.equal(voiceModelLabel("gemini-live-duplex-1"), "Gemini Live 1 Duplex");
  assert.equal(voiceModelLabel(VOICE_OPENAI_DELEGATE_MODEL), "GPT-6.2 Sol");
  assert.equal(voiceModelLabel(VOICE_GEMINI_DELEGATE_MODEL), "Gemini Helium");
  assert.equal(voiceModelLabel("qwen3.5-omni-flash-realtime"), "Qwen Omni Realtime");
  assert.equal(voiceModelLabel("MiniMax-M4"), "MiniMax M4");
  assert.equal(voiceModelLabel("grok-voice-3.0"), "Grok Voice 3.0");
  // Historical/retired labels stay readable for past transcripts and receipts.
  assert.equal(voiceModelLabel("gemini-4-live"), "Gemini 4 Live");
  assert.equal(voiceModelLabel("gemini-4-live-translate"), "Gemini 4 Live Translate");
  assert.equal(voiceModelLabel("gemini-transcribe-live-1"), "Gemini Transcribe Live 1");
  assert.equal(voiceModelLabel("qwen3.8-omni-flash"), "Qwen3.8 Omni Flash");
  assert.equal(voiceModelLabel("gemini-3.8-live"), "Gemini 3.8 Live");
  assert.equal(voiceModelLabel("gemini-3.8-live-extended-thinking"), "Gemini 3.8 Live Thinking");
  assert.equal(voiceModelLabel("MiniMax-M2.7-highspeed"), "MiniMax M2.7");
  // An id nobody has named (an env pin) is shown as itself, never guessed at.
  assert.equal(voiceModelLabel("gpt-live-2-preview"), "gpt-live-2-preview");
  assert.equal(voiceModelLabel(null), null);
});

test("VOICE_CATALOG and CALL_VOICE_MODELS expose only the curated working conversational voice models", () => {
  const ids = VOICE_CATALOG.map((m) => m.id);
  assert.deepEqual(ids, [
    "gemini-live-1",
    "gemini-live-duplex-1",
    "gpt-live-1.2",
    "grok-voice-3.0",
    "qwen3.5-omni-flash-realtime",
    "MiniMax-M4",
  ]);
  assert.deepEqual(
    CALL_VOICE_MODELS.map((m) => m.id),
    ids,
    "every model in the curated catalog is selectable for live voice calls"
  );
  for (const retired of [
    "gemini-4-live",
    "gemini-4-live-translate",
    "gemini-transcribe-live-1",
    "gpt-live-1",
    "gpt-realtime-2.1",
    "qwen3.8-omni-flash",
  ]) {
    assert.ok(!ids.includes(retired), `${retired} must not clutter VOICE_CATALOG`);
  }
  assert.equal(voiceProviderForModel("gemini-live-duplex-1"), "gemini");
  assert.equal(voiceProviderForModel("gpt-live-1.2"), "openai");
  assert.equal(voiceProviderForModel("qwen3.5-omni-flash-realtime"), "qwen");
  assert.equal(voiceProviderForModel("MiniMax-M4"), "minimax");
});

test("the voice effort ladder is GPT-6.2 Sol's, defaulting to high, in the composer's words", () => {
  assert.deepEqual(VOICE_REASONING_EFFORTS, ["low", "medium", "high", "xhigh"]);
  assert.equal(DEFAULT_VOICE_REASONING_EFFORT, "high");
  assert.equal(UI_PREF_DEFAULTS.voiceEffort, "high");
  assert.equal(VOICE_REASONING_EFFORT_LABELS.xhigh, "Extra high");
  assert.equal(parseVoiceReasoningEffort("xhigh"), "xhigh");
  assert.equal(parseVoiceReasoningEffort("none"), null);
  assert.equal(parseVoiceReasoningEffort("max"), null);
});

test("one dial per provider: Gemini's rung picks the Live model and Helium delegate level", () => {
  assert.deepEqual(voiceEffortPlan("gemini", "low"), {
    voiceModel: "gemini-live-1",
    delegateModel: "gemini-helium",
    delegateEffort: "low",
  });
  assert.deepEqual(voiceEffortPlan("gemini", "high", "gemini-live-duplex-1"), {
    voiceModel: "gemini-live-duplex-1",
    delegateModel: "gemini-helium",
    delegateEffort: "high",
  });
  for (const rung of ["medium", "high"] as const) {
    assert.deepEqual(voiceEffortPlan("gemini", rung), {
      voiceModel: "gemini-live-1",
      delegateModel: "gemini-helium",
      delegateEffort: rung,
    });
  }
  assert.equal(voiceEffortPlan("openai", "xhigh")?.delegateEffort, "xhigh");
  assert.equal(voiceEffortPlan("openai", "high")?.voiceModel, "gpt-live-1.2");
  assert.equal(voiceEffortPlan("qwen", "low"), null);
  assert.equal(UI_PREF_DEFAULTS.voiceGeminiEffort, "low");
});
