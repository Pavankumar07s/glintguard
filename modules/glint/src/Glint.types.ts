import type { StyleProp, ViewStyle } from 'react-native';

export type NetProgress = { step: 'discover' | 'sweep' | 'probe'; message: string; done?: number; total?: number };
export type GlintModuleEvents = {
  onNetProgress: (p: NetProgress) => void;
  onOrientation: (o: { bearing: number; elevation: number; matrix: number[] }) => void;
  onAiState: (e: AiStateEvent) => void;
  onAiToken: (e: AiTokenEvent) => void;
  onAiDownload: (e: AiDownloadEvent) => void;
};
export type NetDevice = {
  ip: string; name: string; category: 'review' | 'unknown' | 'ordinary'; score: number;
  reasons: string[]; ports: number[]; details: Record<string, string>; kind: string;
};
export type NetworkScanResult =
  | { ok: false; reason: string }
  | { ok: true; network: { iface: string; ip: string; prefix: number; role: 'client' | 'hotspot'; subnet: string };
      devices: NetDevice[]; isolated: boolean; durationMs: number };

export type CameraInfo = {
  id: string;
  parentId?: string;
  facing: 'back' | 'front' | 'external';
  hardwareLevel?: string;
  capabilities: string[];
  aeLockAvailable?: boolean;
  awbLockAvailable?: boolean;
  flashAvailable?: boolean;
  isoRange?: [number, number];
  exposureNsRange?: [number, number];
  focalLengthsMm?: number[];
  apertures?: number[];
  pixelArray?: string;
  yuvSizes?: string[];
  fpsRanges?: string[];
  afModes?: number[];
  minFocusDistance?: number;
  maxDigitalZoom?: number;
  zoomRatioRange?: [number, number];
  physicalIds?: string[];
  torchStrengthMax?: number;
  torchStrengthDefault?: number;
  error?: string;
  [key: string]: unknown;
};

export type CameraProbeResult = {
  device: Record<string, string | number>;
  sensors: Record<string, boolean>;
  cameras: CameraInfo[];
  physicalCameras: CameraInfo[];
};

export type ScanOptions = {
  views?: number;
  stepDeg?: number;
  runLength?: number;
  dropFirst?: number;
  evBias?: number;
  maxSeconds?: number;
  stableRadPerSec?: number;
  export?: boolean;
  diagnostic?: boolean;
  zoomRatio?: number;
  /** room scan: turn in place, the whole room is mapped */
  room?: boolean;
  sensitivity?: 'low' | 'standard' | 'high';
};

/** [n] stays the same for a glow while it is tracked; [misses] > 0: not seen in the latest frames (fading). */
export type IrMark = { id: number; n: number; x: number; y: number; r: number; strength: number; tint: 'purple' | 'white'; cluster: number; misses: number };

export type CameraState = 'ready' | 'metering' | 'scanning' | 'cancelled' | 'analysing';
export type StateEvent = { state: CameraState; message: string };
export type ProgressEvent = {
  views?: number;
  target?: number;
  degrees?: number;
  stepDeg?: number;
  steady?: boolean;
  hint?: string;
  warning?: string;
  roomLook?: number;
  /** Infrared screen: live IR-LED marks, normalised to the upright preview frame */
  ir?: IrMark[];
  irMean?: number;
  /** Find it: where the saved spot crop matched in the preview (normalised, upright), or null */
  lock?: { x: number; y: number; score: number; margin: number; scale: number } | null;
  lockMs?: number;
  frameW?: number;
  frameH?: number;
  /** two-light test progress (docs/TWO_LIGHT.md §4) */
  twoLight?: TwoLightProgress;
};
export type ViewCapturedEvent = { index: number; count: number; target: number; coveredDeg?: number; relBearing?: number; bin?: number };
export type DiagnosticFrame = { i: number; phase: number; flash: number; luma: number; lit: boolean | null };
export type ScanCompleteEvent = {
  scanId: string;
  views: number;
  reason: 'done' | 'timeout' | 'user';
  exportedTo?: string | null;
  torchLag: number;
  exposureNs: number;
  iso: number;
  manualSensor: boolean;
  frames: number;
  diagnostics?: DiagnosticFrame[] | null;
  room?: boolean;
  roomResult?: RoomResult;
};

export type RoomSpot = {
  id: number;
  bearing: number; // absolute, degrees from north
  relBearing: number; // relative to where the sweep started, -180..180 (right = positive)
  elevation: number; // degrees above the horizon
  score: number;
  band: 'look_closer' | 'uncertain';
  windows: number;
  lookWindows: number;
  features: Spot['features'];
  reasons: string[];
  cropLit: string | null;
  cropUnlit: string | null;
  /** glint position inside cropLit (px) */
  cropGx?: number;
  cropGy?: number;
};
export type RoomResult = {
  spots: RoomSpot[];
  flaggedCount: number;
  uncertainCount: number;
  views: number;
  windows: number;
  coveredDeg: number;
  coverage: boolean[]; // 36 bins of 10 degrees, relative to the start direction
  startBearing: number;
  absoluteBearing?: boolean; // bearings tied to north
  epoch?: number; // orientation session the bearings belong to
  focalPx?: number;
  frameW?: number;
  frameH?: number;
  error?: string | null;
};

// ---- Lights-off test / Dark Trigger (docs/DARK_TRIGGER.md §5) ----

/** [x, y, strength, strong (1 = peak>=150 & contrast>=70), white (1) | purple (0)]; x,y upright 0..1 (front mirrored) */
export type DarkDet = [number, number, number, 0 | 1, 0 | 1];
/** one analysed camera frame; t = ms on the elapsedRealtime clock */
/** ex: 1 = exposure moved > 2% from the locked value on this frame (not judged), per review 8 */
export type DarkSample = { t: number; mean: number; gyro: number; ex: 0 | 1; d: DarkDet[] };
export type DarkLux = { t: number; lux: number }; // P1
export type DarkStopReason = 'user' | 'closed' | 'error' | 'background';
export type DarkEvent =
  | { kind: 'ready'; t: number; facing: 'back' | 'front'; exposure: 'manual' | 'ae-lock'; exposureNs: number; iso: number;
      tsSource: 'realtime' | 'estimated'; perFrame: boolean; torch: boolean; als: boolean }
  | { kind: 'samples'; s: DarkSample[] }
  | { kind: 'lux'; s: DarkLux[] } // P1
  | { kind: 'torch'; on: boolean; t: number; flashState: number }
  | { kind: 'screen'; on: boolean; t: number } // per review 2: ScreenLight's Choreographer time
  | { kind: 'stopped'; reason: DarkStopReason; message?: string };
export type DarkOptions = { stimulus: 'torch' | 'screen'; exposureNs?: number; iso?: number; afLock?: boolean };

// ---- Two-light lens test (docs/TWO_LIGHT.md §5) ----

export type TwoLightOptions = {
  targetCycles?: number; maxCycles?: number; countdownMs?: number; litMs?: number; darkMs?: number; evBias?: number;
  halfWidthMm?: number; depthMm?: number; keepOutMm?: number; export?: boolean; diagnostic?: boolean;
};
export type TwoLightPhase = 'countdown' | 'metering' | 'sync' | 'cycles' | 'analysing';
export type TwoLightProgress = { phase: TwoLightPhase; remainingMs?: number; cycle?: number; validCycles?: number; targetCycles?: number; steady?: boolean };
/** Work-image measurements (640x480 half-res, linear luma 0..255). x/y: upright, NOT mirrored, 0..1 of the overview. */
export type TwoLightSpot = {
  id: number; x: number; y: number;
  nearSum: number; nearPeak: number;
  farSum: number; // max of the local (±2 px) and strip (±24 px along the phone's long axis) searches (per review 1)
  farLocal: number; farStrip: number; stripShiftPx: number; // (per review 1) where in the strip the far max was
  g: number; gRaw: number; // (per review 2) gRaw before the 0.3–1.5 clamp
  q: number; qCycles: number[];
  areaPx: number; crowd: number; darkSum: number; darkPeak: number; clipped: boolean; cv: number;
  /** The far strip search ran out of the frame along the long axis: a moved highlight may be out of view, so never lens. */
  edgeClipped?: boolean;
  cropNear: string; cropFar: string; // data: URIs, same brightness scale
};
/** (per review 4) Emitters found on the dark frame: steady LEDs never survive the dark subtraction as near candidates. */
export type TwoLightGlow = { id: number; x: number; y: number; peak: number; areaPx: number; cropDark: string };
export type TwoLightFailReason = 'cancelled' | 'too_bright' | 'covered' | 'moved' | 'timing' | 'exposure' | 'camera' | 'no_front_camera'; // (per review 2, 11, 17)
export type TwoLightCompleteEvent = {
  testId: string; ok: boolean; reason?: TwoLightFailReason; message?: string;
  cycles: number; validCycles: number; frames: number; latencyMs: number; durationMs: number;
  latencySource: 'sync' | 'default'; refreshHz: number; tonemap: 'linear' | 'lut22'; // (per review 9, 11, 15)
  exposureMode: 'manual' | 'aeLock'; exposureNs: number; iso: number; postRawBoost: number; // (per review 8, 12)
  sceneLift: number; farLift: number; ambientRatio: number;
  overview?: string; overviewW?: number; overviewH?: number;
  spots: TwoLightSpot[];
  glows: TwoLightGlow[]; // (per review 4)
  geometry: { camX: number; camY: number; pxPerMm: number; fromCutout: boolean; nearRect: number[]; farRect: number[]; keepOutPx: number };
};

type Ev<T> = (event: { nativeEvent: T }) => void;

export type GlintCameraViewProps = {
  active?: boolean;
  /** 'back' = torch scan camera, 'front' = infrared check */
  facing?: 'back' | 'front';
  /** keep the torch on while framing (preview only) */
  previewTorch?: boolean;
  /** preview zoom ratio (1, 2, 3...) */
  zoom?: number;
  /** analyse the preview for infrared LEDs and send marks in onProgress (Infrared screen) */
  irDetect?: boolean;
  /** Find it: room spot crop (data URI) to look for in the preview, and the glint inside it (px) */
  findTarget?: string | null;
  findTargetPos?: number[] | null;
  onState?: Ev<StateEvent>;
  onProgress?: Ev<ProgressEvent>;
  onViewCaptured?: Ev<ViewCapturedEvent>;
  onScanComplete?: Ev<ScanCompleteEvent>;
  /** closed: the camera is gone; retrying: it is being reopened (a 'ready' state follows if that works) */
  onCameraError?: Ev<{ message: string; closed?: boolean; retrying?: boolean }>;
  /** Lights-off test (docs/DARK_TRIGGER.md §5) */
  onDarkTrigger?: Ev<DarkEvent>;
  /** two-light lens test result (docs/TWO_LIGHT.md §5) */
  onTwoLightComplete?: Ev<TwoLightCompleteEvent>;
  style?: StyleProp<ViewStyle>;
};

export type GlintCameraViewRef = {
  startScan: (options: ScanOptions) => Promise<void>;
  cancelScan: () => Promise<void>;
  /** end now and return what was captured (room scan: build the map so far) */
  finishScan: () => Promise<void>;
  /** Lights-off test: fixed exposure, per-frame IR samples, light sensor; 'ready' arrives as an event */
  darkStart: (o: DarkOptions) => Promise<void>;
  /** torch mode only: the exact switch time arrives as { kind: 'torch' } */
  darkStimulus: (on: boolean) => Promise<void>;
  /** screen mode only (per review 2): FULL white or BLACK; the switch time arrives as { kind: 'screen' } */
  darkScreen: (on: boolean) => Promise<void>;
  darkStop: () => Promise<void>;
  /** two-light lens test (front camera); rejects E_NOT_READY | E_NOT_FRONT | E_NO_ACTIVITY */
  startTwoLight: (o?: TwoLightOptions) => Promise<void>;
  cancelTwoLight: () => Promise<void>;
};

export type SpotBand = 'look_closer' | 'uncertain' | 'ordinary';
export type Spot = {
  id: number;
  x: number; // view-0 pixels (upright, full frame)
  y: number;
  score: number;
  band: SpotBand;
  dropped: string | null;
  reasons: string[];
  features: {
    torchGain: number;
    driftPx: number;
    persistence: number;
    viewsSeen: number;
    viewsTotal: number;
    areaPx: number;
    circularity: number;
    unlitLevel: number;
    shape: number;
    regionPx: number;
    peak: number;
    isolation: number;
    crowd?: number;
    instability: number; // -1 when unknown
  };
  cropLit: string | null; // data: URI
  cropUnlit: string | null;
};
export type AnalysisResult = {
  scanId: string;
  width: number;
  height: number;
  views: number;
  alignedViews: number;
  enoughViews: boolean;
  analysisMs: number;
  overview: string; // data: URI, torch on
  overviewUnlit: string;
  spots: Spot[];
  flaggedCount: number;
  uncertainCount: number;
  ignoredCount: number;
  baseline: { x: number; y: number }[];
};

// ---- On-device LLM explanations (docs/LLM_SPEC.md §4.1, amended by docs/LLM_CRITIQUE.md). Frozen after WP0. ----

/** q4 = LFM2.5-1.2B-Instruct_int4_v0200.litertlm (737427456 B, sha 44d1e3d0…591e). */
export type AiModelId = 'lfm25-350m-q8' | 'lfm25-1.2b-q4';
export type AiState = 'unsupported' | 'absent' | 'unloaded' | 'loading' | 'ready' | 'busy' | 'error';
export type AiBackend = 'CPU' | 'GPU';
export type AiModelInfo = {
  id: AiModelId; name: string; maker: string; file: string; bytes: number; sha256: string;
  license: string; licenseUrl: string; fewShot: boolean;
  gpu: boolean; // the file runs on the GPU backend too; show the GPU switch only when true
  installed: boolean; partialBytes: number; recommended: boolean;
};
/** state mapping (native): !supported -> 'unsupported'; no installed model -> 'absent'; else LlmEngine.state */
export type AiStatus = {
  supported: boolean; state: AiState; modelId: AiModelId | null; backend: AiBackend | null;
  models: AiModelInfo[]; downloading: { modelId: AiModelId; bytes: number; total: number } | null;
  freeBytes: number; storageBytes: number; totalRamBytes: number; metered: boolean;
  stuck: boolean; // a generation would not stop; restart the app to use the model again
  lastError: string | null; lastErrorCode: string | null;
};
export type AiDownloadEvent = {
  modelId: AiModelId; state: 'downloading' | 'verifying' | 'done' | 'paused' | 'error';
  bytes: number; total: number; code?: string; error?: string;
};
export type AiStateEvent = { state: AiState; modelId: AiModelId | null; backend: AiBackend | null; reason?: string };
/** text is the full text generated so far (not a delta) */
export type AiTokenEvent = { requestId: string; text: string; tokens: number };
export type AiGenerateRequest = {
  requestId: string; modelId: AiModelId; preferGpu: boolean; system: string;
  examples: string[]; // [user, model, user, model, ...]
  prompt: string; maxTokens: number; temperature: number; topK: number; topP: number; seed: number;
  repetitionPenalty: number; firstTokenTimeoutMs: number; totalTimeoutMs: number;
};
export type AiFinish = 'stop' | 'max_tokens' | 'cancelled' | 'timeout_first' | 'timeout_total' | 'other';
/** timing and rate fields are -1 when unknown */
export type AiGenerateResult = {
  requestId: string; text: string; finish: AiFinish; modelId: AiModelId; backend: AiBackend;
  loadMs: number; firstTokenMs: number; totalMs: number; promptTokens: number; outputChunks: number; decodeTokPerSec: number;
};
export type AiBudget = {
  ok: boolean; reason: 'ok' | 'thermal' | 'power_save' | 'battery' | 'low_memory';
  thermal: number; powerSave: boolean; battery: number; charging: boolean; availRamBytes: number;
};
/** native error codes (CodedException.code) */
export type AiErrorCode =
  | 'E_AI_UNSUPPORTED' | 'E_AI_MODEL_ID' | 'E_AI_NO_MODEL' | 'E_AI_LOW_MEMORY' | 'E_AI_LOAD' | 'E_AI_GENERATE'
  | 'E_AI_STUCK' | 'E_AI_BUSY' | 'E_AI_URL' | 'E_AI_NO_SPACE' | 'E_AI_DOWNLOAD' | 'E_AI_CHECKSUM' | 'E_AI_CANCELLED';
