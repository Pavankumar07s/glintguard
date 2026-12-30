import type { StyleProp, ViewStyle } from 'react-native';

export type NetProgress = { step: 'discover' | 'sweep' | 'probe'; message: string; done?: number; total?: number };
export type GlintModuleEvents = {
  onNetProgress: (p: NetProgress) => void;
  onOrientation: (o: { bearing: number; elevation: number; matrix: number[] }) => void;
  onAiState: (e: AiStateEvent) => void;
  onAiToken: (e: AiTokenEvent) => void;
  onAiDownload: (e: AiDownloadEvent) => void;
  /** the depth model's download (downloadDepth): same steps as onAiDownload */
  onDepthDownload: (e: Omit<AiDownloadEvent, 'modelId'> & { modelId: string }) => void;
  /** a room whose depthWhy was "later": the phone has cooled and its picture has its distances now, or it won't get them */
  onRoomShape: (e: RoomShapeEvent) => void;
  onDeviceState: (e: DeviceStateEvent) => void;
  onSpeech: (e: SpeechEvent) => void;
  onBackup: (e: BackupProgress) => void;
  /** End on the "Scan paused" note, pressed while the app runs. takeScanEnded() has it too: use that at every start */
  onScanNotice: (e: { action: 'end'; id: string }) => void;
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
  /** room scan: also make a picture of the room. It is kept in the vault, so delete it if the scan isn't kept (RoomResult.pictureId) */
  picture?: boolean;
  /** room scan: a lap for the floor may follow the turn (FloorLap.kt). roomFinds says `floor` when it can begin; then startFloor or skipFloor */
  floor?: boolean;
};

/** Why a scan that asked for a floor lap gets none. turn = not all the way round; depth = the depth model can't work now */
export type FloorWhy = 'turn' | 'picture' | 'camera' | 'heat' | 'memory' | 'depth' | 'other';

/** The floor lap after a turn. Its last one is `end`; the result comes after that. */
export type FloorLapNews = {
  /** tilt: started, and the phone was not at the right tilt yet */
  step: 'tilt' | 'turn' | 'end';
  /** 18 parts of 20 degrees from where the turn began: is there a frame of it? */
  bins: boolean[];
  /** slower than 12 degrees a second for 3 s */
  slow?: boolean;
  /** faster than 30 */
  fast?: boolean;
  /** the phone points too high, or too far down */
  tilt?: 'high' | 'low' | null;
  /** degrees below the horizon, from and to: held between them the photos leave no hole under the feet */
  aim?: [number, number];
  /** only 'done' is a whole one */
  end?: 'done' | 'skip' | 'tilt' | 'still' | 'long' | 'silent' | 'heat' | 'memory' | 'camera' | 'other';
};

/** A spot the sweep would report if it ended now. [id] stays the same during one sweep (= RoomSpot.liveId). */
export type LiveRoomSpot = { id: number; bearing: number; elevation: number; look: boolean };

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
  /** room scan: all spots found so far (replaces the last list), after each analysed part of the sweep */
  roomSpots?: LiveRoomSpot[];
  /** room scan: parts analysed, parts asked for so far. Goes on after the sweep ends, until the result */
  roomWindows?: [done: number, total: number];
  /** making the room picture, after the analysis: real steps done, all steps */
  roomBuild?: [done: number, total: number];
  /**
   * room scan: what this sweep turned past and could see, once and as early as it is known: after the detector and the depth,
   * before the picture. Only for showing what comes next; what is stored comes with the result, which has the same layout.
   */
  roomPlan?: RoomPlan;
  /**
   * room scan: the final roomResult without `layout` and without its picture, once, when the detector is done and before the
   * depth model loads. The order is: analysing, roomFinds, roomPlan, onScanComplete. Missing = an older native part.
   */
  roomFinds?: RoomResult & { /** a floor lap can begin: answer with startFloor within 20 s */ floor?: boolean; /** it was asked for, and can't */ floorWhy?: FloorWhy };
  /** the floor lap: when something changed, and once a second */
  floorLap?: FloorLapNews;
  /** sent with frameW and frameH when a room scan starts: pass all three to GlintLiquidView */
  focalPx?: number;
  /** Infrared screen: live IR-LED marks, normalised to the upright preview frame */
  ir?: IrMark[];
  irMean?: number;
  /**
   * Find it: where the thing is in the preview, normalised to the upright frame; null or missing = not recognised. x and y may lie
   * outside 0..1: its surroundings were recognised, but it isn't in the picture. `by`: 'scene' = by its surroundings, from the room
   * picture (findScene), 'thing' = by its own photo (findTarget). `sure`: checked by geometry. Without it, or false: only a guess, it
   * can be the wall behind the thing
   */
  lock?: { x: number; y: number; score: number; margin: number; scale: number; by?: 'thing' | 'scene'; sure?: boolean } | null;
  /**
   * Find it: where the camera looks, in the directions of the room picture (degrees, bearing 0 = its left edge), worked out from the
   * picture alone; null or missing = the room was not recognised. `matches`: corners that agree. `placed`: where the person stands was
   * worked out too, from the room's distances. False = the room has no distances: then the bearing also contains what walking shifted,
   * after 1 m often 10 degrees and more, so it is no reason to change a gyro direction that is still valid
   */
  facing?: { bearing: number; elevation: number; matches: number; placed?: boolean } | null;
  /** ms from the frame to this event, for `lock` and `facing` */
  lockMs?: number;
  frameW?: number;
  frameH?: number;
  /** two-light test progress (docs/TWO_LIGHT.md §4) */
  twoLight?: TwoLightProgress;
};
/** ProgressEvent.roomPlan. The fields are those of RoomResult */
export type RoomPlan = { coverage: boolean[]; startBearing: number; epoch: number; views: number; layout: RoomLayout | null };
/** How a small room picture was drawn (RoomSmall.kt): ThumbLook in src/r3/data/types.ts says what is what. */
export type SmallLook = { v: number; from: 'shape' | 'box'; again?: boolean; open?: number; marks: [number, number, number, number][] };
/** With a layout the stored picture has its map: load it again. Without one the room stays as it is, and depthWhy says why. */
/** The real floor of a room: being made, there, its pictures didn't fit together, or it couldn't be made. */
export type FloorState = 'coming' | 'ready' | 'unfit' | 'failed';
/** The real photos of the floor for the look from inside: being made or kept until they can be, there, or nothing more comes of them. */
export type FloorInside = 'coming' | 'ready' | 'failed';
/** The last room with a whole floor lap, as long as the app runs. */
export type FloorNews = { id: string; state: FloorState; /** missing = an older native part */ inside?: FloorInside };
export type RoomShapeEvent = RoomPlan & {
  pictureId: string;
  depthWhy: string | null;
  /** what becomes of its real floor, from above and from inside (RoomFloor.kt). Then layout is null. A room that is open lays it out itself */
  floor?: FloorState;
  /** the same for the look from inside alone. It can come without `floor`: a room that was scanned earlier and still waited */
  inside?: FloorInside;
  /**
   * of the result's spots, those with a place on the picture. metres null = not known, or the size of the room is a guess.
   * With `floor`: only those that the photos of the floor show elsewhere than the picture did before; `was` = [rel, elevation] there
   */
  spots: { id: number; picRel: number; picElevation: number; metres: number | null; was?: [number, number] }[];
};
export type ViewCapturedEvent = { index: number; count: number; target: number; coveredDeg?: number; relBearing?: number; bin?: number;
  /** room scan: direction of coverage bin 0 */ startBearing?: number };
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
  /** id this spot had in ProgressEvent.roomSpots */
  liveId?: number;
  /** its place in the room picture (only with pictureId). On walls of an ASSUMED size: never make a distance from it */
  x?: number;
  y?: number;
  z?: number;
  /** its direction in the sharp room picture, from where the scan started. For marks on the picture only: Find it needs relBearing */
  picRel?: number;
  picElevation?: number;
  /** the view it was seen in, and its place in the upright picture of that view (px) */
  view?: number;
  px?: number;
  py?: number;
  /** estimated distance from the phone, from the depth model (docs/ROOM3D.md 4.3). "About", never a measurement. Missing = not known */
  metres?: number;
};
/**
 * What one round could see, for "is another round needed, and where" (docs/ROOM3D.md 4.2). 72 slices of 5 degrees from the start
 * of the sweep, clockwise. Estimates from a depth model.
 */
export type RoomLayout = {
  slices: {
    /** how far the room goes in this direction, metres. null = not known */
    wall: number | null;
    /** 0..1: how much of this direction, from the floor up to the wall, is behind something */
    hidden: number;
    /** metres to what hides it, null = nothing does */
    behind: number | null;
    /** 0..1: how much of the band up and down was in a view */
    seen: number;
  }[];
  /** metres, both from the eye: the floor is negative */
  floor: number;
  ceiling: number | null;
  /** false = the size is a guess: directions and shares hold, metres don't. Missing = an older native part, which never said */
  sure?: boolean;
};
export type RoomResult = {
  /** null or missing = there is no depth model, or it did not work this time */
  layout?: RoomLayout | null;
  /** spots that were too many for the list */
  notListed?: number;
  /** why there is no layout: hot, later (too hot now, onRoomShape follows), memory, failed, slow, absent, unsupported. null = there is one, or none was wanted. Missing = an older native part */
  depthWhy?: string | null;
  /** room picture for GlintRoomView {kind:'vault', id}. A vault entry: Glint.vaultDelete(pictureId) removes it. Missing = no picture */
  pictureId?: string;
  /** small picture of it (data URI), not stored. null or missing = it could not be made now: roomThumb() can later */
  thumb?: string | null;
  /** where the spots are on it */
  thumbLook?: SmallLook | null;
  /** views the picture was made from */
  pictureViews?: number;
  /** the picture can be stood in. false = discs only, or no picture */
  pictureSharp: boolean;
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
  /**
   * Find it: the find in the directions of a stored room picture (degrees; bearing 0 = its left edge = the start of the scan). Its
   * surroundings are looked for in the preview. Learning the room takes a few seconds, no `lock` comes before that. Pass it with
   * findTarget, which stays the second way. No such picture, or it can't be read (tried three times) = as without it
   */
  findScene?: { pictureId: string; bearing: number; elevation: number } | null;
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
  /** after a room scan, while its picture is made: all = no picture, else only not the sharp one. The result comes at once then */
  skipPicture: (all: boolean) => Promise<void>;
  /** the scan is thrown away: neither picture nor distances, its result comes at once */
  dropPicture: () => Promise<void>;
  /** after roomFinds said `floor`: they were told, and it begins. `whole` false = the turn was not all the way round, so it doesn't */
  startFloor: (whole: boolean) => Promise<void>;
  skipFloor: () => Promise<void>;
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
  /** what the preview shows now, a square round (x, y) (0..1 of the frame, as in IrMark): a JPEG data URI; null = no picture */
  previewPhoto: (x: number, y: number) => Promise<string | null>;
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
    /** room scans: how much it looks like a lens (own strength, dark ring, colour); only lifts a spot */
    lens?: number;
    colour?: number;
    /** views in which it was clearly there */
    clearViews?: number;
    /** the detector's own score. `score` of a room spot is only the order of the list */
    detector?: number;
    instability: number; // -1 when unknown
    /** close-ups: it stayed in the middle of a dark round disc of this radius while the phone moved, as the point in a lens does */
    barrelPx?: number;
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

// ---- Round 3 (docs/ROUND3.md): native services ----

export type DeviceStateInfo = {
  /** percent, -1 = unknown */
  battery: number;
  charging: boolean;
  /** free storage for this app */
  freeBytes: number;
  /** the phone has a torch (not: the torch is on) */
  torch: boolean;
  /** sound goes to wired, USB or Bluetooth output now. A Bluetooth speaker counts too: Android can't tell without a permission */
  headphones: boolean;
  /** "Remove animations" is on */
  animationsOff: boolean;
  /** PowerManager.THERMAL_STATUS_*: 0 none, 1 light, 2 moderate, 3 severe, 4 critical, 5 emergency, 6 shutdown */
  thermal: number;
  powerSave: boolean;
  /** the phone has a microphone and isn't in a call; says nothing about the permission */
  micAvailable: boolean;
  /** ISO 3166 capitals such as 'IN', '' = unknown */
  simCountry: string;
  networkCountry: string;
};
export type DeviceStateEvent = DeviceStateInfo & { changed: 'thermal' | 'headphones' };

/** sha256: lower-case hex of the picture's own bytes */
export type VaultImageRef = { id: string; sha256: string; bytes: number };
/** CORRUPT, KEY and IO: the entry exists but can't be opened. It is kept on the phone. */
export type VaultErrorCode =
  | 'E_VAULT_NAME' | 'E_VAULT_CORRUPT' | 'E_VAULT_KEY' | 'E_VAULT_IO' | 'E_VAULT_FULL' | 'E_VAULT_IMAGE';

export type ReportImage = {
  /** data:image/jpeg|png|webp;base64,... */
  uri: string;
  /** default: 'contain' for the first picture (the room), 'cover' for the photos below it */
  fit?: 'contain' | 'cover';
  /** small line under the picture, e.g. "Shape is approximate" */
  caption?: string;
  /** orange dot at [x, y], 0..1 of the picture */
  mark?: [number, number];
};
/** Drawn exactly as given: wording, order and honesty are the caller's job. Empty parts are left out. */
export type ReportSpec = {
  title: string;
  subtitle?: string;
  /** directly under the title: what this page is, and what it is not */
  note?: string;
  date?: string;
  /** the first is large, the rest two to a row */
  images?: (string | ReportImage)[];
  /** [label, value] */
  rows?: [string, string][];
  /** [room, result] */
  checks?: [string, string][];
  footnote?: string;
  /** fingerprints of the ORIGINAL photos: hash, or [label, hash] */
  sha256s?: (string | [string, string])[];
};
export type ReportErrorCode =
  | 'E_PDF_JSON' | 'E_PDF_MEMORY' | 'E_SHARE_IO' | 'E_SHARE_CLEARED'
  | 'E_SHARE_MIME' | 'E_SHARE_PATH' | 'E_SHARE_GONE' | 'E_SHARE_OPEN';

// ---- Round 3: speech in ----

/** What ended a turn without words. 'language': the phone has no speech model for it. 'stopped': the app left the screen */
export type SpeechError = 'no-speech' | 'no-match' | 'language' | 'permission' | 'microphone' | 'busy' | 'timeout' | 'stopped' | 'failed';
/** One turn: ready, then level and partial, perhaps end (the voice stopped), then exactly one final or error. After cancelListening: nothing. */
export type SpeechEvent =
  | { kind: 'ready' }
  /** loudness 0..1, only for the moving shape */
  | { kind: 'level'; level: number }
  /** everything so far, not only what is new */
  | { kind: 'partial'; text: string }
  | { kind: 'end' }
  /** alternatives: other ways it may have been meant, best first */
  | { kind: 'final'; text: string; alternatives: string[] }
  | { kind: 'error'; code: SpeechError };
/** startListening rejects with these */
export type SpeechStartErrorCode = 'E_SPEECH_UNAVAILABLE' | 'E_SPEECH_PERMISSION' | 'E_SPEECH_LANGUAGE';

/** 'failed': too many wrong tries, or it took too long. 'unavailable': no screen lock, or the app isn't on the screen */
export type UnlockResult = 'ok' | 'cancelled' | 'failed' | 'unavailable';

// ---- Round 3: files the user chooses ----

/** a path from makeReportPdf, or the id of a picture in the vault */
export type SaveSource = { path: string } | { image: string };
/** bytes: -1 = the file app didn't say */
export type ChosenFile = { uri: string; name: string; bytes: number };
/** one file of the zip, with folders in its name: a text, or a picture of the vault. A picture's name gets the ending of its file type */
export type ExportFile = { name: string; text: string } | { name: string; image: string };
/** skipped: pictures that couldn't be opened on this phone. Not 0 = say so */
export type ExportMade = { files: number; skipped: number };
export type FileErrorCode =
  | 'E_FILE_PICKER' | 'E_FILE_SOURCE' | 'E_FILE_GONE' | 'E_FILE_IO' | 'E_FILE_FULL' | 'E_SHARE_MIME' | 'E_SHARE_PATH' | 'E_SHARE_GONE';

// ---- Round 3: backup ----

/**
 * key: the password is being worked on (a second or more, no number). write, read: entries done, of all. save: the finished backup
 * goes into the chosen file; replaces = there was something in it, and from here on cancelBackup() does nothing
 */
export type BackupProgress =
  | { phase: 'key' } | { phase: 'write' | 'read'; done: number; total: number } | { phase: 'save'; replaces: boolean };
/** skipped: entries that can't be opened on this phone and so aren't in the file. Not 0 = say so */
export type BackupMade = { entries: number; skipped: number; bytes: number };
export type BackupInfo = {
  /** ms */
  createdAt: number;
  /** version of the app that made it */
  app: string;
  /** the dataVersion given to makeBackup */
  data: number;
  /** names of its text entries: readBackup(name) */
  entries: string[];
  /** ids of its pictures */
  images: string[];
  /** entries that were already missing when it was made */
  skipped: number;
};
export type RestoreOptions = {
  /** replace: the vault becomes what the backup holds. merge: nothing here is deleted */
  mode: 'merge' | 'replace';
  /** merge, both have a text entry of that name: whose stays. Default 'phone'; one that can't be opened here always gives way */
  prefer?: 'phone' | 'backup';
  /** entry names and picture ids to leave out */
  skip?: string[];
  /** entries to store in the same step, whatever the backup or the phone has: a merged index, for example */
  write?: Record<string, string>;
};
/** kept: names that were in both, where this phone's stayed */
export type RestoreResult = { entries: number; images: number; kept: string[] };
/**
 * PASSWORD, DAMAGED (also: cut off), NEWER (made by a newer app), NOT_BACKUP (another kind of file); WEAK: shorter than 8;
 * IO: the file can't be read or written; FULL: no space; VAULT: the app's own storage failed; CLOSED: openBackup first;
 * BUSY: another one is running; MODE: not merge or replace; HALF: an older file was being replaced, and is neither the old nor the
 * new one now. After every other error of makeBackup an older file is as it was. Until restoreBackup resolves, nothing in the vault has changed.
 */
export type BackupErrorCode =
  | 'E_BACKUP_PASSWORD' | 'E_BACKUP_DAMAGED' | 'E_BACKUP_NEWER' | 'E_BACKUP_NOT_BACKUP' | 'E_BACKUP_WEAK' | 'E_BACKUP_IO' | 'E_BACKUP_FULL'
  | 'E_BACKUP_VAULT' | 'E_BACKUP_CLOSED' | 'E_BACKUP_BUSY' | 'E_BACKUP_CANCELLED' | 'E_BACKUP_MODE' | 'E_BACKUP_HALF'
  | 'E_FILE_PICKER';

// ---- Round 3: outside the app ----

/**
 * A page of this app for the notification and the widgets: a path such as '/r3/room/ab/cd?result=1', or Linking.createURL(path).
 * Rejected with E_LINK when it belongs to anything else.
 */
export type AppPage = string;
export type ScanPausedNotice = {
  /** given back by End. An id only: it is kept outside the vault */
  id: string;
  /** the spot that is next or half done, from 1 */
  spot: number;
  total: number;
  /** goes after "Next, ": 'stand beside the bed'. It is readable on the lock screen: never the name of a place or room */
  nextSpot: string;
  /** how much of that spot is really covered, 0..1. Left out: none */
  part?: number;
  /** Carry on, and a tap on the note. Default: the first page */
  page?: AppPage;
};
export type WidgetContent = {
  /** the current place */
  title: string;
  /** '2 rooms, scanned tonight'. The widget can stay for days: 'scanned on 25 December' stays true */
  line: string;
  /** app lock is on: no words about places are shown or stored */
  hidden: boolean;
  /** a tap on the widget. Default: the first page */
  page?: AppPage;
  /** its Scan button. Default: the camera, for a new place */
  scanPage?: AppPage;
};

// ---- Round 3: native drawing (docs/ROUND3.md) ----

export type GlintLiquidViewProps = {
  /** how well each 5 degrees is checked, 0..1: 72 numbers (or the 36 native bins), [0] = the start direction, clockwise. Missing = nothing checked */
  coverage?: readonly number[] | null;
  /** world direction of coverage[0], degrees */
  startBearing?: number | null;
  /** how much scan liquid, 0..1 */
  amount?: number;
  /** 0 green .. 1 orange */
  alarm?: number;
  /** a new id (not 0) starts a wave from that direction; without a bearing it starts at the shutter button */
  wave?: { id: number; bearing?: number; elevation?: number; strength?: number } | null;
  /** a bright point at a known direction */
  glint?: { bearing: number; elevation: number; amount?: number } | null;
  /** of the preview it lies on, at its current zoom: from ProgressEvent or RoomResult */
  focalPx?: number;
  frameW?: number;
  frameH?: number;
  /** stop drawing and let go of the rotation sensor; the last picture stays */
  paused?: boolean;
  /** "Remove animations" is on: a still tint, no waves */
  still?: boolean;
  style?: StyleProp<ViewStyle>;
};

export type RoomSource =
  | { kind: 'asset'; name: 'bedroom' | 'bathroom' | 'changing-room' }
  | { kind: 'vault'; id: string };
/** metres: x to the right of the start direction, y along it, z up (the user's own room: 0,0 is where they stood) */
export type RoomMarker = {
  id: string; x: number; y: number; z: number;
  /** on a sharp picture (onRoomState: sharp is not 'none') the view draws the mark itself, so it never trails behind; left out = JS draws it */
  look?: 'likely' | 'unsure' | 'fine' | 'unseen';
};
/** x and y in dp from the view's top left. visible = in front of us and inside the view (walls are not considered) */
export type ProjectedMarker = { id: string; x: number; y: number; depth: number; visible: boolean };
export type RoomProjectEvent = { points: ProjectedMarker[]; yaw: number; pitch: number; distance: number };
/**
 * Comes again at every change. sharp: 'none' = discs (an old room, or the sharp picture can't be shown): from above only.
 * 'preview' = the small picture is there and works; 'full' = the sharp one as well; 'failed' = it stays the small one, see reload()
 */
export type RoomStateEvent = { state: 'loading' | 'ready' | 'error'; message?: string; sharp: 'none' | 'preview' | 'full' | 'failed'; /** the picture lies on the real shape of the room */ deep?: boolean };
/** How we stand in the room, only with `mode`. At most 30 a second, the last one always arrives. Degrees */
export type RoomLookEvent = {
  /** the middle of the view, from the start of the scan, -180..180, positive to the right. From above: the direction at the back */
  rel: number;
  /** above the horizon. From above: that of the view inside */
  elevation: number;
  /** over the width of the view. From above: that of the view inside */
  across: number;
  /** 1 = the seen band fills the free height */
  zoom: number;
  maxZoom: number;
  /** 0..1 of the free part of the view that nobody saw */
  dark: number;
  /** a finger, a spring or the phone is moving the picture */
  moving: boolean;
  /** flat: held too far up or down to say which way. paused: nothing moved for a minute; a touch, centre() or motion off and on goes on */
  motion: 'off' | 'on' | 'flat' | 'paused';
  /** how far the phone is tilted sideways, clockwise: turn a sign by -roll and it is upright. 0 when motion is off */
  roll: number;
  /** the person turned or zoomed since the last lookAt */
  byHand: boolean;
};
export type GlintRoomViewRef = {
  /**
   * zoom null = as it is. 'cut' = at once, under a fade of 90 ms; 'drag' = at once without one, for every move of a finger. It resolves
   * when the view was told, not when it is there. Before the picture is there, the last call is kept and done then
   */
  lookAt: (rel: number, elevation: number, zoom: number | null, how: 'spring' | 'cut' | 'drag') => Promise<void>;
  zoomTo: (zoom: number) => Promise<void>;
  /** level, under the same fade; the direction stays. With motion: goes on after a pause */
  centre: () => Promise<void>;
  /** "Try again": the sharp part when that failed, else everything */
  reload: () => Promise<void>;
};

export type GlintRoomViewProps = {
  source?: RoomSource | null;
  /** degrees the view is turned; default -34 */
  yaw?: number;
  /** degrees looking down; default 33 */
  pitch?: number;
  /** 1.1 (default) shows the whole room in a full-width view; smaller is closer */
  distance?: number;
  /** where the middle of the room sits, dp from the top; default 42% of the height */
  centreY?: number;
  /** 0..1: the room appears from where the person stood outwards */
  reveal?: number;
  /** 1 (default) = seen from outside. 0 = standing in it, looking along `look`: animate 0 to 1 to step out of the room */
  outside?: number;
  /** focalDp: focalPx x max(viewW / frameW, viewH / frameH), so that 0 lines up with the camera picture */
  look?: { yaw: number; pitch: number; focalDp?: number } | null;
  /** 2 = "checked well": green and amber from coverage */
  layer?: 0 | 2;
  /** like GlintLiquidView; with layer 0, directions that aren't checked fade out. Missing = show everything */
  coverage?: readonly number[] | null;
  /** 0..1 darker, behind panels */
  dim?: number;
  markers?: readonly RoomMarker[] | null;
  /**
   * Where we stand in a sharp picture; it flies between the two and keeps the direction. Without a sharp picture it is always from
   * above. Left out: `outside` and `look` decide
   */
  mode?: 'above' | 'inside';
  /** dp covered by the bar and the panel: inside, the middle and 1x follow what is left */
  insets?: { top: number; bottom: number };
  /** look around by moving the phone. Only inside; the sensor is off while the view can't be seen */
  motion?: boolean;
  /** id of the chosen marker: drawn 1.3 times larger, over the others */
  selected?: string | null;
  /** drag, pinch, two fingers, double tap to reset (inside: to 2x and back); default true */
  gestures?: boolean;
  /** "Remove animations" is on: jump to the end state */
  still?: boolean;
  /** when the room or a marker moved on the screen, at most 30 a second; the last position always arrives */
  onProject?: Ev<RoomProjectEvent>;
  onRoomState?: Ev<RoomStateEvent>;
  onLook?: Ev<RoomLookEvent>;
  /** one tap, dp from the top left. Not with a double tap, and not when it only stopped a fling */
  onTap?: Ev<{ x: number; y: number }>;
  style?: StyleProp<ViewStyle>;
};
