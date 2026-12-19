import { NativeModule, requireNativeModule } from 'expo';

import {
  AiBackend,
  AiBudget,
  AiGenerateRequest,
  AiGenerateResult,
  AiModelId,
  AiStatus,
  AnalysisResult,
  CameraProbeResult,
  GlintModuleEvents,
  NetworkScanResult,
} from './Glint.types';

declare class GlintModule extends NativeModule<GlintModuleEvents> {
  probeCameras(): Promise<CameraProbeResult>;
  analyzeScan(scanId: string, options: { sensitivity: 'low' | 'standard' | 'high' }): Promise<AnalysisResult>;
  getPref(key: string): string | null;
  setPref(key: string, value: string): void;
  saveEvidence(name: string, dataUri: string): string;
  deleteAllData(): boolean;
  scanNetwork(): Promise<NetworkScanResult>;
  listSavedScans(): string[];
  startOrientation(): { available: boolean; absolute: boolean; epoch: number };
  stopOrientation(): void;
  analyzeSavedScan(id: string, options: { sensitivity: 'low' | 'standard' | 'high' }): Promise<AnalysisResult>;
  analyzeFolder(path: string): Promise<Omit<AnalysisResult, 'overview' | 'overviewUnlit'>>;
  scansDir(): string;
  listSynth(): string[];
  writeLabel(scanId: string, json: string): boolean;
  dropScan(id: string): void;
  dropAllScans(): void;

  // ---- On-device LLM (docs/LLM_SPEC.md §3.5/§4.1 + docs/LLM_CRITIQUE.md). Errors reject with AiErrorCode. ----
  aiStatus(): AiStatus;
  /** sourceUrl null = pinned Hugging Face URL; debug builds may pass http://127.0.0.1:8765/<file> */
  aiDownload(modelId: AiModelId, sourceUrl: string | null): Promise<{ path: string; bytes: number }>;
  aiCancelDownload(): void;
  aiDelete(modelId: AiModelId): Promise<boolean>;
  aiLoad(modelId: AiModelId, preferGpu: boolean): Promise<{ backend: AiBackend; loadMs: number }>;
  aiGenerate(req: AiGenerateRequest): Promise<AiGenerateResult>;
  /** null = whatever is running; also cancels a request that is queued or still loading */
  aiCancel(requestId: string | null): void;
  aiUnload(reason: string): Promise<void>;
  aiBudget(): AiBudget;
  aiTrace(step: string, data: string): void;

  // ---- Lights-off test (docs/DARK_TRIGGER.md §5) ----
  /** SystemClock.elapsedRealtimeNanos() / 1e6: the clock every Dark Trigger timestamp uses */
  clockMs(): number;
  /** window brightness 0..1 (null = system default), and keep the screen on */
  darkWindow(brightness: number | null, keepOn: boolean): void;
  /** one logcat line under GLINT_DARK */
  darkLog(line: string): void;
  /** P1: dev trace export (files/dark/<name>.json), returns the path */
  writeDarkTrace(name: string, json: string): string;

  // ---- Two-light lens test (docs/TWO_LIGHT.md §5) ----
  /** one logcat line (or numbered parts) under GLINT_2L */
  twoLightTrace(json: string): void;
}

export default requireNativeModule<GlintModule>('Glint');
