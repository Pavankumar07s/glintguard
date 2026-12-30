// What Settings says about permissions, the AI model, passwords and jobs that failed. Pure: Node runs it directly
// (tools/r3-settings.test.mjs).
import type { AiDownloadEvent, AiModelId, AiModelInfo, AiStatus, BackupProgress } from '@glint';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { AI_SETTINGS, BACKUP, JOB, PERMISSIONS, RESTORE, ROOM_3D } from '../../data/copySettings.ts';

// ---- permissions ----

export type PermissionRow = 'camera' | 'microphone' | 'wifi' | 'notifications';
/**
 * What the app asks for today. Settings must not show one that nothing uses: Android then has no switch for it. The test compares
 * this with the code.
 */
export const PERMISSION_ROWS: readonly PermissionRow[] = ['camera', 'microphone', 'wifi', 'notifications'];
/** unknown: the phone doesn't say (notifications before Android 13), so nothing is claimed */
export type PermissionState = 'allowed' | 'notAllowed' | 'notNeeded' | 'unknown';

export function allPermissions(p: Record<PermissionRow, boolean | null> & { localNetwork: boolean }): Record<PermissionRow, PermissionState> {
  const of = (granted: boolean | null): PermissionState => (granted === null ? 'unknown' : granted ? 'allowed' : 'notAllowed');
  return { camera: of(p.camera), microphone: of(p.microphone), wifi: p.localNetwork ? of(p.wifi) : 'notNeeded', notifications: of(p.notifications) };
}

export const permissionWords = (s: PermissionState): string | undefined =>
  s === 'allowed' ? PERMISSIONS.allowed : s === 'notAllowed' ? PERMISSIONS.notAllowed : s === 'notNeeded' ? PERMISSIONS.notNeeded : undefined;

// ---- backup ----

/** What Backup.kt asks for. */
export const MIN_PASSWORD = 8;
/** What still stands in the way, in words; null = nothing. '' = nothing is typed yet, so there is nothing to say. */
export function passwordProblem(first: string, second: string): string | null {
  if (first.length < MIN_PASSWORD) return BACKUP.short(MIN_PASSWORD);
  if (second === '') return '';
  return first === second ? null : BACKUP.differ;
}

/** Not once an older file is being replaced: stopped halfway, neither of the two would be left. */
export const canStop = (p: BackupProgress | null): boolean => !(p?.phase === 'save' && p.replaces);

/** 0 to 1, or null while there is no number to show. */
export const partDone = (p: BackupProgress | null): number | null =>
  p === null || !('total' in p) || p.total <= 0 ? null : Math.min(1, p.done / p.total);

export const codeOf = (e: unknown): string => {
  const c = (e as { code?: unknown } | null)?.code;
  return typeof c === 'string' ? c : '';
};

/** Plain words for a job that failed (088). Null = the user stopped it: nothing went wrong. */
export function jobError(code: string): string | null {
  switch (code) {
    case 'E_BACKUP_CANCELLED': return null;
    case 'E_BACKUP_FULL': case 'E_FILE_FULL': case 'E_VAULT_FULL': return JOB.noSpace;
    case 'E_FILE_PICKER': return JOB.noPicker;
    case 'E_BACKUP_PASSWORD': return RESTORE.wrong;
    case 'E_BACKUP_DAMAGED': return RESTORE.damaged;
    case 'E_BACKUP_HALF': return BACKUP.half;
    case 'E_BACKUP_NEWER': return RESTORE.newer;
    case 'E_BACKUP_NOT_BACKUP': return RESTORE.notBackup;
    default: return JOB.failed;
  }
}

// ---- the AI on the phone ----

const formatMB = (b: number) => `${Math.round(b / 1e6)} MB`;
const plainMB = (b: number) => Math.round(b / 1e6);
const percentOf = (done: number, total: number) => (total > 0 ? Math.min(100, Math.floor((done / total) * 100)) : 0);

export type AiAction = 'download' | 'resume' | 'cancel' | 'remove';
export type AiView = {
  model: AiModelInfo | null;
  /** how it stands */
  line: string;
  /** something went wrong the last time */
  bad: boolean;
  /** 0 to 100 while it downloads; null = no bar */
  percent: number | null;
  action: AiAction | null;
  /** half a file is there that can be thrown away */
  canDiscard: boolean;
  /** more than one model, and none is being downloaded */
  canChoose: boolean;
  /** for the row in Settings */
  short: string;
};

/**
 * One model at a time: the one that is downloading, else the chosen one, else the recommended one. `progress` only counts while a
 * download is known to run, so an old event never shows one that isn't there.
 */
export function aiView(o: {
  /** false = this build has no AI at all */
  available: boolean;
  status: AiStatus | null; chosen: AiModelId | null; explain: boolean;
  progress: AiDownloadEvent | null;
  /** Download was pressed and nothing has come back yet */
  starting: AiModelId | null;
  /** in words, about this model */
  error: { modelId: AiModelId; text: string } | null;
}): AiView {
  const S = AI_SETTINGS.state;
  const none = (line: string): AiView => ({ model: null, line, bad: false, percent: null, action: null, canDiscard: false, canChoose: false, short: AI_SETTINGS.short.off });
  if (!o.available) return none(S.noBuild);
  const { status } = o;
  if (!status) return none(S.checking);
  if (!status.supported || status.state === 'unsupported') return none(S.noPhone);
  const running = o.starting !== null || !!status.downloading;
  const live = running && (o.progress?.state === 'downloading' || o.progress?.state === 'verifying') ? o.progress : null;
  const loadingId = live?.modelId ?? status.downloading?.modelId ?? o.starting;
  const model = status.models.find((m) => m.id === (loadingId ?? o.chosen)) ?? status.models.find((m) => m.recommended) ?? status.models[0] ?? null;
  if (!model) return none(S.noPhone);

  const loading = loadingId === model.id;
  const base = { model, bad: false, percent: null, canDiscard: false, canChoose: !loading && status.models.length > 1 };
  if (loading) {
    const short = AI_SETTINGS.short.downloading;
    if (live?.state === 'verifying') return { ...base, line: S.verifying, percent: 100, action: null, short };
    if (!live && !status.downloading) return { ...base, line: S.starting, action: null, short };
    const done = live?.bytes ?? status.downloading?.bytes ?? model.partialBytes;
    const total = live?.total ?? status.downloading?.total ?? model.bytes;
    const percent = percentOf(done, total);
    return { ...base, line: S.downloading(percent, plainMB(done), formatMB(total)), percent, action: 'cancel', short };
  }
  if (model.installed) {
    return { ...base, line: status.stuck ? S.stuck : S.ready(formatMB(status.storageBytes)), bad: !!status.stuck, action: 'remove', short: o.explain ? AI_SETTINGS.short.on : AI_SETTINGS.short.off };
  }
  const half = model.partialBytes > 0;
  const words = half ? S.paused(percentOf(model.partialBytes, model.bytes), plainMB(model.partialBytes), formatMB(model.bytes)) : S.absent;
  const error = o.error?.modelId === model.id ? o.error.text : null;
  // Another one may be there, and then that one writes
  const other = status.models.some((m) => m.installed);
  return {
    ...base, line: error ?? words, bad: error !== null, action: half ? 'resume' : 'download', canDiscard: half,
    short: !other ? AI_SETTINGS.short.none : o.explain ? AI_SETTINGS.short.on : AI_SETTINGS.short.off,
  };
}

/** Glint.depthStatus() */
export type DepthStatus = {
  supported: boolean; installed: boolean; whyNot: null | 'absent' | 'unsupported' | 'failed' | 'hot' | 'memory' | 'slow';
  name: string; maker: string; bytes: number; partialBytes: number; license: string; licenseUrl: string;
  downloading: { bytes: number; total: number } | null; freeBytes: number; metered: boolean;
};
export type DepthDownload = Omit<AiDownloadEvent, 'modelId'>;

/** The depth model is one file that is there or not, so it goes through the same steps and words as a language model. */
const DEPTH_ID = 'depth' as AiModelId;
export function depthView(o: {
  available: boolean; status: DepthStatus | null; progress: DepthDownload | null; starting: boolean;
  /** in words */
  error: string | null;
}): AiView {
  const s = o.status;
  const model = s && ({
    id: DEPTH_ID, name: s.name, maker: s.maker, file: '', bytes: s.bytes, sha256: '', license: s.license, licenseUrl: s.licenseUrl, fewShot: false, gpu: true,
    installed: s.installed, partialBytes: s.partialBytes, recommended: true,
  } satisfies AiModelInfo);
  const v = aiView({
    available: o.available, chosen: null, explain: true,
    status: s && model && ({
      supported: s.supported, state: !s.supported ? 'unsupported' : s.installed ? 'unloaded' : 'absent', modelId: null, backend: null, models: [model],
      downloading: s.downloading && { modelId: DEPTH_ID, ...s.downloading }, freeBytes: s.freeBytes, storageBytes: s.bytes, totalRamBytes: 0, metered: s.metered,
      stuck: false, lastError: null, lastErrorCode: null,
    } satisfies AiStatus),
    progress: o.progress && { ...o.progress, modelId: DEPTH_ID }, starting: o.starting ? DEPTH_ID : null, error: o.error === null ? null : { modelId: DEPTH_ID, text: o.error },
  });
  if (v.action !== 'remove') return v;
  // Removing it can fail, and that must be said while it is still there
  if (o.error !== null) return { ...v, line: o.error, bad: true };
  const why = s?.whyNot === 'failed' ? ROOM_3D.broke : s?.whyNot === 'slow' ? ROOM_3D.slow : null;
  return why ? { ...v, line: why, bad: true, short: AI_SETTINGS.short.off } : v;
}

export const actionWords = (v: AiView): string => {
  if (!v.model || !v.action) return '';
  const left = formatMB(Math.max(0, v.model.bytes - v.model.partialBytes));
  return { download: AI_SETTINGS.download(formatMB(v.model.bytes)), resume: AI_SETTINGS.resume(left), cancel: AI_SETTINGS.cancel, remove: AI_SETTINGS.remove }[v.action];
};
export const sizeOf = (m: Pick<AiModelInfo, 'id' | 'bytes'>): string => `${m.id === 'lfm25-350m-q8' ? AI_SETTINGS.sizes.fast : AI_SETTINGS.sizes.detailed}, ${formatMB(m.bytes)}`;
export const leftOf = (m: Pick<AiModelInfo, 'bytes' | 'partialBytes'>): string => formatMB(Math.max(0, m.bytes - m.partialBytes));
