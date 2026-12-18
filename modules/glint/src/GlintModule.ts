import { NativeModule, requireNativeModule } from 'expo';

import { AnalysisResult, CameraProbeResult, GlintModuleEvents, NetworkScanResult } from './Glint.types';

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
}

export default requireNativeModule<GlintModule>('Glint');
