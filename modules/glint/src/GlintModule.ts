import { NativeModule, requireNativeModule } from 'expo';

import { AnalysisResult, CameraProbeResult, GlintModuleEvents } from './Glint.types';

declare class GlintModule extends NativeModule<GlintModuleEvents> {
  probeCameras(): Promise<CameraProbeResult>;
  analyzeScan(scanId: string): Promise<AnalysisResult>;
  analyzeFolder(path: string): Promise<Omit<AnalysisResult, 'overview' | 'overviewUnlit'>>;
  scansDir(): string;
  listSynth(): string[];
  writeLabel(scanId: string, json: string): boolean;
  dropScan(id: string): void;
  dropAllScans(): void;
}

export default requireNativeModule<GlintModule>('Glint');
