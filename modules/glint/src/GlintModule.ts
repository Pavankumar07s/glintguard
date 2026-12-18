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
}

export default requireNativeModule<GlintModule>('Glint');
