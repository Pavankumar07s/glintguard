// The steps of an update: look, download, check, install. Pure, over what index.ts hands it: Node runs it (tools/r3-update.test.mjs).
//
// By itself it only looks and downloads, and only while a quiet page is in front (setQuiet). It never installs by itself while
// the app is open: that takes "Update now", or "Install by itself" and the app put away with nothing running (AppUpdate.kt, arm).
import type { UpdateEvent, UpdateOffer, UpdateStatus } from '@glint';

import {
  due, GO_ON_MS, isRefusal, isTooNew, percentOf, type Problem, problemOf, readSaved, readUpdate, type Saved, stillTrue, type UpdateState,
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
} from './rules.ts';

export type Native = {
  status(): UpdateStatus;
  look(): Promise<string | null>;
  have(o: UpdateOffer): { ready: boolean; bytes: number };
  tidy(keep: UpdateOffer | null): Promise<void>;
  download(o: UpdateOffer, wifiOnly: boolean): Promise<void>;
  stop(): void;
  openSetting(): boolean;
  install(o: UpdateOffer): Promise<void>;
  arm(o: UpdateOffer): boolean;
};

export type UpdaterDeps = {
  /** null = a build without it */
  native: Native | null;
  read: () => string | null;
  write: (text: string) => void;
  now: () => number;
  after: (ms: number, fn: () => void) => void;
  /** the two switches */
  wants: () => { look: boolean; install: boolean };
  /** a scan is open, a backup, an export or a delete runs, or a room waits for its distances, which only live in memory */
  busy: () => boolean;
  /** a scan was paused and waits to be carried on */
  paused: () => boolean;
  /** everything that was changed is stored; false = something couldn't be */
  store: () => Promise<boolean>;
};

/** After a download that broke off by itself: not again straight away. */
const AGAIN_MS = 30 * 60 * 1000;
/**
 * Android has the file, and nothing was heard of it for so long while the app was in front: the button comes back. The install itself is
 * left alone, because Android may still be checking the file. Pressing the button again starts a new one, and that ends the old one.
 */
const ANSWER_MS = 5 * 60 * 1000;

const codeOf = (e: unknown): string => {
  const c = (e as { code?: unknown } | null)?.code;
  return typeof c === 'string' ? c : '';
};

export type Updater = ReturnType<typeof createUpdater>;

export function createUpdater(d: UpdaterDeps) {
  const { native } = d;
  let saved: Saved = readSaved(null);
  let state: UpdateState = {
    kind: 'none', versionName: '', stage: 'idle', offer: null, bytes: 0, problem: null, needsSetting: false, allowed: false, canAlone: false,
    tooNew: false, answered: null, news: null, line: false,
  };
  const listeners = new Set<() => void>();
  let quiet = false;
  let running = false;
  let front = true;
  /** the app was just started or came back: the only moments at which an "Update now" that needed the setting may go on */
  let back = false;
  /** the person paused it: not by itself again until the app is started again */
  let held = false;
  /** a scan was opened during a download, or an AI model was wanted */
  let cutOff = false;
  /** mobile data was allowed for this offer */
  let anyNet = false;
  /** the download that runs was asked for by hand */
  let byHand = false;
  let notBefore = 0;
  /** goes up with every install and every answer, so that an old clock can't end a new one */
  let turn = 0;
  /** Android has the file and its last word is still to come */
  let waiting = false;

  function put(patch: Partial<UpdateState>) {
    const next = { ...state, ...patch };
    // While it looks again, the line stays as it is
    next.line = (next.stage === 'ready' || (next.stage === 'looking' && state.line)) && next.offer !== null && next.offer.versionCode !== saved.hidden && next.news === null;
    state = next;
    [...listeners].forEach((l) => l());
  }
  function keep(patch: Partial<Saved>) {
    saved = { ...saved, ...patch };
    d.write(JSON.stringify(saved));
  }
  const on = () => native !== null && state.kind === 'release';
  const isWorking = () => !['idle', 'found', 'ready'].includes(state.stage);
  /** Where an offer stands when nothing is being done with it. The system may empty the cache at any time. */
  function rest(offer: UpdateOffer | null): Pick<UpdateState, 'stage' | 'offer' | 'bytes'> {
    if (!offer || !native) return { stage: 'idle', offer: null, bytes: 0 };
    const h = native.have(offer);
    return { stage: h.ready ? 'ready' : 'found', offer, bytes: h.bytes };
  }

  function cut() {
    if (state.stage !== 'downloading') return;
    cutOff = true;
    native?.stop();
  }

  function start() {
    if (!native) return;
    const me = native.status();
    put({ kind: me.kind, versionName: me.versionName, allowed: me.allowed, canAlone: me.sdk >= 31 });
    if (me.kind !== 'release') return; // nothing is read, written or asked
    saved = readSaved(d.read());
    const updated = saved.ran !== null && me.versionCode > saved.ran;
    const news = updated ? { versionName: me.versionName, notes: saved.offer?.versionCode === me.versionCode ? saved.offer.notes : [] } : saved.news;
    const offer = saved.offer && saved.offer.versionCode > me.versionCode ? saved.offer : null;
    const needs = isTooNew(saved.needs, me) ? saved.needs : null; // Android was updated, or the app
    keep({ ran: me.versionCode, news, offer, needs });
    put({ ...rest(offer), answered: saved.answered, news, tooNew: needs !== null });
    back = true;
    // The pages were loaded again while it downloaded: wait for that one
    if (me.downloading !== null && offer && me.downloading === offer.sha256) void download({ any: false, loud: false });
    else {
      if (me.downloading !== null) native.stop();
      void native.tidy(offer).catch(() => {});
    }
    tick();
  }

  /** What may be done by itself now. */
  function tick() {
    if (!on() || !native || !quiet || running || !front || isWorking() || d.busy()) return;
    const me = native.status();
    if (back) {
      back = false;
      const { goOn } = saved;
      if (goOn) {
        keep({ goOn: null });
        const age = d.now() - goOn.at;
        if (me.allowed && age >= 0 && age < GO_ON_MS && state.stage === 'ready' && state.offer?.versionCode === goOn.versionCode) return void install();
      }
    }
    if (!me.online || me.modelDownload) return;
    const wanted = d.wants().look;
    if (wanted && due(d.now(), saved.looked)) return void look(false);
    if (!wanted && !(cutOff && byHand)) return; // one that was asked for by hand and cut off goes on all the same
    const { offer } = state;
    if (state.stage !== 'found' || !offer || held || saved.refused === offer.sha256) return;
    if (!cutOff && d.now() < notBefore) return;
    if (me.metered && !anyNet) return;
    void download({ any: anyNet, loud: cutOff && byHand });
  }

  /** By itself nothing is said when it fails; asked for by hand (`loud`) every end has words. */
  async function look(loud: boolean): Promise<void> {
    if (!on() || !native || isWorking()) return;
    const me = native.status();
    if (!me.online) {
      if (loud) put({ problem: 'offline' });
      return;
    }
    const before = state;
    put({ stage: 'looking', problem: null });
    keep({ looked: d.now() }); // also when it fails: once a day is once a day
    let problem: Problem | null = null;
    try {
      const a = readUpdate(await native.look(), me);
      if (a.is === 'bad') problem = 'noAnswer';
      else {
        keep({ answered: d.now(), needs: a.is === 'tooNew' ? a.needs : null });
        const offer = a.is === 'offer' ? a.offer : null; // one that is no longer named was taken back: it goes, too
        if (offer?.sha256 !== state.offer?.sha256) {
          anyNet = false;
          held = false;
          notBefore = 0;
          waiting = false; // what Android still says about the old one is no longer news
          await native.tidy(offer).catch(() => {});
        }
        keep({ offer });
      }
    } catch {
      problem = 'noAnswer';
    }
    const sameFile = saved.offer !== null && saved.offer.sha256 === before.offer?.sha256;
    put({
      ...rest(saved.offer), answered: saved.answered, needsSetting: false, tooNew: saved.needs !== null, problem: problem && loud ? problem : stillTrue(before.problem, sameFile),
    });
    tick();
  }

  async function download(o: { any: boolean; loud: boolean }): Promise<void> {
    const { offer } = state;
    if (!on() || !native || !offer || isWorking()) return;
    if (o.loud) {
      const me = native.status();
      if (!me.online) return put({ problem: 'offline' });
      if (me.modelDownload) return put({ problem: 'busy' }); // never two at once
    }
    held = false;
    cutOff = false;
    anyNet = o.any;
    byHand = o.loud;
    put({ stage: 'downloading', problem: null, needsSetting: false });
    try {
      await native.download(offer, !o.any);
      if (saved.refused === offer.sha256) keep({ refused: null });
      put(rest(offer));
    } catch (e) {
      const code = codeOf(e);
      if (isRefusal(code)) keep({ refused: offer.sha256 });
      notBefore = d.now() + AGAIN_MS;
      const what = problemOf(code);
      put({ ...rest(offer), problem: what === 'stopped' && !o.loud ? null : what });
    }
    tick();
  }

  function wait(mine: number) {
    d.after(ANSWER_MS, () => {
      if (mine === turn && state.stage === 'installing') put(rest(state.offer));
    });
  }

  async function install(): Promise<void> {
    const { offer } = state;
    if (!on() || !native || !offer || state.stage !== 'ready') return;
    if (running || d.busy() || native.status().modelDownload) return put({ problem: 'busy' });
    const mine = ++turn;
    put({ stage: 'installing', problem: null, needsSetting: false });
    try {
      if (!(await d.store())) return put({ ...rest(offer), problem: 'unsaved' });
      if (!native.status().allowed) return put({ ...rest(offer), needsSetting: true, allowed: false });
      waiting = true;
      await native.install(offer);
      wait(mine);
    } catch (e) {
      waiting = false;
      const code = codeOf(e);
      if (isRefusal(code)) keep({ refused: offer.sha256 });
      put({ ...rest(offer), allowed: native.status().allowed, needsSetting: code === 'E_UPDATE_ALLOW', problem: code === 'E_UPDATE_ALLOW' ? null : code === 'E_UPDATE_BUSY' ? 'busy' : problemOf(code) });
    }
  }

  return {
    get: () => state,
    subscribe(fn: () => void) {
      listeners.add(fn);
      return () => { listeners.delete(fn); };
    },
    start,
    /** News from AppUpdate.kt. */
    heard(e: UpdateEvent) {
      if (e.state !== 'install') {
        if ((state.stage !== 'downloading' && state.stage !== 'checking') || !state.offer) return;
        // Three times a second something comes, and every page that shows it would be drawn again: only when there is something to see
        const { size } = state.offer;
        if (e.state !== state.stage || percentOf(e.bytes, size) !== percentOf(state.bytes, size)) put({ stage: e.state, bytes: e.bytes });
        return;
      }
      if (!waiting) return;
      turn++; // it was heard: the clock ends
      if (e.result === 'asking') return; // Android says how it went, however long the person reads
      waiting = false;
      if (state.stage === 'installing' || state.stage === 'ready') put({ ...rest(state.offer), problem: e.result === 'cancelled' ? null : e.result });
    },
    /** A page is in front on which a look or a download disturbs nothing. */
    setQuiet(is: boolean) {
      quiet = is;
      tick();
    },
    /** A scan, a sweep, the way to a find, a safety panel: whatever is on its way waits until a quiet page is back. */
    setRunning(is: boolean) {
      if (running === is) return;
      running = is;
      if (is) cut();
      tick();
    },
    /** News of an AI model's download. It goes first, and the update waits until it has ended. */
    modelDownload(runs: boolean) {
      if (runs) cut();
      else tick();
    },
    shown() {
      front = true;
      if (!on() || !native) return;
      back = true;
      const { allowed } = native.status();
      const now = { allowed, needsSetting: state.needsSetting && !allowed };
      if (isWorking()) put(now);
      else put({ ...now, ...rest(state.offer), problem: stillTrue(state.problem, true) }); // "No internet" may be over
      if (state.stage === 'installing' && waiting) wait(turn); // back from Android's question: its answer is on the way
      tick();
    },
    /** Put away: with "Install by itself" Android gets the job to do it later. Coming back takes it back (AppUpdate.kt). */
    async hidden(): Promise<void> {
      front = false;
      const { offer } = state;
      const nothingOpen = quiet; // as it was when it was put away: App lock covers the pages a moment later
      const may = () => on() && !front && nothingOpen && !running && state.stage === 'ready' && d.wants().install && !d.busy() && !d.paused();
      if (!native || !offer || !may() || saved.refused === offer.sha256) return;
      const me = native.status();
      if (!me.quiet || me.modelDownload || !(await d.store()) || !may()) return;
      native.arm(offer);
    },
    /** "Look for updates" was switched: it takes effect now. */
    switched() {
      if (!d.wants().look && state.stage === 'downloading' && !byHand) native?.stop();
      tick();
    },
    look: () => look(true),
    /** `any`: also on a connection that may cost money, which was asked about first */
    download: (any: boolean) => download({ any, loud: true }),
    pause() {
      if (state.stage !== 'downloading') return;
      held = true;
      native?.stop();
    },
    install,
    /** Android's page for "install unknown apps". The update goes on when they come back. */
    openSetting() {
      const { offer, needsSetting } = state;
      if (!native || !on()) return;
      back = false;
      // From the switch "Install by itself" it is opened too: then nothing goes on
      keep({ goOn: offer && needsSetting ? { versionCode: offer.versionCode, at: d.now() } : null });
      if (native.openSetting()) return;
      keep({ goOn: null });
      put({ problem: 'noSetting' });
    },
    /** The line on the first page, for this version. */
    putAway() {
      if (!state.offer) return;
      keep({ hidden: state.offer.versionCode });
      put({});
    },
    /** "Updated to" is on the screen: the next start doesn't say it again. False = it was said already. */
    newsShown(): boolean {
      if (!saved.news) return false;
      keep({ news: null });
      return true;
    },
    newsClosed: () => put({ news: null }),
    /** The way to the internet that is there now may cost money. */
    metered(): boolean {
      const me = native?.status();
      return !me || (me.online && me.metered);
    },
  };
}
