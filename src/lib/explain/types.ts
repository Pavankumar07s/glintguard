// Shared types for on-device LLM explanations (docs/LLM_SPEC.md §4.1, amended by docs/LLM_CRITIQUE.md).
// Type-only imports, so Node can load this file through type stripping. Frozen after WP0.
import type { AiModelId, Spot } from '@glint';

export type ExplainTask = 'spot' | 'room' | 'wifi' | 'report';
/** Code-built facts. The model only rewrites `lines` into prose; `next` and the band always come from code. */
export type Facts = {
  task: ExplainTask; lines: string[]; next: string; allowed: Set<string>; labels: string[];
  band?: 'look_closer' | 'uncertain'; min: number; max: number;
  /**
   * The template's caveat sentence. validate() puts it back when the model's text has no hedge (every task).
   * `strict`: nothing lens-like was found, so the hedge must say the check can miss a camera.
   */
  caveat?: { text: string; strict: boolean };
};
/** A deterministic template text plus the facts it was built from. */
export type Explained = { text: string; facts: Facts };
export type Verdict = { ok: true; text: string; repairs: string[] } | { ok: false; reason: string };
export type SpotLike = {
  id: number; band: 'look_closer' | 'uncertain'; reasons: string[]; features: Spot['features'];
  relBearing?: number; elevation?: number; windows?: number;
};
export type SpotContext = { source: 'object' | 'room'; objectName?: string; index: number };
export type WifiContext = { role: 'client' | 'hotspot'; isolated: boolean };
export type ReportInput = {
  objects: { name: string; flagged: number; uncertain: number }[];
  room: { coveredDeg: number; look: number } | null;
  wifi: { devices: number; review: number } | null;
  notChecked: string;
};
export type ExplainSource = 'template' | 'draft' | 'model';
export type ExplainStatus =
  | 'off' | 'unsupported' | 'no-model' | 'downloading' | 'skipped' | 'queued' | 'loading' | 'writing'
  | 'done' | 'cached' | 'fallback' | 'paused' | 'error';
/** `template` is always the deterministic text (exports use it while `source` is 'draft'). */
export type ExplainState = {
  text: string; template: string; source: ExplainSource; status: ExplainStatus;
  modelName: string | null; modelId: AiModelId | null; detail: string | null; errorCode: string | null;
};
