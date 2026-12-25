import { notFound } from "next/navigation";
import { PageRoot } from "@/components/app/page-root";
import {
  Phase1StatesClient,
  type Phase1SidebarModeKey,
  type Phase1StateKey,
} from "./phase1-states-client";

const STATES: readonly Phase1StateKey[] = ["empty", "streaming", "error", "active-sandbox"];
const MODES: readonly Phase1SidebarModeKey[] = ["normal", "compact", "focus"];

function asState(raw: string | string[] | undefined): Phase1StateKey {
  const v = Array.isArray(raw) ? raw[0] : raw;
  return STATES.includes(v as Phase1StateKey) ? (v as Phase1StateKey) : "empty";
}

function asMode(raw: string | string[] | undefined, fallback: Phase1SidebarModeKey): Phase1SidebarModeKey {
  const v = Array.isArray(raw) ? raw[0] : raw;
  return MODES.includes(v as Phase1SidebarModeKey) ? (v as Phase1SidebarModeKey) : fallback;
}

/**
 * Deterministic Phase 1 visual non-regression fixture.
 *
 * Renders the 4 required design states (`empty`, `streaming`, `error`,
 * `active-sandbox`) across the 3 adaptive sidebar modes (`normal`, `compact`,
 * `focus`), the unified home composer action bar, the 5-rung surface scale,
 * directional ambient glow, tactile micro-noise, model compatibility badges,
 * and Orbit sandbox status badges without requiring external API keys or DB.
 */
export default async function Phase1StatesDevPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (process.env.NODE_ENV === "production" && process.env.ALEVR_QA_RUNNER !== "1") {
    notFound();
  }
  const params = await searchParams;
  const state = asState(params.state);
  const defaultMode: Phase1SidebarModeKey = state === "active-sandbox" ? "focus" : "normal";
  const mode = asMode(params.mode, defaultMode);
  const disabled = params.disabled === "1";

  return (
    <PageRoot>
      <Phase1StatesClient state={state} mode={mode} disabled={disabled} />
    </PageRoot>
  );
}
