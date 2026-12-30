import { Gyroscope } from 'expo-sensors';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { type AccessibilityActionEvent, AccessibilityInfo, Animated, AppState, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import Glint, { GlintRoomView, type GlintRoomViewRef, type RoomProjectEvent } from '@glint';

import { BUILDING, COMMON, INSIDE, SHELL } from '../data/copy';
import { usePlace } from '../data';
import { fx } from '../fx';
import { MainButton, RoundButton } from '../parts/Buttons';
import { ZoomSteps } from '../parts/CameraControls';
import { Glass } from '../parts/Glass';
import { Marker } from '../parts/Marker';
import { Spinner } from '../parts/Message';
import { Press } from '../parts/Press';
import { Txt, useTextScale } from '../parts/Txt';
import { turnTo } from '../springMath';
import { useReducedMotion, useSpringTo } from '../springs';
import { K, S, Z } from '../tokens';
import { FlatMap } from './FlatMap';
import { ComingWords, FloorWords } from './FloorWords';
import { type Layer, LayerSwitch } from './LayerSwitch';
import { LookAround } from './LookAround';
import {
  type Aim, atLimit, type Bare, createHints, createLook, createTicker, directionWords, farWords, firstLook, type FloorLine, type Line, lineOf, LOW, LOW_HEIGHT, type LookStore, MARK_ZOOM,
  markAt, markOrder, markWords, nextMark, pictureWords, type RoomMode, roomFor, sphereOn, START, TURN_STEP, zoomSteps,
} from './roomLook';
import { RoomStrip } from './RoomStrip';
import { EMPTY_STAGE, markerArea, placeInRoom, roomPose, type StageData, type StageMarker, stageOf, type StageSpace } from './stage';
import { useFade, useScreenReader } from './useFade';
import { useInFront } from './useInFront';
import { ViewSwitch } from './ViewSwitch';

/** What a stored room can show. `state` is that of the place: loading, ready, missing, damaged or newer. */
export function useStage(placeId: string | null, roomId: string | null): { state: ReturnType<typeof usePlace>['state']; stage: StageData } {
  const { state, rec } = usePlace(placeId);
  const stage = useMemo(() => (rec && roomId ? stageOf(rec, roomId) : EMPTY_STAGE), [rec, roomId]);
  return { state, stage };
}

/** What a room's own page adds: standing inside, the strip of directions, the zoom steps and looking around with the phone. */
export type RoomInside = {
  roomId: string;
  /**
   * straight from a scan: from inside where the scan started, and then it turns to the first find. With "room.sphere" off the room from
   * above comes first, if its shape is known. Else that find is in the middle at once
   */
  fresh: boolean;
  bare: Bare;
  /** Hide everything but the picture, or bring it back (null). Left out of what may hide: a panel that asks something. */
  onBare: (bare: Bare) => void;
  mayHide: boolean;
  /** a tall panel: a tap on the picture lowers it, and does nothing else */
  onLower?: () => void;
  /** the photo of the chosen find; left out when it has none */
  onPhoto?: () => void;
  /** it can be scanned again */
  canScan: boolean;
  /** why there is no floor to look down on; null = there is one, or nobody turned for it */
  floor: FloorLine;
};

export type RoomStageProps = {
  /** From useStage. */
  stage: StageData;
  /** From PanelScreen: the picture sits above the panel and gets out of its way. */
  space: StageSpace;
  selectedId?: string | null;
  onMarker: (findId: string) => void;
  layer?: Layer;
  /** Left out: no switch. The switch also stays away while there is no picture, or no coverage that fits it. */
  onLayer?: (layer: Layer) => void;
  /** 0..1 darker, behind something else */
  dim?: number;
  /** Words when there is neither a picture nor a direction to show. */
  empty?: string;
  /** "Replay the scan": `stage` is then that of replayStage() too. `yaw` null = the flat map, turned past up to `facing`. */
  replay?: { yaw: number | null; facing: number } | null;
  /** Left out: the room from above, with nothing over it but its finds. */
  inside?: RoomInside;
};

/**
 * The user's own room: the 3D picture with its finds as buttons, or the flat map of directions when there is no picture,
 * when it can't be opened, or when the chosen find is not on it. Fills its parent.
 */
export function RoomStage({ stage, space, selectedId = null, onMarker, layer = 'room', onLayer, dim = 0, empty = SHELL.noDirections, replay = null, inside }: RoomStageProps) {
  const [tries, setTries] = useState(0);
  // Of one picture and one try, so another picture starts afresh
  const source = `${stage.pictureId}#${tries}`;
  const [seen, setSeen] = useState<{ source: string; state: 'ready' | 'error' } | null>(null);
  const { pictureId } = stage;
  // Its distances came later than the picture: open it again
  useEffect(() => {
    const sub = Glint.addListener('onRoomShape', (e) => { if (e.layout && e.pictureId === pictureId) setTries((n) => n + 1); });
    return () => sub.remove();
  }, [pictureId]);
  const picture = stage.pictureId === null ? 'none' : seen?.source === source ? seen.state : 'loading';

  const chosenSpot = selectedId === null ? undefined : stage.map.find((m) => m.finds.some((f) => f.id === selectedId));
  const onPicture = selectedId === null || stage.markers.some((m) => m.id === selectedId) || !chosenSpot;
  const flat = picture === 'none' || picture === 'error' || !onPicture || (replay !== null && replay.yaw === null);
  // Nothing on the flat map brings the bars back
  const lost = flat && !!inside?.bare;
  const onBare = inside?.onBare;
  useEffect(() => { if (lost) onBare?.(null); }, [lost, onBare]);

  return (
    // Its own layer: Android flattens a plain view away, and the markers' zIndex then put them over the panel
    <View style={[StyleSheet.absoluteFill, styles.own]} collapsable={false} pointerEvents="box-none">
      {stage.pictureId !== null && picture !== 'error' ? (
        <View
          style={[StyleSheet.absoluteFill, flat && styles.hidden]} pointerEvents={flat ? 'none' : 'box-none'}
          importantForAccessibility={flat ? 'no-hide-descendants' : 'auto'}
        >
          <Picture
            key={source} pictureId={stage.pictureId} stage={stage} space={space} selectedId={selectedId} onMarker={onMarker} layer={replay ? 'room' : layer} dim={dim} turn={replay?.yaw ?? null}
            ready={picture === 'ready'} onState={(state) => setSeen({ source, state })} onLayer={onLayer && !replay && stage.coverage ? onLayer : undefined}
            inside={inside} replaying={replay !== null} hidden={flat}
          />
        </View>
      ) : null}
      {flat ? (
        <Flat
          stage={stage} space={space} selectedId={selectedId} onMarker={onMarker} first={chosenSpot?.key} empty={empty} facing={replay?.facing}
          onRetry={picture === 'error' ? () => setTries(tries + 1) : undefined}
        />
      ) : null}
    </View>
  );
}

/** dp a marker's middle keeps from the panel, so it is never cut in half by it */
const MARKER_CLEAR = 14;

/** Where the markers are and which are in view, without rendering the room again: this comes 30 times a second. */
function createPlaces() {
  const places = new Map<string, Animated.ValueXY>();
  const middles = new Map<string, { x: number; y: number }>();
  let inView: ReadonlySet<string> = new Set();
  const listeners = new Set<() => void>();
  const placeOf = (id: string) => {
    let p = places.get(id);
    if (!p) places.set(id, (p = new Animated.ValueXY({ x: 0, y: 0 })));
    return p;
  };
  return {
    placeOf,
    /** its middle, dp; `half`: half of its touch area */
    put(id: string, x: number, y: number, half: number) {
      middles.set(id, { x, y });
      placeOf(id).setValue({ x: x - half, y: y - half });
    },
    middleOf: (id: string) => middles.get(id) ?? null,
    /** Only a marker that comes or goes is drawn again. */
    see(now: ReadonlySet<string>) {
      if (inView.size === now.size && [...now].every((id) => inView.has(id))) return;
      inView = now;
      [...listeners].forEach((l) => l());
    },
    isSeen: (id: string) => inView.has(id),
    subscribe(fn: () => void) {
      listeners.add(fn);
      return () => { listeners.delete(fn); };
    },
  };
}
type Places = ReturnType<typeof createPlaces>;

type Sharp = 'none' | 'preview' | 'full' | 'failed';
const NO_INSETS = { top: 0, bottom: 0 };

/** dp of the dark behind the controls */
const FADE = 80;

const hints = createHints({ get: (key) => Glint.getPref(key), set: (key, value) => Glint.setPref(key, value) });
/** The first time someone stands in a room, and why a room has no sharp picture: long enough to read. */
const SWIPE_MS = 6000;
const OLD_MS = 12_000;
/** After a scan the picture is where the scan started for this long, and then turns to the first find. */
const FRESH_MS = 600;
/** The sensor stopped by itself: this long "off" starts it again. */
const REST_MS = 60;
/** The first look is waited for this long at most, before the picture is shown. */
const PLACE_MS = 300;
/** The view gets there under a fade of 90 ms, which begins with its next frame: the picture is shown when that is over. */
const CUT_MS = 120;
/** The way from above to inside. */
const FLY_MS = 700;

const GL_LOOK = { likely: 'likely', confirmed: 'likely', unsure: 'unsure', fine: 'fine', unseen: 'unseen' } as const;

/** The phone can tell how it turns. Asked once. */
let canTurn: Promise<boolean> | null = null;
function useTurning(): boolean {
  const [can, setCan] = useState(false);
  useEffect(() => {
    let live = true;
    canTurn ??= Gyroscope.isAvailableAsync().catch(() => false);
    void canTurn.then((x) => { if (live) setCan(x); });
    return () => { live = false; };
  }, []);
  return can;
}

function Picture({ pictureId, stage, space, selectedId, onMarker, layer, onLayer, dim, turn, ready, onState, inside, replaying, hidden }: {
  pictureId: string; stage: StageData; space: StageSpace; selectedId: string | null; onMarker: (id: string) => void; layer: Layer; dim: number;
  /** left out: no switch */
  onLayer?: (layer: Layer) => void;
  /** Replay: look this way */
  turn: number | null;
  ready: boolean; onState: (state: 'ready' | 'error') => void;
  inside?: RoomInside; replaying: boolean;
  /** the flat map is shown instead */
  hidden: boolean;
}) {
  const still = useReducedMotion();
  const reader = useScreenReader();
  const inFront = useInFront();
  const canLook = useTurning();
  const insets = useSafeAreaInsets();
  const view = useRef<GlintRoomViewRef>(null);
  const [look] = useState(createLook);
  const [ticks] = useState(() => createTicker<StageMarker>());
  const [places] = useState(createPlaces);
  const [sharp, setSharp] = useState<Sharp>('none');
  const [mode, setMode] = useState<RoomMode>(() => (inside?.fresh && !sphereOn({ get: (key) => Glint.getPref(key) }) ? 'above' : 'inside'));
  /** the first look is there: until then the picture would be seen jumping to it */
  const [placed, setPlaced] = useState(false);
  const [hint, setHint] = useState<{ swipe: boolean; old: boolean; phone: boolean }>({ swipe: false, old: false, phone: false });
  const [resting, setResting] = useState(false);
  const [wake, setWake] = useState(0);

  const selected = stage.markers.find((m) => m.id === selectedId);
  /** A sharp picture on the room's own page: to stand in. Everything new hangs on this */
  const own = !!inside && !replaying;
  const usable = own && sharp !== 'none' && placed;
  const bare = inside?.bare ?? null;
  const looking = usable && bare === 'look';
  const seesOld = sharp === 'none';
  const markers = useMemo(() => stage.markers.map((m) => {
    const at = seesOld ? (m.seen ?? m) : m;
    return { id: m.id, ...placeInRoom(at.rel, at.elevation), ...(own ? { look: GL_LOOK[m.state] } : {}) };
  }), [own, seesOld, stage.markers]);

  const finds = useMemo(() => stage.markers.filter((m) => m.state !== 'unseen'), [stage.markers]);

  /** Between the top bar and the panel. With less than this there is no picture to speak of, so it isn't shown at all. */
  const free = space.height - space.bottom - space.top;
  const fits = roomFor(free);
  const shown = fits.picture;
  const controls = usable && fits.controls && bare === null;
  // Without bars and panel the whole screen is free
  const pose = roomPose(bare ? { ...space, top: 0, bottom: 0 } : usable && fits.controls ? { ...space, bottom: space.bottom + LOW_HEIGHT } : space, !!selected);

  // ---- turning it ----

  const how = still ? 'cut' : 'spring';
  const ask = async (run: (v: GlintRoomViewRef) => Promise<void>) => {
    try {
      if (view.current) await run(view.current);
    } catch {
      // the page is going, or the view couldn't: nothing to say about it
    }
  };
  /** How often it was told where to look, so that a turn that waits can see that another one came first */
  const turns = useRef(0);
  const goTo = (to: Aim, zoom: number | null, by: 'spring' | 'cut' | 'drag' = how, where: RoomMode = mode) => {
    turns.current++;
    return ask((v) => v.lookAt(to.rel, to.elevation, where === 'inside' ? zoom : null, by));
  };
  const home = () => void goTo(firstLook(stage.markers), 1);
  /** Under a finger a cut would be a fade at every step, with the old picture trailing behind */
  const turnTowards = (to: { rel: number; elevation?: number }, dragging = false) =>
    void goTo({ rel: to.rel, elevation: to.elevation ?? look.get()?.elevation ?? 0 }, null, dragging && still ? 'drag' : how);

  const now = useRef({ own, selectedId, bare, goTo });
  useEffect(() => {
    now.current = { own, selectedId, bare, goTo };
  });
  const later = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  useEffect(() => {
    const all = later.current;
    return () => all.forEach(clearTimeout);
  }, []);
  const after = useCallback((ms: number, run: () => void) => {
    const t = setTimeout(() => {
      later.current.delete(t);
      run();
    }, ms);
    later.current.add(t);
  }, []);

  /** The mark it was turned to last, so that each choice turns it once. `begun`: it has had its first look. */
  const turned = useRef<{ begun: boolean; to: string | null }>({ begun: false, to: null });
  const begin = (where: RoomMode) => {
    turned.current = { begun: true, to: selectedId };
    const target = selected ?? firstLook(stage.markers);
    const from = inside?.fresh && !selected ? START : target;
    // Without a shape it goes inside before anyone sees it
    const wait = where === mode || still ? 0 : FLY_MS;
    const show = () => setPlaced(true);
    void goTo(from, selected ? MARK_ZOOM : 1, 'cut', where).then(() => after(CUT_MS + wait, show));
    after(PLACE_MS + wait, show);
    if (from !== target) {
      const turn = turns.current;
      after(FRESH_MS + wait, () => {
        // Not when they turned it themselves, or chose something, in the meantime
        const n = now.current;
        if (n.own && n.selectedId === null && n.bare === null && turns.current === turn && !look.get()?.byHand) void n.goTo(target, 1);
      });
    }
  };
  /** `deep`: the picture lies on the real shape of the room. Without that there is only a box to see from above */
  const tell = (state: 'loading' | 'ready' | 'error', s: Sharp, deep: boolean) => {
    setSharp(s);
    if (state !== 'loading') onState(state);
    if (state !== 'ready') return;
    if (inside && s !== 'none') {
      if (!turned.current.begun) {
        const where = deep ? mode : 'inside';
        setMode(where);
        begin(where);
      }
      return;
    }
    setPlaced(true);
  };

  // Words that come only once: not before they can be read
  const clear = own && ready && placed && !hidden && shown && fits.note && bare === null;
  const floor = inside?.floor ?? null;
  const swipeDue = clear && sharp !== 'none' && mode === 'inside' && floor === null; // it is said once, so not under another line
  useEffect(() => {
    if (!swipeDue || !hints.swipe()) return;
    after(0, () => setHint((h) => ({ ...h, swipe: true })));
    after(SWIPE_MS, () => setHint((h) => ({ ...h, swipe: false })));
  }, [after, swipeDue]);
  const oldRoom = clear && sharp === 'none' && inside?.canScan ? inside.roomId : null;
  useEffect(() => {
    if (oldRoom === null || !hints.old(oldRoom)) return;
    after(0, () => setHint((h) => ({ ...h, old: true })));
    after(OLD_MS, () => setHint((h) => ({ ...h, old: false })));
  }, [after, oldRoom]);

  const face = useRef((_: StageMarker) => {});
  useEffect(() => {
    face.current = (m) => void goTo(m, MARK_ZOOM);
  });
  useEffect(() => {
    if (!usable || turned.current.to === selectedId) return;
    turned.current.to = selectedId;
    const m = stage.markers.find((x) => x.id === selectedId);
    // While the phone is the window, only the phone and the finger turn it
    if (m && !looking) face.current(m);
  }, [looking, selectedId, stage.markers, usable]);

  // Replay turns the room to where the scan was looking. After it: back to where the person was looking
  const before = useRef<Aim | null>(null);
  useEffect(() => {
    if (!own) {
      const l = look.get();
      before.current = turned.current.begun && l ? { rel: l.rel, elevation: l.elevation } : null;
    } else if (before.current) {
      void now.current.goTo(before.current, null, 'cut');
      before.current = null;
    }
  }, [look, own]);

  /** A mark was chosen on the picture or with the arrows. Chosen already: turn to it again. */
  const choose = (m: StageMarker) => {
    if (bare === 'tap') inside?.onBare(null);
    if (m.id !== selectedId) onMarker(m.id);
    else if (!looking) face.current(m);
  };
  const marked = shown && (placed || !inside);
  const press = (id: string) => {
    const m = stage.markers.find((x) => x.id === id);
    if (m && usable) choose(m);
    else onMarker(id);
  };

  // ---- only the picture ----

  const onBare = inside?.onBare;
  /** Looking around ends when this isn't what is seen any more, and nothing stays hidden from TalkBack */
  const over = (bare === 'look' && (!inFront || hidden || !usable || mode !== 'inside' || still)) || (bare === 'tap' && reader);
  useEffect(() => { if (over) onBare?.(null); }, [onBare, over]);
  useEffect(() => {
    if (!looking) return;
    const sub = AppState.addEventListener('change', (s) => { if (s === 'background') onBare?.(null); });
    return () => sub.remove();
  }, [looking, onBare]);

  const lookAround = () => {
    setHint((h) => ({ ...h, phone: hints.phone(), swipe: false }));
    setResting(false);
    onBare?.('look');
  };
  const goOn = () => {
    setResting(true);
    after(REST_MS, () => setResting(false));
    setWake((n) => n + 1);
  };
  const centre = () => void ask(async (v) => {
    await v.centre();
    // Level: only its direction, not its height
    await v.lookAt((selected ?? firstLook(stage.markers)).rel, 0, null, 'cut');
  });
  const tapped = (x: number, y: number) => {
    if (!inside || replaying) return;
    if (looking && look.get()?.motion === 'paused') return goOn();
    // The picture draws the marks and takes the finger, so that a swipe can begin on one. TalkBack has its own buttons for them
    const mark = usable && !reader ? markAt(stage.markers.flatMap((m) => {
      const at = marked && places.isSeen(m.id) ? places.middleOf(m.id) : null;
      return at ? [{ id: m.id, ...at, half: markerArea(m.state) / 2 }] : [];
    }), x, y) : null;
    if (mark !== null) {
      fx('detent');
      press(mark);
    } else if (looking) setWake((n) => n + 1);
    else if (bare === 'tap') inside.onBare(null);
    else if (inside.onLower) inside.onLower();
    else if (usable && inside.mayHide && !reader) inside.onBare('tap');
  };

  // ---- without seeing it ----

  // What one faces is only for a screen reader: for everybody else the room is not drawn again while it is turned
  const words = useSyncExternalStore(look.subscribe, () => pictureWords(mode, stage.markers, reader ? look.get() : null));
  const act = (e: AccessibilityActionEvent) => {
    const { actionName } = e.nativeEvent;
    const at = look.get();
    const step = actionName === 'increment' ? 1 : actionName === 'decrement' ? -1 : 0;
    if (step !== 0) {
      const m = nextMark(markOrder(stage.markers), selectedId, step);
      if (!m) return turnTowards({ rel: turnTo(0, (at?.rel ?? 0) + step * TURN_STEP) });
      AccessibilityInfo.announceForAccessibility(`${markWords(m)}, ${directionWords(turnTo(at?.rel ?? 0, m.rel))}`);
      return choose(m);
    }
    if (actionName === 'zoomIn' || actionName === 'zoomOut') {
      const zoom = (at?.zoom ?? 1) * (actionName === 'zoomIn' ? 1.5 : 1 / 1.5);
      void ask((v) => v.zoomTo(Math.max(1, Math.min(at?.maxZoom ?? MARK_ZOOM, zoom))));
    } else if (actionName === 'left' || actionName === 'right') turnTowards({ rel: turnTo(0, (at?.rel ?? 0) + (actionName === 'left' ? -TURN_STEP : TURN_STEP)) });
    else if (actionName === 'view') setMode(mode === 'inside' ? 'above' : 'inside');
    else if (actionName === 'start') home();
  };

  const project = ({ points }: RoomProjectEvent) => {
    const seen = new Set<string>();
    const [top, bottom] = bare ? [0, space.height] : [space.top, space.height - space.bottom - MARKER_CLEAR];
    for (const p of points) {
      const m = stage.markers.find((x) => x.id === p.id);
      if (!m) continue;
      places.put(p.id, p.x, p.y, markerArea(m.state) / 2);
      // Only over the picture itself: not under the top bar, and not where the panel is
      if (p.visible && p.y > top && p.y < bottom) seen.add(p.id);
    }
    places.see(seen);
  };

  // Turned so that the chosen find is on the far wall, facing us. One that can be stood in is turned with lookAt instead, and
  // these stay what they were, or it would be turned twice
  const [held, setHeld] = useState<{ yaw: number; pitch: number } | null>(null);
  const aim = { yaw: selected ? (seesOld ? (selected.seen ?? selected) : selected).rel : -34, pitch: selected ? 24 : 33 };
  if (own && sharp !== 'none' && !held) setHeld(aim);
  const base = own && held ? held : aim;
  const bars = useFade(bare === null);
  return (
    <>
      <View
        style={[StyleSheet.absoluteFill, !shown && styles.hidden]} accessible accessibilityRole={usable ? 'adjustable' : 'image'}
        accessibilityLabel={usable ? (mode === 'above' ? `${words} ${BUILDING.approximate}` : words) : `${SHELL.picture}. ${BUILDING.approximate}`}
        accessibilityActions={usable ? ACTIONS[mode] : undefined} onAccessibilityAction={usable ? act : undefined}
        importantForAccessibility={shown ? 'auto' : 'no-hide-descendants'}
      >
        <GlintRoomView
          ref={view}
          style={StyleSheet.absoluteFill}
          source={{ kind: 'vault', id: pictureId }}
          mode={inside ? (replaying ? 'above' : mode) : undefined}
          // With the phone as the window nothing covers the picture, and a panel that changes behind it must not move it
          insets={inside ? (looking || bare ? NO_INSETS : { top: space.top, bottom: space.bottom }) : undefined}
          motion={looking && !resting}
          selected={own ? selectedId : null}
          yaw={turn ?? base.yaw}
          pitch={base.pitch}
          distance={pose.distance}
          centreY={pose.centreY}
          layer={layer === 'checked' && stage.coverage ? 2 : 0}
          coverage={stage.coverage}
          markers={markers}
          dim={dim}
          still={still}
          onProject={(e) => project(e.nativeEvent)}
          onRoomState={(e) => tell(e.nativeEvent.state, e.nativeEvent.sharp ?? 'none', (e.nativeEvent as { deep?: boolean }).deep === true)}
          onLook={(e) => {
            const l = e.nativeEvent;
            look.put(l);
            // Quiet unless finds may be heard: the click would tell that there is one
            if (ticks(finds, l.rel) && usable) fx('tick', { about: 'find' });
          }}
          onTap={(e) => tapped(e.nativeEvent.x, e.nativeEvent.y)}
        />
      </View>
      {inside && !placed ? <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.cover]} /> : null}
      {ready ? (
        <>
          {usable && mode === 'inside' ? <Animated.View pointerEvents="none" style={[styles.fadeTop, { opacity: bars }]} /> : null}
          {stage.markers.map((m, i) => (
            <PlacedMarker
              key={m.id} marker={m} places={places} shown={marked} selected={m.id === selectedId} onPress={press} drawn={!usable}
              touch={!usable || reader} over={stage.markers.length - i}
            />
          ))}
          {usable && inside ? (
            <Controls
              look={look} stage={stage} space={space} chosen={selectedId} mode={mode} shown={controls} canLook={canLook && !still} onHome={home} onLook={lookAround}
              onMode={setMode} onTurn={turnTowards} onMark={choose} onZoom={(z) => void ask((v) => v.zoomTo(z))}
            />
          ) : null}
          {looking ? null : (
            <Animated.View pointerEvents={bare ? 'none' : 'box-none'} style={[StyleSheet.absoluteFill, styles.top, { opacity: bars }]}>
              <Note
                look={look} bottom={space.bottom + (usable && fits.controls ? LOW_HEIGHT : 0)} shown={shown && (!usable || fits.note)} more={fits.note ? stage.elsewhere : 0}
                mode={usable ? mode : 'above'} sharp={usable ? sharp : 'none'} chosen={!!selected && selected.state !== 'unseen'} metres={selected?.metres} swipe={hint.swipe} old={hint.old} floor={usable ? floor : null}
                onRetry={() => void ask((v) => v.reload())} onPhoto={inside?.onPhoto}
              />
            </Animated.View>
          )}
          {onLayer ? (
            <Animated.View pointerEvents={bare ? 'none' : 'auto'} importantForAccessibility={bare ? 'no-hide-descendants' : 'auto'} style={[styles.layers, { top: space.top + 10, opacity: bars }]}>
              <LayerSwitch value={layer} onChange={onLayer} />
            </Animated.View>
          ) : null}
          {floor && usable && bare === 'tap' ? (
            <View pointerEvents="none" style={[styles.note, styles.top, { bottom: insets.bottom + 24 }]}><FloorWords key={floor} line={floor} /></View>
          ) : null}
          {looking ? (
            <View pointerEvents="box-none" style={[StyleSheet.absoluteFill, styles.top]}>
              <LookAround look={look} chosen={selected ?? null} size={space} hint={hint.phone} floor={floor} wake={wake} onCentre={centre} onResume={goOn} onClose={() => inside?.onBare(null)} />
            </View>
          ) : null}
        </>
      ) : <Opening centreY={pose.centreY} />}
    </>
  );
}

const MOVES = [
  { name: 'increment', label: INSIDE.next }, { name: 'decrement', label: INSIDE.before },
  { name: 'left', label: INSIDE.turnLeft }, { name: 'right', label: INSIDE.turnRight }, { name: 'start', label: INSIDE.start },
];
/** What TalkBack offers for the picture. There is nothing to zoom from above. */
const ACTIONS: Record<RoomMode, { name: string; label: string }[]> = {
  inside: [...MOVES, { name: 'zoomIn', label: INSIDE.zoomIn }, { name: 'zoomOut', label: INSIDE.zoomOut }, { name: 'view', label: INSIDE.lookAbove }],
  above: [...MOVES, { name: 'view', label: INSIDE.lookInside }],
};

/** Over the panel, and moving with it: the switch between the two views, the zoom steps, "Look around", and the strip. */
function Controls({ look, stage, space, chosen, mode, shown, canLook, onMode, onHome, onLook, onZoom, onTurn, onMark }: {
  look: LookStore; stage: StageData; space: StageSpace; chosen: string | null; mode: RoomMode; shown: boolean; canLook: boolean;
  onMode: (mode: RoomMode) => void; onHome: () => void; onLook: () => void; onZoom: (zoom: number) => void;
  onTurn: (to: { rel: number; elevation?: number }, dragging?: boolean) => void; onMark: (mark: StageMarker) => void;
}) {
  const y = useSpringTo(-space.bottom, 'pnH');
  const opacity = useFade(shown);
  const under = LOW_HEIGHT + space.height; // down to the end of the screen, also beside and below the panel
  return (
    <Animated.View
      pointerEvents={shown ? 'box-none' : 'none'} importantForAccessibility={shown ? 'auto' : 'no-hide-descendants'}
      style={[StyleSheet.absoluteFill, styles.top, { opacity, transform: [{ translateY: y.value }] }]}
    >
      {mode === 'inside' ? (
        <View pointerEvents="none" style={[styles.fadeLow, { height: under, bottom: LOW_HEIGHT - under, backgroundImage: `linear-gradient(to bottom, rgba(0,0,0,0) 0%, rgba(0,0,0,0.45) ${((FADE / under) * 100).toFixed(2)}%, rgba(0,0,0,0.45) 100%)` }]} />
      ) : null}
      <View pointerEvents="box-none" style={styles.row}>
        <ViewSwitch value={mode} onChange={onMode} onHome={onHome} />
        {mode === 'inside' ? <Zoom look={look} onZoom={onZoom} /> : null}
        <View pointerEvents="box-none" style={styles.right}>
          {mode === 'inside' && canLook ? <RoundButton icon="look-around" label={INSIDE.lookAround} sound="on" onPress={onLook} /> : null}
        </View>
      </View>
      <View pointerEvents="box-none" style={styles.strip}>
        <RoomStrip look={look} marks={stage.markers} coverage={stage.coverage} chosen={chosen} width={Math.max(0, space.width - 2 * S.side)} shown={shown} onTurn={onTurn} onMark={onMark} />
      </View>
    </Animated.View>
  );
}

function Zoom({ look, onZoom }: { look: LookStore; onZoom: (zoom: number) => void }) {
  // Tenths are all it shows
  const zoom = useSyncExternalStore(look.subscribe, () => Math.round((look.get()?.zoom ?? 1) * 20) / 20);
  const most = useSyncExternalStore(look.subscribe, () => look.get()?.maxZoom ?? MARK_ZOOM);
  const steps = useMemo(() => zoomSteps(most), [most]);
  return <ZoomSteps zoom={zoom} steps={steps} onStep={onZoom} />;
}

function PlacedMarker({ marker, places, shown: marked, selected, drawn, touch, over, onPress }: {
  marker: StageMarker; places: Places; /** any marker may be seen now */ shown: boolean; selected: boolean; over: number; onPress: (id: string) => void;
  /** false: the picture draws it, and this is only its name for TalkBack */
  drawn: boolean;
  /** false: a finger goes through to the picture, which finds out itself what was tapped */
  touch: boolean;
}) {
  const inView = useSyncExternalStore(places.subscribe, () => places.isSeen(marker.id));
  const shown = marked && inView;
  return (
    <Animated.View
      pointerEvents={shown && touch ? 'box-none' : 'none'}
      importantForAccessibility={shown ? 'auto' : 'no-hide-descendants'}
      style={[styles.marker, { zIndex: over, opacity: shown ? 1 : 0, transform: places.placeOf(marker.id).getTranslateTransform() }]}
    >
      <Marker state={marker.state} name={marker.name} said={marker.said} selected={selected} drawn={drawn} onPress={() => onPress(marker.id)} />
    </Animated.View>
  );
}

const LINES: Record<NonNullable<Line>, string> = {
  dark: INSIDE.dark, limit: INSIDE.limit, failed: INSIDE.failed, swipe: INSIDE.swipe, old: INSIDE.old,
  floorComing: INSIDE.floorComing, floorWaits: INSIDE.floorWaits, floorUnfit: INSIDE.floorUnfit, floorFailed: INSIDE.floorFailed,
};

/**
 * The words under the picture, just above the panel or the controls. From above it always says that the shape is
 * approximate: the walls are of an assumed size (ROUND3 decision 6), or guessed from the picture.
 */
function Note({ look, bottom, shown, more, mode, sharp, chosen, metres, swipe, old, floor, onRetry, onPhoto }: {
  look: LookStore; bottom: number; shown: boolean; more: number; mode: RoomMode; sharp: Sharp;
  /** a find, not a part that nobody saw */
  chosen: boolean;
  /** how far the chosen one is, about */
  metres?: number;
  swipe: boolean; old: boolean; floor: FloorLine; onRetry: () => void; onPhoto?: () => void;
}) {
  const y = useSpringTo(-bottom, 'pnH');
  const line = useSyncExternalStore(look.subscribe, () => {
    const l = look.get();
    return lineOf({ mode, sharp, dark: look.dark(), limit: chosen && l !== null && atLimit(l), swipe: swipe && !l?.byHand, old, floor });
  });
  if (!shown) return null;
  const fixed = [...(metres !== undefined ? [farWords(metres)] : []), ...(mode === 'above' ? [BUILDING.approximate] : []), ...(more > 0 ? [SHELL.notMarked(more)] : [])].join('. ');
  const action = line === 'failed' ? { label: COMMON.tryAgain, run: onRetry } : line === 'limit' && onPhoto ? { label: INSIDE.seePhoto, run: onPhoto } : null;
  return (
    <Animated.View pointerEvents="box-none" style={[styles.note, { transform: [{ translateY: y.value }] }]}>
      {line ? (
        <View pointerEvents="none">{line === 'floorComing' ? <ComingWords /> : <Txt t="hint" center color={K.textOnCamera} accessibilityLiveRegion="polite" style={styles.shadow}>{LINES[line]}</Txt>}</View>
      ) : null}
      {action ? (
        <Press label={action.label} onPress={action.run} style={styles.action}>
          <Glass radius={20} style={styles.actionGlass} />
          <Txt t="tileLabel" color={K.mint}>{action.label}</Txt>
        </Press>
      ) : null}
      {fixed && (mode === 'above' || !line) ? (
        <View pointerEvents="none"><Txt t="hint" center color={K.textOnCamera} style={styles.shadow}>{fixed}</Txt></View>
      ) : null}
    </Animated.View>
  );
}

/** Only after a moment: most pictures are there before anyone could read it. */
function Opening({ centreY }: { centreY: number }) {
  const [late, setLate] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setLate(true), 350);
    return () => clearTimeout(t);
  }, []);
  if (!late) return null;
  return (
    <View pointerEvents="none" style={[styles.opening, { top: centreY - 30 }]} accessible accessibilityLiveRegion="polite" accessibilityLabel={SHELL.opening}>
      <Spinner />
      <Txt t="hint" center color={K.text2}>{SHELL.opening}</Txt>
    </View>
  );
}

function Flat({ stage, space, selectedId, onMarker, first, empty, onRetry, facing }: {
  stage: StageData; space: StageSpace; selectedId: string | null; onMarker: (id: string) => void; first: string | undefined; empty: string; onRetry?: () => void; facing?: number;
}) {
  const scale = useTextScale();
  const [picked, setPicked] = useState<{ spot: string; for: string | null } | null>(null);
  // A find that was chosen shows the spot it was seen from, until another spot is picked
  const spot = (picked && picked.for === selectedId ? picked.spot : (first ?? picked?.spot)) ?? stage.map[0]?.key ?? '';
  const free = Math.max(0, space.height - space.top - space.bottom);
  const words = (22 + (stage.map.length > 1 ? 60 : 0) + (onRetry ? 90 : 0)) * scale;
  const size = Math.max(200, Math.min(space.width - 2 * S.side, free - words - 24, 400));
  return (
    <ScrollView
      style={[styles.flat, { top: space.top + 6, height: Math.max(0, free - 6) }]}
      contentContainerStyle={styles.flatBody} showsVerticalScrollIndicator={false} overScrollMode="never"
    >
      {onRetry ? (
        <View style={styles.failed} accessibilityLiveRegion="polite">
          <Txt t="rowText" center color={K.text2}>{SHELL.notOpened}</Txt>
          <MainButton label={COMMON.tryAgain} tone="tile" style={styles.retry} onPress={onRetry} />
        </View>
      ) : null}
      {stage.map.length > 0 ? (
        <FlatMap spots={stage.map} spot={spot} onSpot={(key) => setPicked({ spot: key, for: selectedId })} selectedId={selectedId} onMarker={onMarker} size={size} facing={facing} />
      ) : (
        <Txt t="subtitle" center color={K.text2}>{empty}</Txt>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  own: { zIndex: 0 },
  hidden: { opacity: 0 },
  layers: { position: 'absolute', right: S.side - 1, zIndex: 1000 }, // over the markers, which have their own order
  marker: { position: 'absolute', left: 0, top: 0 },
  top: { zIndex: 1000 },
  cover: { backgroundColor: K.night },
  fadeTop: { position: 'absolute', left: 0, right: 0, top: 0, height: 120, backgroundImage: 'linear-gradient(to bottom, rgba(0,0,0,0.55), rgba(0,0,0,0))' },
  fadeLow: { position: 'absolute', left: 0, right: 0 },
  row: {
    position: 'absolute', left: S.side, right: S.side, bottom: LOW.gap + LOW.strip + LOW.between, height: LOW.row, flexDirection: 'row', alignItems: 'center',
    justifyContent: 'space-between',
  },
  right: { width: 2 * Z.minTouch, alignItems: 'flex-end' }, // as wide as the switch on the left, so that the zoom steps are in the middle
  strip: { position: 'absolute', left: S.side, right: S.side, bottom: LOW.gap },
  note: { position: 'absolute', left: 24, right: 24, bottom: 10, alignItems: 'center' },
  action: { minHeight: Z.minTouch, minWidth: Z.minTouch, paddingHorizontal: 18, alignItems: 'center', justifyContent: 'center' },
  actionGlass: { position: 'absolute', left: 0, right: 0, top: 4, bottom: 4 },
  shadow: { textShadowColor: 'rgba(0,0,0,0.7)', textShadowOffset: { width: 0, height: 1 }, textShadowRadius: 6 },
  opening: { position: 'absolute', left: 24, right: 24, alignItems: 'center', gap: 8 },
  flat: { position: 'absolute', left: 0, right: 0 },
  flatBody: { flexGrow: 1, justifyContent: 'center', alignItems: 'center', gap: 10, paddingVertical: 6 },
  failed: { alignItems: 'center', gap: 8, paddingHorizontal: 24 },
  retry: { alignSelf: 'center', minHeight: 48 },
});
