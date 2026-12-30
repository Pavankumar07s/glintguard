import { NativeModule, requireNativeModule } from 'expo';

import {
  AiBackend,
  AiBudget,
  AiGenerateRequest,
  AiGenerateResult,
  AiModelId,
  AiStatus,
  AnalysisResult,
  BackupInfo,
  BackupMade,
  CameraProbeResult,
  ChosenFile,
  DeviceStateInfo,
  ExportFile,
  ExportMade,
  FloorNews,
  GlintModuleEvents,
  NetworkScanResult,
  RestoreOptions,
  RestoreResult,
  SaveSource,
  ScanPausedNotice,
  UnlockResult,
  SmallLook,
  VaultImageRef,
  WidgetContent,
} from './Glint.types';

declare class GlintModule extends NativeModule<GlintModuleEvents> {
  probeCameras(): Promise<CameraProbeResult>;
  analyzeScan(scanId: string, options: { sensitivity: 'low' | 'standard' | 'high' }): Promise<AnalysisResult>;
  getPref(key: string): string | null;
  setPref(key: string, value: string): void;
  saveEvidence(name: string, dataUri: string): string;
  /** every scan, evidence image, the encrypted vault with its key, and files made for sharing; false = something is left */
  deleteAllData(): boolean;
  scanNetwork(): Promise<NetworkScanResult>;
  /** the running scanNetwork asks nobody anything more and resolves soon with ok: false */
  cancelNetworkScan(): void;
  listSavedScans(): string[];
  startOrientation(): { available: boolean; absolute: boolean; epoch: number };
  stopOrientation(): void;
  /** the session that directions can still be compared with; null = it is over (15 minutes without a user). Starts nothing */
  orientationEpoch(): number | null;
  analyzeSavedScan(id: string, options: { sensitivity: 'low' | 'standard' | 'high' }): Promise<AnalysisResult>;
  analyzeFolder(path: string): Promise<Omit<AnalysisResult, 'overview' | 'overviewUnlit'>>;
  /** Dev: old and new room analysis over every saved scan: JSON `[{id, windows, equal, firstDiff}]` */
  roomParity(): Promise<string>;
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

  // ---- The depth model: a room's real shape (docs/ROOM3D.md). Estimates only. Errors reject with AiErrorCode. ----
  depthStatus(): {
    supported: boolean; installed: boolean;
    /** null = the next room scan uses it */
    whyNot: null | 'absent' | 'unsupported' | 'failed' | 'slow' | 'hot' | 'memory';
    /** the room picture that gets its distances when the phone has cooled. null = none, missing = an older native part */
    later?: string | null;
    /** the last room with a floor lap. null = none, missing = an older native part */
    floor?: FloorNews | null;
    /** how much of its photos for the look from inside is made, 0 to 1: the finished steps by the time they usually take. null = not begun, or over. Missing = an older native part */
    floorShare?: number | null;
    /** room pictures whose photos of the floor are kept on this phone and still wait to be made into the look from inside (LapKeep.kt). Missing = an older native part */
    pending?: string[];
    name: string; maker: string; bytes: number; partialBytes: number; license: string; licenseUrl: string;
    downloading: { bytes: number; total: number } | null; freeBytes: number; metered: boolean;
  };
  /** progress: onDepthDownload. Only one download at a time, language models included (E_AI_BUSY). sourceUrl as in aiDownload */
  downloadDepth(sourceUrl: string | null): Promise<{ path: string; bytes: number }>;
  /** what is there stays, and the next downloadDepth goes on from it */
  cancelDepthDownload(): void;
  deleteDepth(): Promise<boolean>;
  /** Dev: raw sweeps on this phone, the newest first ("Save scans on this phone") */
  roomRawList(): string[];
  /** deletes every kept sweep; how many went */
  roomRawDelete(): Promise<number>;
  /** Dev: makes the picture and the distances of such a sweep again. JSON with times, seams, layout, spots and the vault picture's id */
  roomRebuild(id: string, options: {
    depth?: boolean; store?: boolean; /** files next to the sweep, in out/ */ debug?: boolean; ignoreHeat?: boolean; limitMs?: number;
    /** 0 = as many as there is time for */ views?: number; cpu?: boolean; fp32?: boolean; /** metres, assumed */ eye?: number;
  }): Promise<string>;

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

  // ---- Round 3: sound and touch (handoff docs/06-sound-and-touch.md). Use src/r3/fx.ts; these never throw. ----
  /**
   * Plays ONE of [files] (names from EVENTS[x].files), picked at random: pass all of `drop`, but only the right one of `near`.
   * volume 0..1, pan -1 (left) .. 1 (right). False = silent, vibrate or Do Not Disturb, still loading, or unknown name.
   * The "stay quiet" settings are the caller's job.
   */
  fxPlay(files: readonly string[], volume: number, pan: number): boolean;
  /**
   * waveform = EVENTS[x].vibrationMs (on, off, on; [] = none). composition = the event name: crisp primitives on phones that
   * have them; null = always the waveform. Follows Android's touch feedback setting.
   */
  fxVibrate(waveform: readonly number[], composition: string | null): boolean;
  /** cuts every sound now (headphones pulled out) */
  fxStop(): void;

  // ---- Round 3: encrypted storage. Calls run one at a time in the order made. Errors reject with VaultErrorCode. ----
  // Names: 1 to 100 of A-Z a-z 0-9 . _ - and starting with a letter or digit.
  /** null = no such entry. An entry that exists but can't be opened REJECTS and is kept: never treat that as empty. */
  vaultRead(name: string): Promise<string | null>;
  /** all or nothing. If the old entry could not be opened, it is moved aside first, not overwritten */
  vaultWrite(name: string, text: string): Promise<void>;
  /** fine if there is none; also removes copies that were moved aside */
  vaultDelete(name: string): Promise<void>;
  /** entry names (no pictures) that start with prefix, sorted; '' = all */
  vaultList(prefix: string): Promise<string[]>;
  /** data:image/jpeg|png|webp;base64,... The bytes are kept as they are; sha256 is the fingerprint of those bytes */
  vaultPutImage(dataUri: string): Promise<VaultImageRef>;
  /** null = no such picture; rejects like vaultRead */
  vaultImage(id: string): Promise<string | null>;
  vaultDeleteImage(id: string): Promise<void>;
  /**
   * The small picture of a stored room picture, made again. marks: (rel, elevation) on it, degrees. The first
   * `open` of them, the most important one first, decide from which side it is taken: each gets its place on it if there is any. null = the room picture can't be read
   * any more. Rejects with E_ROOM_BUSY while a camera is open. Takes a second or more.
   */
  roomThumb(pictureId: string, marks: [number, number][], open: number): Promise<{ thumb: string; look: SmallLook } | null>;
  /** everything in the vault and its keys; false = something could not be deleted */
  vaultWipe(): Promise<boolean>;

  // ---- Round 3: the phone ----
  /** needs no permission; changes of `thermal` and `headphones` also arrive as onDeviceState */
  deviceState(): DeviceStateInfo;
  /** deviceState().headphones on its own: cheap enough to ask before every sound */
  headphonesOn(): boolean;
  /** opens the dialler with the number filled in; false = no dialler (show the number instead) */
  openDialer(number: string): boolean;
  /** this app's page in Android settings */
  openAppSettings(): boolean;
  /** true = no screenshots, no screen recording, blank in Recents */
  setSecure(on: boolean): void;

  // ---- Round 3: report. Errors reject with ReportErrorCode. ----
  /** json = JSON.stringify(spec satisfies ReportSpec). Returns a file path for shareFile; the file is deleted after an hour */
  makeReportPdf(json: string): Promise<string>;
  /** Android's share sheet. Only takes paths made by makeReportPdf. Resolves when the sheet opens, not when something is sent */
  shareFile(path: string, mime: string, title: string): Promise<void>;

  // ---- Round 3: files the user chooses. Errors reject with FileErrorCode. ----
  /** Android's "Save to" page. False = closed without saving. A vault picture keeps its own file type, whatever mime says */
  saveToFile(source: SaveSource, suggestedName: string, mime: string): Promise<boolean>;
  /** Android's "Save to" page, then one zip that is NOT locked: say so first. Names must be unique. Null = closed. For "Export everything" */
  exportFiles(suggestedName: string, entries: readonly ExportFile[]): Promise<ExportMade | null>;
  /** Android's page to choose one file; '*\/*' (without the backslash) = any type. Null = closed. For openBackup */
  openFile(mime: string): Promise<ChosenFile | null>;
  /** one vault picture to Android's share sheet. Resolves when the sheet opens, not when something is sent */
  sharePhoto(imageId: string, name: string, title: string): Promise<void>;

  // ---- Round 3: the user's own backup. Progress: onBackup. Errors reject with BackupErrorCode. ----
  /**
   * Asks where to save, then writes everything in the vault into one file locked with the password (8 characters or more; it can't
   * be opened without it, so say that first). Other vault calls wait while it reads the vault. Null = the user closed Android's page.
   * dataVersion: goes up when an older app could not read our entries. Prefs (setPref) are not in it.
   */
  makeBackup(suggestedName: string, password: string, dataVersion: number): Promise<BackupMade | null>;
  /** Reads and checks the whole file. Changes nothing yet: follow with restoreBackup, or closeBackup */
  openBackup(uri: string, password: string, dataVersion: number): Promise<BackupInfo>;
  /** a text entry of the backup that is open; null = it isn't in there */
  readBackup(name: string): Promise<string | null>;
  /** all or nothing, also when the app is killed halfway. What is in memory (db) is old afterwards: read it again */
  restoreBackup(options: RestoreOptions): Promise<RestoreResult>;
  /** forgets the backup that is open */
  closeBackup(): Promise<void>;
  /** the running makeBackup or openBackup rejects with E_BACKUP_CANCELLED, and half a new file is deleted. An older one stays as it was */
  cancelBackup(): void;

  // ---- Round 3: speech in, only by the phone itself. Words arrive as onSpeech. ----
  /** false = below Android 12 or no recogniser on the phone: turn voice questions off */
  speechAvailable(): boolean;
  /** ask for RECORD_AUDIO first (PermissionsAndroid). lang such as 'en-IN', '' = the phone's. Rejects with SpeechStartErrorCode */
  startListening(lang: string): Promise<void>;
  /** the user has finished: a final (or an error) follows */
  stopListening(): Promise<void>;
  /** lets go of the microphone, nothing follows. Call it when the page closes */
  cancelListening(): Promise<void>;

  // ---- Round 3: app lock ----
  /** the phone has a screen lock (fingerprint and face need one too) */
  lockAvailable(): boolean;
  /** Android's own page: fingerprint, face or the phone's PIN. The app may pause and resume while it is open: don't lock again for that */
  unlock(title: string): Promise<UnlockResult>;

  // ---- Round 3: outside the app ----
  /** Without sound. Ask for POST_NOTIFICATIONS first on Android 13+. False = notifications are off. Call again to change it */
  showScanPaused(notice: ScanPausedNotice): boolean;
  /** also when the user carries on: Android leaves the note there after that button */
  hideScanPaused(): void;
  /** id of the scan whose End was pressed, also while the app was closed; then forgotten. Null = none */
  takeScanEnded(): string | null;
  /** what the "current place" widget says; null = no place. Rejects with VaultErrorCode when it can't be kept */
  setWidget(content: WidgetContent | null): Promise<void>;
  /** true = ask for android.permission.ACCESS_LOCAL_NETWORK before scanNetwork. Only on Android 17+ and when built for it: false in this build */
  localNetworkPermissionNeeded(): boolean;
}

export default requireNativeModule<GlintModule>('Glint');
