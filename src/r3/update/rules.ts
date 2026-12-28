// New versions of the app: reading update.json, when to look, what is remembered, and what is said. Pure: Node runs it directly
// (tools/r3-update.test.mjs). What the phone does is in AppUpdate.kt, which checks everything about the file again by itself.
import type { UpdateOffer, UpdateStatus } from '@glint';

// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { UPDATES } from '../data/copySettings.ts';

const DAY = 24 * 60 * 60 * 1000;

// ---- update.json ----

/** The same as APK_ADDRESS in AppUpdate.kt: a file of a release of this repository, nothing else. */
export const APK_ADDRESS = /^https:\/\/github\.com\/Pavankumar07s\/glintguard\/releases\/download\/[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*\.apk$/;
export const APK_MAX = 300_000_000;
const TEXT_MAX = 16 * 1024;
const NOTES = 4;
const NOTE_MAX = 120;

export type Answer =
  | { is: 'offer'; offer: UpdateOffer }
  /** nothing newer */
  | { is: 'none' }
  /** there is one, for a newer Android than this */
  | { is: 'tooNew'; needs: Needs }
  /** it can't be used, so it is as if it were not there */
  | { is: 'bad' };

/** A version that this phone's Android is too old for. */
export type Needs = { versionCode: number; minSdk: number };
export const isTooNew = (n: Needs | null, me: Pick<UpdateStatus, 'versionCode' | 'sdk'>): boolean => n !== null && n.versionCode > me.versionCode && n.minSdk > me.sdk;

const whole = (x: unknown, max: number): x is number => typeof x === 'number' && Number.isInteger(x) && x > 0 && x <= max;

/** Notes are only words. One that is off must not keep back a version that repairs something. */
function notesOf(x: unknown): string[] {
  if (!Array.isArray(x)) return [];
  const clean = x.filter((n): n is string => typeof n === 'string').map((n) => n.replace(/[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069\s]+/g, ' ').trim()).filter(Boolean);
  return clean.slice(0, NOTES).map((n) => (n.length > NOTE_MAX ? `${n.slice(0, NOTE_MAX - 1).trimEnd()}…` : n));
}

/** What update.json says to this phone. null = there is no such file. */
export function readUpdate(text: string | null, me: Pick<UpdateStatus, 'package' | 'versionCode' | 'sdk'>): Answer {
  if (text === null) return { is: 'none' };
  if (text.length > TEXT_MAX) return { is: 'bad' };
  let x: Record<string, unknown>;
  try {
    x = JSON.parse(text);
  } catch {
    return { is: 'bad' };
  }
  if (typeof x !== 'object' || x === null || x.schema !== 1 || x.package !== me.package) return { is: 'bad' };
  const { versionCode, versionName, minSdk, apk, size, sha256 } = x;
  if (!whole(versionCode, 2 ** 31 - 1) || !whole(minSdk, 1000) || !whole(size, APK_MAX)) return { is: 'bad' };
  if (typeof versionName !== 'string' || !/^\d[0-9A-Za-z.-]{0,19}$/.test(versionName)) return { is: 'bad' };
  if (typeof apk !== 'string' || !APK_ADDRESS.test(apk) || typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256)) return { is: 'bad' };
  if (versionCode <= me.versionCode) return { is: 'none' };
  if (minSdk > me.sdk) return { is: 'tooNew', needs: { versionCode, minSdk } };
  return { is: 'offer', offer: { versionCode, versionName, minSdk, apk, size, sha256, notes: notesOf(x.notes) } };
}

// ---- what is remembered ----

export type Saved = {
  /** when GitHub was asked by itself or by hand, whatever came of it */
  looked: number | null;
  /** when it gave an answer that could be read */
  answered: number | null;
  offer: UpdateOffer | null;
  /** instead of an offer: the newest version is not for this Android */
  needs: Needs | null;
  /** the version whose line on the first page was put away */
  hidden: number | null;
  /** the sha256 of a file that failed its checks: never downloaded again by itself */
  refused: string | null;
  /** the versionCode that ran last: a higher one now = there was an update */
  ran: number | null;
  /** "Updated to", until it was on the screen */
  news: { versionName: string; notes: readonly string[] } | null;
  /** "Update now" was pressed and Android's setting was opened for it. On some phones Android stops the app when it is changed */
  goOn: { versionCode: number; at: number } | null;
};
const NOTHING: Saved = { looked: null, answered: null, offer: null, needs: null, hidden: null, refused: null, ran: null, news: null, goOn: null };

/** Damaged or missing = as if nothing had been remembered. */
export function readSaved(text: string | null): Saved {
  try {
    const x = JSON.parse(text ?? '{}');
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
    const o = x.offer;
    // It goes through the same door as update.json, so nothing gets in that the reader would refuse
    const again = o ? readUpdate(JSON.stringify({ ...o, schema: 1, package: 'x' }), { package: 'x', versionCode: 0, sdk: 1000 }) : null;
    return {
      looked: num(x.looked), answered: num(x.answered), offer: again?.is === 'offer' ? again.offer : null,
      needs: num(x.needs?.versionCode) !== null && num(x.needs?.minSdk) !== null ? { versionCode: x.needs.versionCode, minSdk: x.needs.minSdk } : null, hidden: num(x.hidden),
      refused: typeof x.refused === 'string' ? x.refused : null, ran: num(x.ran),
      news: typeof x.news?.versionName === 'string' ? { versionName: x.news.versionName, notes: notesOf(x.news.notes) } : null,
      goOn: num(x.goOn?.versionCode) !== null && num(x.goOn?.at) !== null ? { versionCode: x.goOn.versionCode, at: x.goOn.at } : null,
    };
  } catch {
    return NOTHING;
  }
}

/** Once a day. A clock that was turned back must not stop it for good. */
export const due = (now: number, looked: number | null): boolean => looked === null || now - looked >= DAY || looked - now > 60_000;

/** "Up to date" is only true for as long as the answer is fresh. */
const FRESH = 3 * DAY;
/** Time to find the switch on Android's page. After that "Update now" must be pressed again. */
export const GO_ON_MS = 10 * 60 * 1000;

/**
 * The pages on which something runs or must not be disturbed: no look, no download, no install. A new page counts as one of them
 * until it is named here.
 */
export const somethingRuns = (path: string): boolean => !/^\/($|settings$|r3\/(places|home|photos|report|hand|place|room)(\/|$))/.test(path);

// ---- how it stands ----

export type Problem = 'offline' | 'noAnswer' | 'tooNew' | 'space' | 'stopped' | 'damaged' | 'notOurs' | 'notNewer' | 'busy' | 'unsaved' | 'blocked' | 'refused' | 'noSetting';

/** What a failed step is called. Null = it was stopped on purpose, or the Wi-Fi went away: nothing to say. */
export function problemOf(code: string): Problem | null {
  switch (code) {
    case 'E_UPDATE_STOPPED': case 'E_UPDATE_WIFI': case 'E_UPDATE_BUSY': return null;
    case 'E_UPDATE_NET': return 'stopped';
    case 'E_UPDATE_SPACE': return 'space';
    case 'E_UPDATE_FILE': case 'E_UPDATE_GONE': return 'damaged';
    case 'E_UPDATE_SIGNER': case 'E_UPDATE_PACKAGE': case 'E_UPDATE_BAD': return 'notOurs';
    case 'E_UPDATE_OLD': return 'notNewer';
    case 'E_UPDATE_SDK': return 'tooNew';
    default: return 'refused';
  }
}
/** The file itself is wrong: AppUpdate.kt has deleted it, and it isn't downloaded again by itself. */
export const isRefusal = (code: string): boolean => ['E_UPDATE_FILE', 'E_UPDATE_SIGNER', 'E_UPDATE_PACKAGE', 'E_UPDATE_BAD', 'E_UPDATE_OLD', 'E_UPDATE_SDK'].includes(code);

/** What went wrong with the file itself, or when Android was given it: that stays true for as long as it is the same file. The rest passes. */
const OF_FILE: readonly Problem[] = ['damaged', 'notOurs', 'notNewer', 'tooNew', 'space', 'blocked', 'refused'];
export const stillTrue = (p: Problem | null, sameFile: boolean): Problem | null => (p !== null && sameFile && OF_FILE.includes(p) ? p : null);

export type UpdateState = {
  /** none: a build without the native part */
  kind: UpdateStatus['kind'] | 'none';
  /** the one that runs now */
  versionName: string;
  stage: 'idle' | 'looking' | 'found' | 'downloading' | 'checking' | 'ready' | 'installing';
  offer: UpdateOffer | null;
  /** of the offer, on this phone */
  bytes: number;
  problem: Problem | null;
  /** Android's setting must be changed first */
  needsSetting: boolean;
  /** Android's setting is on: "install unknown apps" for this app */
  allowed: boolean;
  /** this Android may install without a question, so "Install by itself" can work (12 and later) */
  canAlone: boolean;
  /** there is a newer version, but not for this Android */
  tooNew: boolean;
  answered: number | null;
  /** there was an update, and it wasn't said yet */
  news: Saved['news'];
  /** the line on the first page */
  line: boolean;
};

export type UpdateView = {
  /** in the settings row */
  short: string | undefined;
  line: string;
  bad: boolean;
  /** 0 to 100 while it downloads; null = no bar */
  percent: number | null;
  action: 'look' | 'download' | 'pause' | 'install' | 'setting' | null;
  button: string;
  /** "Check now" as a second button */
  canLook: boolean;
  /** What is new. Only once the file has passed its checks: until then anyone who can change update.json could write here. */
  notes: readonly string[];
};

export const percentOf = (bytes: number, size: number): number => Math.min(100, Math.floor((bytes / size) * 100));
const mb = (b: number) => `${Math.max(1, Math.round(b / 1e6))} MB`;
export const leftToGet = (s: Pick<UpdateState, 'offer' | 'bytes'>): string => mb(Math.max(0, (s.offer?.size ?? 0) - s.bytes));

export function updateView(s: UpdateState, now: number): UpdateView {
  const W = UPDATES;
  const base = { bad: false, percent: null, action: null, button: '', canLook: false, notes: [] } as const;
  if (s.kind === 'test') return { ...base, short: W.short.test, line: W.state.test };
  if (s.kind !== 'release') return { ...base, short: W.short.off, line: W.state.notSetUp };
  const bad = s.problem !== null;
  const wrong = s.problem === null ? null : W.problem[s.problem];
  if (s.stage === 'looking') return { ...base, short: W.short.looking, line: W.state.looking };
  const { offer } = s;
  if (!offer) {
    if (s.tooNew) return { ...base, bad, short: undefined, line: wrong ?? W.problem.tooNew, action: 'look', button: W.look };
    const fresh = s.answered !== null && now - s.answered < FRESH && s.answered - now < DAY;
    return {
      ...base, bad, short: fresh ? W.short.upToDate : undefined, line: wrong ?? (fresh ? W.state.upToDate : W.state.unknown), action: 'look', button: W.look,
    };
  }
  const percent = percentOf(s.bytes, offer.size);
  switch (s.stage) {
    case 'downloading':
      return { ...base, short: W.short.downloading(percent), line: W.state.downloading(offer.versionName, percent), percent, action: 'pause', button: W.pause };
    case 'checking': return { ...base, short: W.short.downloading(100), line: W.state.checking, percent: 100 };
    case 'installing': return { ...base, short: W.short.installing, line: W.state.installing, notes: offer.notes };
    case 'ready': return {
      ...base, bad, short: bad ? W.short.failed : W.short.ready, line: wrong ?? (s.needsSetting ? W.state.setting : W.state.ready(offer.versionName)),
      action: s.needsSetting ? 'setting' : 'install', button: s.needsSetting ? W.setting : W.install, canLook: true, notes: offer.notes,
    };
    default: return {
      ...base, bad, short: bad ? W.short.failed : W.short.found(offer.versionName),
      line: wrong ?? (s.bytes > 0 ? W.state.paused(offer.versionName, percent) : W.state.found(offer.versionName)),
      action: 'download', button: s.bytes > 0 ? W.resume(leftToGet(s)) : W.download(mb(offer.size)), canLook: true,
    };
  }
}
