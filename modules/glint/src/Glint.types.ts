import type { StyleProp, ViewStyle } from 'react-native';

export type NetProgress = { step: 'discover' | 'sweep' | 'probe'; message: string; done?: number; total?: number };
export type GlintModuleEvents = {
  onNetProgress: (p: NetProgress) => void;
  onOrientation: (o: { bearing: number; elevation: number; matrix: number[] }) => void;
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

type Ev<T> = (event: { nativeEvent: T }) => void;

export type GlintCameraViewProps = {
  active?: boolean;
  /** 'back' = torch scan camera, 'front' = infrared check */
  facing?: 'back' | 'front';
  /** keep the torch on while framing (preview only) */
  previewTorch?: boolean;
  /** preview zoom ratio (1, 2, 3...) */
  zoom?: number;
  onState?: Ev<StateEvent>;
  onProgress?: Ev<ProgressEvent>;
  onViewCaptured?: Ev<ViewCapturedEvent>;
  onScanComplete?: Ev<ScanCompleteEvent>;
  onCameraError?: Ev<{ message: string }>;
  style?: StyleProp<ViewStyle>;
};

export type GlintCameraViewRef = {
  startScan: (options: ScanOptions) => Promise<void>;
  cancelScan: () => Promise<void>;
  /** end now and return what was captured (room scan: build the map so far) */
  finishScan: () => Promise<void>;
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
