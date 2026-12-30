import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import Glint, { GlintRoomView } from '@glint';
import { settings } from '@/lib/settings';

import { Group, MainButton, RoundButton, Txt } from '../../parts';
import { TopBar, useBack, useInFront } from '../../shell';
import { useReducedMotion } from '../../springs';
import { K, S } from '../../tokens';
import { links } from '../links';
import { askedSweep, readRebuild, type Rebuilt, sweepsAsk, sweepsWord, type Tried, triedOf } from './sweeps';

function kept(): string[] {
  try {
    return Glint.roomRawList();
  } catch {
    return []; // an older native part
  }
}
const drop = (r: Rebuilt | null) => { if (r?.pictureId) Glint.vaultDelete(r.pictureId).catch(() => undefined); };

/** /r3/sweeps, from Settings, Developer: the raw sweeps on this phone, and their picture and distances made again. For tests only. */
export function SweepsScreen() {
  const { build, views, limit } = useLocalSearchParams<{ build?: string; views?: string; limit?: string }>();
  const insets = useSafeAreaInsets();
  const still = useReducedMotion();
  const inFront = useInFront();
  const [ids, setIds] = useState(kept);
  const [busy, setBusy] = useState<string | null>(null);
  const [made, setMade] = useState<{ id: string; r: Rebuilt } | null>(null);
  const [open, setOpen] = useState(false);
  const [above, setAbove] = useState(false);
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const running = useRef(false);
  const gone = useRef(false);
  /** no room has this picture, so nothing else would delete it before the next start */
  const last = useRef<Rebuilt | null>(null);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
      drop(last.current);
      last.current = null;
    };
  }, []);

  const again = useCallback(async (id: string, tried: Tried = {}) => {
    if (running.current) return;
    running.current = true;
    setBusy(id);
    setOpen(false);
    let r: Rebuilt;
    try {
      r = readRebuild(await Glint.roomRebuild(id, { store: true, debug: true, ...tried }));
    } catch (e) {
      r = { pictureId: null, lines: [`Failed: ${String(e).slice(0, 120)}`] };
    }
    running.current = false;
    console.log(`GLINT_REBUILD ${JSON.stringify({ id, lines: r.lines })}`); // adb logcat -s ReactNativeJS; all of it is in out/rebuild.json
    if (gone.current) return drop(r);
    drop(last.current);
    last.current = r;
    setBusy(null);
    setMade({ id, r });
    setOpen(r.pictureId !== null);
  }, []);

  const deleteAll = async () => {
    if (running.current) return;
    running.current = true; // none of them is built meanwhile
    setAsking(false);
    let said: string;
    try {
      said = `${sweepsWord(await Glint.roomRawDelete())} deleted`;
    } catch (e) {
      said = `Failed: ${String(e).slice(0, 120)}`;
    }
    running.current = false;
    if (gone.current) return;
    setNote(said);
    setIds(kept());
  };
  const question = sweepsAsk(ids.length);

  // From a link: once, then it is taken out of the address, so the same link works again
  useEffect(() => {
    if (!build || !inFront) return undefined;
    const t = setTimeout(() => {
      const now = kept();
      setIds(now);
      const id = askedSweep(build, settings.get().saveScans, now);
      router.setParams({ build: undefined, views: undefined, limit: undefined });
      if (id) void again(id, triedOf(views, limit));
    }, 0);
    return () => clearTimeout(t);
  }, [again, build, inFront, limit, views]);

  useBack('panel', open || asking, () => (open ? setOpen(false) : setAsking(false)));
  const leave = () => (router.canGoBack() ? router.back() : router.replace(links.home));

  return (
    <View style={styles.root}>
      <ScrollView contentContainerStyle={[styles.list, { paddingTop: insets.top + 84, paddingBottom: insets.bottom + 32 }]}>
        {ids.length === 0 ? <Txt t="detail" color={K.text2}>None. Switch on “Save scans on this phone” and scan a room.</Txt> : null}
        {ids.map((id) => (
          <Group key={id}>
            <View style={styles.sweep}>
              <Txt t="rowTitle">{id}</Txt>
              {made?.id === id ? made.r.lines.map((l, i) => <Txt key={i} t="detail" color={K.text2}>{l}</Txt>) : null}
              <MainButton label={busy === id ? 'Building' : 'Build again'} tone="tile" busy={busy === id} disabled={busy !== null} onPress={() => void again(id)} />
              {made?.id === id && made.r.pictureId ? <MainButton label="Open the picture" tone="tile" onPress={() => setOpen(true)} /> : null}
            </View>
          </Group>
        ))}
        {note ? <Txt t="detail" color={K.text2}>{note}</Txt> : null}
        {question && asking ? (
          <Group>
            <View style={styles.sweep} accessibilityLiveRegion="polite">
              <Txt t="rowTitle">{question.title}</Txt>
              <Txt t="detail" color={K.text2}>{question.body}</Txt>
              <MainButton label="Keep" tone="tile" onPress={() => setAsking(false)} />
              <MainButton label="Delete" tone="tile" onPress={() => void deleteAll()} />
            </View>
          </Group>
        ) : question ? <MainButton label="Delete all" tone="tile" disabled={busy !== null} onPress={() => setAsking(true)} /> : null}
      </ScrollView>
      <View pointerEvents="box-none" style={[styles.top, { top: insets.top + 12 }]}>
        <TopBar title="Kept room sweeps" sub={ids.length > 0 ? `${ids.length} on this phone` : undefined} onBack={leave} backTo="Developer" />
      </View>
      {open && made?.r.pictureId ? (
        <View style={[StyleSheet.absoluteFill, styles.root]} accessibilityViewIsModal>
          <GlintRoomView style={StyleSheet.absoluteFill} source={{ kind: 'vault', id: made.r.pictureId }} mode={above ? 'above' : 'inside'} still={still} />
          <View pointerEvents="box-none" style={[styles.top, styles.buttons, { top: insets.top + 12 }]}>
            <RoundButton icon="close" label="Close" size={44} onPress={() => setOpen(false)} />
            <RoundButton icon="eye-sensitivity" label={above ? 'Stand inside' : 'From above'} size={44} onPress={() => setAbove(!above)} />
          </View>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: K.night },
  list: { paddingHorizontal: S.side, gap: 12 },
  sweep: { padding: 16, gap: 8 },
  top: { position: 'absolute', left: 0, right: 0 },
  buttons: { flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: S.side },
});
