import { router, useIsFocused, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { settings } from '@/lib/settings';

import { ONBOARDING, SCAN } from '../../data/copy';
import { fx } from '../../fx';
import { Press, Txt } from '../../parts';
import { useBack, useCaptions } from '../../shell';
import { useReducedMotion, useSpring } from '../../springs';
import { K } from '../../tokens';
import { stopTalking } from '../../voice';
import { links } from '../links';
import { type Choice, Choices } from './Choices';
import { GrowButton, Shade, TopRow } from './Chrome';
import { FindScene } from './FindScene';
import { LensScene } from './LensScene';
import { LogoOpen } from './LogoOpen';
import { RoomScene } from './RoomScene';
import { FRAMED, HOLE, LENS_Y, stagePlace } from './scene';
import {
  BUTTON_AFTER, isAfter, LOGO, mainLabel, nextStep, settingsAtEnd, type Step, stepBefore, type Told, WHERE, type Where, WORDS_AFTER, wordsOf,
} from './steps';
import { TellScene } from './TellScene';
import { Words } from './Words';

const TELL: readonly Choice<Told>[] = [
  { key: 'quiet', icon: 'touch', title: ONBOARDING.tell.quiet, sub: ONBOARDING.tell.quietSub },
  { key: 'loud', icon: 'voice', title: ONBOARDING.tell.loud, sub: ONBOARDING.tell.loudSub },
];
const PLACES: readonly Choice<Where>[] = [
  { key: 'hotel', icon: 'hotel', title: ONBOARDING.where.hotel, sub: ONBOARDING.where.hotelSub },
  { key: 'house', icon: 'house', title: ONBOARDING.where.house, sub: ONBOARDING.where.houseSub },
  { key: 'changing', icon: 'shop', title: ONBOARDING.where.changing, sub: ONBOARDING.where.changingSub },
];
/** From the top of the words to what is under them, at the design's text size. */
const WORDS_HIGH: Partial<Record<Step, number>> = { tell: 126, where: 115 };

/**
 * /r3/intro: 001 to 008, the first minute as one scene. Pictures and 3D lie under each other and hand over to the next; the
 * words, the button and the top row stay the same parts all the way. No permission is asked here.
 * `?again=1` is "Show me around again": it stops after step 7, stores nothing, and goes back to where it was opened.
 */
export function IntroScreen() {
  const again = useLocalSearchParams<{ again?: string }>().again === '1';
  const inFront = useIsFocused();
  const still = useReducedMotion();
  const insets = useSafeAreaInsets();
  const win = useWindowDimensions();
  const captions = useCaptions();
  const [size, setSize] = useState({ w: win.width, h: win.height });
  const [{ step, forwards }, setAt] = useState<{ step: Step; forwards: boolean }>({ step: 'logo', forwards: true });
  const [settled, setSettled] = useState<Step | null>(null); // the step whose button has come
  const [showMe, setShowMe] = useState(0);
  const [parted, setParted] = useState(false); // the logo's halves: the light is on behind them
  const [logoGone, setLogoGone] = useState(false);
  const [told, setTold] = useState<Told>(() => (settings.get().sayFinds === 'never' ? 'quiet' : 'loud'));
  const [picked, setPicked] = useState(0); // how often "Quietly" or "Out loud" was tapped
  const [where, setWhere] = useState<Where>('hotel');
  const [wordsTop, setWordsTop] = useState(size.h - 266);
  const [heights, setHeights] = useState({ box: 0, inside: 0 });

  const open = useSpring(0, { stiffness: 9, damping: 6 });
  const z = useSpring(0, 'ozl');

  // ---- from step to step ----
  const { clear, say } = captions;
  const go = useCallback((to: Step, onwards = true) => {
    clear();
    stopTalking();
    if (to === 'find' || to === 'found') z.jump(0);
    if (to === 'lens') {
      if (onwards) z.to(2);
      else z.jump(2);
    }
    if (to === 'spots' && onwards) z.to(4, { spring: { stiffness: 9, damping: 6.2 } });
    if (to === 'found') fx('found');
    setAt({ step: to, forwards: onwards });
  }, [clear, z]);

  const over = useRef(false);
  const end = (how: 'skip' | 'done' | 'scan' | 'practice') => {
    if (over.current) return;
    over.current = true;
    const patch = settingsAtEnd(again, picked > 0 ? told : null);
    if (Object.keys(patch).length > 0) settings.set(patch);
    if (how === 'scan') return router.replace(links.camera({ kind: WHERE[where].kind, type: WHERE[where].type }));
    if (how === 'practice') return router.replace(links.practice);
    fx('done');
    if (again && router.canGoBack()) router.back();
    else router.replace(links.home);
  };
  const press = () => {
    if (step === 'find') return setShowMe(showMe + 1);
    const next = nextStep(step, again);
    if (next) go(next);
    else end(again ? 'done' : 'scan');
  };
  const back = () => {
    const before = stepBefore(step);
    if (!before) {
      if (!again) return false; // Android's own back: out of the app. It starts here again next time
      end('skip');
      return true;
    }
    fx('close');
    go(before, false);
    return true;
  };
  useBack('screen', true, back);

  useEffect(() => {
    if (step !== 'logo' || !inFront) return;
    if (still) {
      const t = setTimeout(() => {
        open.jump(1);
        setParted(true);
        setLogoGone(true);
        go('find');
      }, LOGO.stillFor);
      return () => clearTimeout(t);
    }
    const part = setTimeout(() => {
      fx('open');
      setParted(true);
      open.to(1, { onEnd: (arrived) => arrived && setLogoGone(true) });
    }, LOGO.partAt);
    const next = setTimeout(() => go('find'), LOGO.endAt);
    return () => {
      clearTimeout(part);
      clearTimeout(next);
    };
  }, [go, inFront, open, step, still]);
  const wait = forwards && !still;
  useEffect(() => {
    const t = setTimeout(() => setSettled(step), wait ? BUTTON_AFTER[step] : 0);
    return () => clearTimeout(t);
  }, [step, wait]);

  // ---- 7 ----
  const choose = (k: Told) => {
    setTold(k);
    setPicked(picked + 1);
    clear();
    stopTalking();
    // A real sample of each: what a find feels like, and what is said. Only here, where there is nobody to hide it from.
    if (k === 'quiet') fx('found', { gain: 0 });
    else say(SCAN.foundAloud, 'other');
  };

  // ---- where things go ----
  const top = insets.top + 12;
  const below = top + 48;
  const low = Math.max(0, insets.bottom - 24); // the design's phone has a 24 dp gesture bar
  const screen = { w: size.w, h: size.h, top: below, words: wordsTop };
  const words = wordsOf(step, again);
  const isIn = (...list: Step[]) => list.includes(step);
  const asks = isIn('tell', 'where');
  const free = Math.max(80, wordsTop - below);
  const tight = size.h < 720;
  const scrolls = heights.inside > heights.box + 1;
  const showFind = isIn('logo', 'find', 'found') || (step === 'lens' && forwards && settled !== 'lens');
  const showLens = isIn('found', 'lens') || (step === 'spots' && forwards && settled !== 'spots');
  // Opened while the lens is read about. Coming back to the lens, it stays and fades
  const showRoom = isAfter(step, 'lens') || (step === 'lens' && (settled === 'lens' || !forwards));

  return (
    <View
      style={styles.root}
      onLayout={(e) => {
        const { width: w, height: h } = e.nativeEvent.layout;
        setSize((s) => (s.w === w && s.h === h ? s : { w, h }));
      }}
    >
      {showFind ? (
        <FindScene
          step={step} lit={parted} place={stagePlace(screen, FRAMED.y)} showMe={showMe} still={still} running={inFront} z={z}
          onFound={() => go('found')} onArrived={() => go('lens')}
        />
      ) : null}
      {showLens ? <LensScene z={z} place={stagePlace(screen, LENS_Y + HOLE - 20)} twinkle={inFront && step === 'lens' && !still} /> : null}
      {showRoom ? (
        <RoomScene
          step={step} forwards={forwards} screen={screen} picture={step === 'where' ? WHERE[where].picture : 'bedroom'} still={still} running={inFront}
        />
      ) : null}
      {step === 'tell' ? (
        <TellScene
          told={told} played={picked} line={captions.line} x={size.w / 2} y={below + free * (told === 'loud' ? 0.42 : 0.515)} size={Math.min(1.2, free / 250)}
          still={still} running={inFront}
        />
      ) : null}
      {step === 'logo' ? null : <Shade words={wordsTop} height={size.h} width={size.w} />}

      <View pointerEvents="box-none" style={[styles.column, { paddingTop: below + 8, paddingBottom: (step === 'where' ? (tight ? 12 : 22) : tight ? 28 : 40) + low }]}>
        <View
          style={styles.shrinks} pointerEvents={asks || scrolls ? 'auto' : 'none'}
          onLayout={(e) => {
            const { y, height } = e.nativeEvent.layout;
            if (words) setWordsTop(y);
            setHeights((s) => (s.box === height ? s : { ...s, box: height }));
          }}
        >
          <ScrollView
            key={step} // each step starts at its top
            style={styles.scroll} scrollEnabled={scrolls} showsVerticalScrollIndicator={scrolls} overScrollMode="never"
            onContentSizeChange={(_, inside) => setHeights((s) => (s.inside === inside ? s : { ...s, inside }))}
          >
            {words ? (
              <View style={{ minHeight: WORDS_HIGH[step] ?? (tight ? 150 : 170), paddingBottom: asks ? 14 : 24 }}>
                <Words key={step === 'lens' && !forwards ? 'lens again' : step} title={words.title} text={words.text} after={wait ? WORDS_AFTER[step] : 0} next={step === 'find' ? ONBOARDING.find.show : undefined} />
              </View>
            ) : null}
            {step === 'tell' ? <View style={styles.choices}><Choices items={TELL} value={told} onChange={choose} label={ONBOARDING.tell.title} /></View> : null}
            {step === 'where' ? <View style={styles.choices}><Choices low items={PLACES} value={where} onChange={setWhere} label={ONBOARDING.where.title} /></View> : null}
          </ScrollView>
        </View>
        <View pointerEvents="box-none" style={[styles.buttons, asks && { paddingTop: step === 'where' ? 20 : tight ? 20 : 51 }]}>
          <GrowButton label={mainLabel(step, again)} wide={step !== 'find' && step !== 'logo' && step !== 'found'} shown={settled === step} width={size.w - 40} onPress={press} />
          {step === 'where' ? (
            <Press label={ONBOARDING.where.practice} onPress={() => end('practice')} sound="tick" style={styles.practice}>
              <Txt t="rowTitle" center>{ONBOARDING.where.practice}</Txt>
            </Press>
          ) : null}
        </View>
      </View>

      <TopRow step={step} top={top} onBack={back} onSkip={() => end('skip')} />
      {logoGone || isAfter(step, 'find') ? null : <LogoOpen open={open} still={still} width={size.w} height={size.h} />}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: K.night, overflow: 'hidden' },
  column: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, justifyContent: 'flex-end' },
  shrinks: { flexShrink: 1 },
  scroll: { flexGrow: 0 },
  choices: { paddingHorizontal: 16, paddingBottom: 1 },
  buttons: { paddingHorizontal: 20 },
  practice: { minHeight: 48, marginTop: 2, alignSelf: 'center', justifyContent: 'center', paddingHorizontal: 20 },
});
