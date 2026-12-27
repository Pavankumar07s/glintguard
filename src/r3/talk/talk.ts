// One turn of talking to the app (046 to 049): a tap, listening, what was said, the answer. It never listens by itself: every
// turn begins with a tap, and ends with the microphone let go. No React and no React Native: tested in Node
// (tools/r3-device.test.mjs). The words are kept only for as long as they are on the screen, and never logged.
import type { SpeechEvent } from '@glint';

import type { About } from '../fxRules';
import type { FxName } from '../tokens';
import type { Answer } from './answers';
import type { Intent } from './intents';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { TALK } from '../data/copyDevice.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { LINE_STAYS, wordTimes } from '../shell/captionTiming.ts';
// @ts-ignore TS5097: Node's type stripping needs the extension; Metro and tsc resolve it the same way
import { heard, spokenWords } from './intents.ts';

/** missed: nothing understood. refused: no permission. busy: a call or another app has it. unable: this phone can't. */
export type TalkPhase = 'off' | 'asking' | 'opening' | 'listening' | 'thinking' | 'answering' | 'missed' | 'refused' | 'busy' | 'unable';
export type ReadyQuestion = keyof typeof TALK.ready;
export type TalkState = {
  phase: TalkPhase;
  /** the answer is being said aloud, not only shown */
  aloud: boolean;
};

export type TalkDeps = {
  /** the phone can turn speech into text by itself */
  available: () => boolean;
  /** Android's own question, at the first tap. True once the app is in front again and may listen */
  permit: () => Promise<boolean>;
  start: (language: string) => Promise<void>;
  /** the user has finished speaking */
  stop: () => void;
  cancel: () => void;
  /** tried in this order when the phone lacks one */
  languages: readonly string[];
  answer: (intent: Intent) => Answer;
  pause: () => void;
  /** shows a line, and says it if the settings allow. True = aloud */
  say: (text: string, about: About, options: { quiet?: string; stay?: boolean }) => boolean;
  /** what the user said, in light green */
  show: (text: string) => void;
  clear: () => void;
  /** the app must not hear itself */
  hush: () => void;
  fx: (name: FxName) => void;
  after: (ms: number, run: () => void) => () => void;
  /** where the scan is: a line of the scan that waited is only said when this hasn't changed */
  place: () => string;
};

/** The ready-made questions stay this long when nothing came out of a turn. */
export const CHIPS_MS = 10_000;
/** The longest a question stays alone on the screen before its answer. */
const READ_MS = 2600;

export const isBusy = (p: TalkPhase) => p === 'opening' || p === 'listening' || p === 'thinking' || p === 'answering';
/** 047 and 049, and when the microphone can't be used. */
export const showsChips = (p: TalkPhase) => ['opening', 'listening', 'missed', 'refused', 'busy', 'unable'].includes(p);
/** Null = the pill keeps what the scan says. */
export function talkPill(p: TalkPhase): string | null {
  switch (p) {
    case 'listening': case 'thinking': case 'answering': case 'missed': case 'refused': case 'busy': case 'unable': return TALK[p];
    default: return null;
  }
}

export type Talk = ReturnType<typeof createTalk>;

export function createTalk(deps: TalkDeps) {
  let state: TalkState = { phase: 'off', aloud: false };
  const listeners = new Set<() => void>();
  /** goes up when a turn ends, so nothing of an old one arrives in a new one */
  let turn = 0;
  let stopTimer: (() => void) | null = null;
  /** a result of the recogniser is still to come */
  let waiting = false;
  let language = 0;
  let loud = 0;
  let shown = 0;
  let held: { text: string; about: About; quiet?: string; place: string } | null = null;
  let over = false;

  function put(phase: TalkPhase, aloud = false) {
    state = { phase, aloud };
    if (phase !== 'listening') loud = 0;
    if (!over) [...listeners].forEach((l) => l());
  }
  function later(ms: number, run: () => void) {
    const mine = turn;
    stopTimer?.();
    stopTimer = deps.after(ms, () => { if (mine === turn && !over) run(); });
  }
  function letGo() {
    turn++;
    stopTimer?.();
    stopTimer = null;
    if (waiting) deps.cancel();
    waiting = false;
  }

  /** The end of a turn: the scan has its line back. */
  function end() {
    letGo();
    if (state.phase === 'off') return;
    deps.clear();
    put('off');
    const h = held;
    held = null;
    if (h && h.place === deps.place()) deps.say(h.text, h.about, { quiet: h.quiet });
  }

  /** Nothing came of it: the two ready-made questions, for a while. */
  function without(phase: 'missed' | 'refused' | 'busy' | 'unable') {
    letGo();
    deps.fx('no');
    put(phase);
    deps.say(phase === 'missed' ? TALK.sorry : TALK.tapOne, 'other', { stay: true });
    later(CHIPS_MS, end);
  }

  async function listen() {
    const mine = turn;
    waiting = true;
    try {
      await deps.start(deps.languages[language] ?? '');
    } catch (e) {
      if (mine !== turn || over) return;
      waiting = false;
      const code = (e as { code?: unknown } | null)?.code;
      if (code === 'E_SPEECH_PERMISSION') without('refused');
      else if (code === 'E_SPEECH_LANGUAGE') otherLanguage();
      else without('unable');
    }
  }
  function otherLanguage() {
    language++;
    if (language < deps.languages.length) return void listen();
    language = 0;
    without('unable');
  }

  async function open() {
    letGo();
    held = null;
    if (!deps.available()) return without('unable');
    const mine = turn;
    put('asking');
    const allowed = await deps.permit().catch(() => false);
    if (mine !== turn || over) return;
    if (!allowed) return without('refused');
    deps.hush();
    deps.clear();
    put('opening');
    deps.fx('listen');
    void listen();
  }

  /** The question on the screen for as long as it takes to read, then its answer. */
  function ask(question: string, intent: Intent | null) {
    letGo();
    deps.hush();
    put('thinking');
    deps.show(question);
    later(Math.min(READ_MS, wordTimes(question).end * 1000 + 500), () => {
      if (!intent) return without('missed');
      const a = deps.answer(intent);
      if (a.act === 'pause') deps.pause();
      deps.fx('tick');
      put('answering', deps.say(a.text, a.about, {}));
      later((wordTimes(a.text).end + LINE_STAYS) * 1000, end);
    });
  }

  return {
    get: () => state,
    subscribe(fn: () => void) {
      listeners.add(fn);
      return () => { listeners.delete(fn); };
    },
    /** 0 to 1, how loud it hears you, smooth enough to draw. Read it once a frame. */
    level: () => (shown += (loud - shown) * 0.35),

    /** The microphone button: begins a turn; while it listens, "I have finished". */
    tap() {
      if (state.phase === 'asking') return;
      if (state.phase === 'opening') return end();
      if (state.phase !== 'listening') return void open();
      put('thinking');
      deps.stop();
    },
    /** One of the ready-made questions. */
    choose: (q: ReadyQuestion) => ask(TALK.ready[q].question, q),
    /** Back, another page, the end of the scan. While Android asks for the microphone the app only looks hidden. */
    close: end,
    hidden() {
      if (state.phase !== 'asking') end();
    },

    /** onSpeech */
    event(e: SpeechEvent) {
      if (!waiting || over) return;
      switch (e.kind) {
        case 'ready':
          if (state.phase === 'opening') put('listening');
          return;
        case 'level':
          if (state.phase === 'listening') loud = Math.min(1, Math.max(0, e.level));
          return;
        case 'partial':
          return; // the whole sentence comes in a moment, and words that change can't be read
        case 'end':
          if (state.phase === 'listening') put('thinking');
          return;
        case 'final': {
          waiting = false;
          const h = heard(e.text, e.alternatives);
          return ask(spokenWords(h.text), h.intent);
        }
        case 'error':
          waiting = false;
          if (e.code === 'language') return otherLanguage();
          if (e.code === 'stopped') return end();
          return without(e.code === 'permission' ? 'refused' : e.code === 'microphone' || e.code === 'busy' ? 'busy' : 'missed');
      }
    },

    /**
     * Every line of the scan goes through here. During a turn it waits: the app must not talk into its own microphone, or over
     * the answer. Only the newest waits, and only for as long as the scan is where it was.
     */
    line(text: string, about: About, quiet?: string) {
      if (isBusy(state.phase)) held = { text, about, quiet, place: deps.place() };
      else deps.say(text, about, { quiet });
    },
    dispose() {
      letGo();
      over = true;
      listeners.clear();
    },
  };
}
