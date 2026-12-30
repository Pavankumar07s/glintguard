import { useEffect, useState, useSyncExternalStore } from 'react';
import { Animated, AppState, StyleSheet } from 'react-native';

import Glint from '@glint';

import { db } from '../../data';
import { TALK } from '../../data/copyDevice';
import { fx } from '../../fx';
import { Chip, RoundButton, type VoiceState } from '../../parts';
import { viewOf } from '../../data/scanMachine';
import { zeroOf } from '../../scan/live';
import type { RoomScanState } from '../../scan/roomScan';
import { type Captions, usePermission } from '../../shell';
import { turnTo } from '../../springMath';
import { fadeOf, usePresence } from '../../springs';
import { S } from '../../tokens';
import { answerTo, sceneOf } from '../../talk/answers';
import { createTalk, isBusy, type ReadyQuestion, showsChips, type Talk, talkPill, type TalkState } from '../../talk/talk';
import { stopTalking } from '../../voice';
import type { Session } from './session';

const QUESTIONS = Object.keys(TALK.ready) as ReadyQuestion[];

/** The questions are in English. The phone's own kind of it first, then what the spoken prompts use. */
function languages(): string[] {
  let own = '';
  try {
    own = Intl.DateTimeFormat().resolvedOptions().locale;
  } catch {
    // the others are enough
  }
  return [...new Set([...(/^en[-_][A-Za-z]{2}$/.test(own) ? [own.replace('_', '-')] : []), 'en-IN', 'en-US', 'en-GB'])];
}

/** After Android's own question the answer comes a moment before the app is in front again, and only then may it listen. */
function inFrontAgain(): Promise<void> {
  if (AppState.currentState === 'active') return Promise.resolve();
  return new Promise((done) => {
    const end = () => {
      clearTimeout(t);
      sub.remove();
      done();
    };
    const t = setTimeout(end, 5000);
    const sub = AppState.addEventListener('change', (s) => { if (s === 'active') end(); });
  });
}

const speechHere = () => typeof Glint.speechAvailable === 'function' && Glint.speechAvailable();

export type TalkLink = {
  /** a room scan is on, so there is something to ask about */
  on: boolean;
  state: TalkState;
  talk: Talk;
  busy: boolean;
  chips: boolean;
  /** instead of what the pill says; null = nothing */
  pill: string | null;
  /** for the shape in the big button; null = nothing of ours */
  shape: VoiceState | null;
};

/** Talking to the app during a room scan (046 to 049). `on`: a scan is on and this page is in front. */
export function useTalk(session: Session, scan: RoomScanState, captions: Captions, on: boolean): TalkLink {
  const microphone = usePermission('microphone');
  /** read when something happens; the turn itself lives as long as the page */
  const [live] = useState({ captions, ask: microphone.ask });
  useEffect(() => {
    Object.assign(live, { captions, ask: microphone.ask });
  });
  const [talk] = useState(() => createTalk({
    available: speechHere,
    permit: async () => {
      const ok = (await live.ask()) === 'granted';
      await inFrontAgain();
      return ok;
    },
    start: (language) => Glint.startListening(language),
    stop: () => void Glint.stopListening().catch(() => {}),
    cancel: () => void Glint.cancelListening().catch(() => {}),
    languages: languages(),
    answer: (intent) => {
      const s = session.room.get();
      const at = session.target.get();
      const scanId = session.room.scanId();
      const [zero, now] = [zeroOf(s.machine), session.hooks.direction?.now];
      const rec = at ? db.getPlace(at.placeId).rec : null;
      return answerTo(intent, sceneOf(s, rec, at && scanId ? { roomId: at.roomId, scanId } : null, zero && now ? turnTo(zero.bearing, now.bearing) : null));
    },
    pause: () => session.room.send({ type: 'interrupt', why: 'user' }),
    say: (text, about, o) => live.captions.say(text, about, o),
    show: (text) => live.captions.show(text, { who: 'you', stay: true }),
    clear: () => live.captions.clear(),
    hush: stopTalking,
    fx: (name) => fx(name, { about: 'other' }),
    after: (ms, run) => {
      const t = setTimeout(run, ms);
      return () => clearTimeout(t);
    },
    place: () => {
      const m = viewOf(session.room.get().machine);
      return `${m.phase} ${m.at}`;
    },
  }));
  const state = useSyncExternalStore(talk.subscribe, talk.get);

  useEffect(() => {
    const heard = Glint.addListener('onSpeech', talk.event);
    const app = AppState.addEventListener('change', (s) => { if (s === 'background') talk.hidden(); });
    return () => {
      heard.remove();
      app.remove();
      talk.dispose();
    };
  }, [talk]);
  // The scan is over, or another page is in front: the microphone is let go
  useEffect(() => {
    if (!on) talk.close();
  }, [on, talk]);

  const { phase, aloud } = state;
  return {
    on, state, talk, busy: isBusy(phase), chips: on && showsChips(phase), pill: on ? talkPill(phase) : null,
    // Shown but not said: the shape stays quiet too
    shape: phase === 'listening' ? 'listen' : phase === 'thinking' ? 'think' : phase === 'answering' && aloud ? 'talk' : null,
  };
}

export function TalkButton({ link }: { link: TalkLink }) {
  const listening = link.state.phase === 'listening';
  return <RoundButton icon="mic" label={listening ? TALK.done : TALK.button} on={listening} sound={listening ? 'tap' : null} onPress={link.talk.tap} />;
}

/** The two ready-made questions, above the words. */
export function TalkChips({ link }: { link: TalkLink }) {
  const [s, here] = usePresence(link.chips, 'mvc');
  if (!here) return null;
  return (
    <Animated.View
      pointerEvents={link.chips ? 'box-none' : 'none'} importantForAccessibility={link.chips ? 'auto' : 'no-hide-descendants'}
      style={[styles.chips, { opacity: fadeOf(s), transform: [{ translateY: s.value.interpolate({ inputRange: [0, 1], outputRange: [16, 0] }) }] }]}
    >
      {QUESTIONS.map((q) => <Chip key={q} camera label={TALK.ready[q].label} sound="tap" onPress={() => link.talk.choose(q)} />)}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  chips: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 8, marginBottom: 20, paddingHorizontal: S.side },
});
