import { useFocusEffect, useIsFocused } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Image, Keyboard, type StyleProp, StyleSheet, View, type ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { COMMON, PLACE, PLACES } from '../data/copy';
import { db, type Deletion, type PlaceSnapshot, usePicture, usePlaces } from '../data';
import type { Tone } from '../data/verdict';
import { fx } from '../fx';
import { Icon, type IconName, MainButton, message, Spinner, Thumb, Txt } from '../parts';
import { type StageSpace, usePane } from '../shell';
import { type Spring, useSpring } from '../springs';
import { K, R } from '../tokens';

/** `green`: only in a list that an older version stored (verdict.ts foundNothing). It is grey too. */
export const TONE: Record<Tone | 'green', string> = { orange: K.orangeText, amber: K.amberText, nothing: K.text2, green: K.text2, grey: K.text2 };

/** The time, read again whenever the page comes to the front: for "today" and "in the last 48 hours". */
export function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useFocusEffect(useCallback(() => setNow(Date.now()), []));
  return now;
}

/** Photos given up for good that the user was told about, on whichever page. */
let toldLost = 0;

/**
 * Says so when something could not be stored, with "Try again": until then it is kept in memory. Only photos can be given
 * up, when too many wait; then there is nothing to try again, and it says that instead.
 */
export function useSaveError() {
  const { saveError, photosLost } = usePlaces();
  const pane = usePane();
  const inFront = useIsFocused() && pane !== 'list'; // the page beside the list says it
  useEffect(() => {
    if (!saveError || !inFront) return;
    fx('no');
    message.show({
      text: saveError === 'full' ? COMMON.noSpace : COMMON.notSaved, icon: 'bad', action: COMMON.tryAgain, onAction: () => void db.retry(),
    });
  }, [saveError, inFront]);
  useEffect(() => {
    if (photosLost < toldLost) toldLost = photosLost; // everything was deleted since
    if (photosLost === toldLost || !inFront) return;
    toldLost = photosLost;
    fx('no');
    message.show({ text: COMMON.photoLost, icon: 'bad' });
  }, [photosLost, inFront]);
}

export function sayNotSaved() {
  fx('no');
  message.show({ text: COMMON.notSaved, icon: 'bad' });
}

/** "Bathroom 2 deleted. Undo". It is deleted for good when the message has gone. False = it could not be deleted. */
export function offerUndo(name: string, d: Deletion | null): boolean {
  if (!d) {
    sayNotSaved();
    return false;
  }
  d.hold(); // the message may stay longer than usual, and Undo must work as long as it is there
  fx('off');
  message.show({ text: PLACE.deleted(name), action: COMMON.undo, onAction: () => { d.undo(); }, onGone: () => void d.finish() });
  return true;
}

/** The small picture of a room, or an icon when there is none. `size` in dp. */
export function RoomPicture({ thumbId, size, icon = 'layer-room', style }: {
  thumbId: string | null | undefined; size: number; icon?: IconName; style?: StyleProp<ViewStyle>;
}) {
  const { uri, failed } = usePicture(thumbId ?? null);
  const none = !thumbId || failed;
  // When a room gets another small picture the one before stays until that is drawn. The keys keep each in its own view
  const [last, setLast] = useState<{ id: string; uri: string } | null>(null);
  const shown = none ? [] : [...(last && last.id !== thumbId ? [last] : []), ...(uri ? [{ id: thumbId, uri }] : [])];
  const box = { width: size, height: size, borderRadius: size > 60 ? R.photo : R.thumb };
  return (
    <View style={[styles.picture, box, none && { backgroundColor: K.tile }, style]}>
      {shown.map((p) => <Image key={p.id} source={{ uri: p.uri }} style={StyleSheet.absoluteFill} resizeMode="cover" fadeDuration={0} onLoad={() => { if (p.id === thumbId) setLast(p); }} />)}
      {none ? <Icon name={icon} size={Math.min(56, size * 0.5)} color={size > 60 ? K.text2 : K.text} /> : null}
    </View>
  );
}

/** For the start of a row. `add`: nothing was scanned there yet. */
export function RoomThumb({ thumbId, add }: { thumbId: string | null | undefined; add?: boolean }) {
  return add ? <Thumb add="grey" /> : <RoomPicture thumbId={thumbId} size={42} />;
}

/** The photo of a find in a row. Without one a neutral icon: a drawn camera would look like an answer. */
export function PhotoThumb({ pictureId }: { pictureId: string | null }) {
  const { uri } = usePicture(pictureId);
  return <Thumb image={uri ? { uri } : undefined} icon="photos" />;
}

/** Fills the free part of the screen, above the panel. */
export function InSpace({ space, children }: { space: StageSpace; children: React.ReactNode }) {
  return (
    <View pointerEvents="box-none" style={[styles.space, { top: space.top, height: Math.max(0, space.height - space.top - space.bottom) }]}>
      {children}
    </View>
  );
}

/** Words in the middle with one or two ways forward. */
export function Notice({ title, text, actions = [] }: { title: string; text?: string; actions?: { label: string; onPress: () => void }[] }) {
  return (
    <View style={styles.notice} accessibilityLiveRegion="polite">
      <Txt t="cardTitle" center>{title}</Txt>
      {text ? <Txt t="subtitle" center color={K.text2}>{text}</Txt> : null}
      {actions.length > 0 ? (
        <View style={styles.actions}>
          {actions.map((a) => <MainButton key={a.label} label={a.label} tone="tile" onPress={a.onPress} />)}
        </View>
      ) : null}
    </View>
  );
}

/** Only after a moment: most things are there before anyone could read it. */
export function Loading() {
  const [late, setLate] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setLate(true), 350);
    return () => clearTimeout(t);
  }, []);
  return late ? <Spinner /> : null;
}

/** Why a place can't be shown, in the free part of the screen. */
export function PlaceProblem({ state, gone = PLACES.gone, onRetry, onPlaces }: {
  state: Exclude<PlaceSnapshot['state'], 'ready'>; gone?: string; onRetry: () => void; onPlaces: () => void;
}) {
  const storeFailed = usePlaces().state === 'failed'; // then nothing is known about this place
  const places = { label: PLACES.backTo, onPress: onPlaces };
  const again = { label: COMMON.tryAgain, onPress: onRetry };
  if (storeFailed) return <Notice title={PLACES.failed} actions={[{ ...again, onPress: () => void db.open() }]} />;
  if (state === 'loading') return <Loading />;
  if (state === 'damaged') return <Notice title={PLACES.damaged} actions={[again, places]} />;
  return <Notice title={state === 'newer' ? PLACES.newer : gone} actions={[places]} />;
}

/**
 * How far to move something at the bottom of a page, so that it sits above the keyboard. `below`: dp under it now.
 * `on` false: the keyboard is for something else, such as a panel over the page.
 */
export function useKeyboardLift(below: number, on = true): { lift: Spring; open: boolean } {
  const insets = useSafeAreaInsets();
  const lift = useSpring(0, 'pnY');
  const [open, setOpen] = useState(false);
  const from = useRef({ below, inset: insets.bottom });
  useEffect(() => {
    from.current = { below, inset: insets.bottom };
  }, [below, insets.bottom]);
  useEffect(() => {
    if (!on) return;
    // The same measure as in Panel.tsx: Android's height leaves out the gesture bar
    const show = Keyboard.addListener('keyboardDidShow', (e) => {
      setOpen(true);
      lift.to(-Math.max(0, e.endCoordinates.height + from.current.inset - from.current.below + 10));
    });
    const hide = Keyboard.addListener('keyboardDidHide', () => {
      setOpen(false);
      lift.to(0);
    });
    return () => {
      show.remove();
      hide.remove();
      setOpen(false);
      lift.to(0);
    };
  }, [lift, on]);
  return { lift, open };
}

const styles = StyleSheet.create({
  picture: { overflow: 'hidden', alignItems: 'center', justifyContent: 'center', backgroundColor: K.night },
  space: { position: 'absolute', left: 0, right: 0, alignItems: 'center', justifyContent: 'center' },
  notice: { alignItems: 'center', gap: 8, paddingHorizontal: 40, maxWidth: 460 },
  actions: { alignSelf: 'stretch', gap: 8, marginTop: 12, minWidth: 220 },
});
