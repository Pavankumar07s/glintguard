import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Animated, FlatList, type FlatListInstance, type GestureResponderEvent, Image, PanResponder, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { PHOTOS } from '../../data/copySettings';
import { usePicture } from '../../data';
import { fx } from '../../fx';
import { type Anchor, Glass, Icon, Press, RoundButton, Spinner, STATES, Txt } from '../../parts';
import { useBack } from '../../shell';
import { useSpring } from '../../springs';
import { K } from '../../tokens';
import { type PhotoItem, photoWords } from './list';
import { axisOf, closes, fitted, NO_ZOOM, pinch, type Point, settle, tapZoom, turnBy, type Zoom } from './zoom';

/** Between two photos, so that they don't touch while swiping. */
const GAP = 12;
const DOUBLE_TAP_MS = 280;
const THUMB = 48;

/**
 * 097. One photo, whole: pinch or tap twice to look closer, swipe for the next one, pull down to close. Fills its parent. It grows
 * from `from`, the tile that was tapped, and stays drawn until it has gone (`open` false).
 */
export function Viewer({ items, id, open, from, onId, onClose, onGone, onShare, onDelete, onOpen }: {
  items: readonly PhotoItem[]; id: string; open: boolean; from: Anchor | null;
  onId: (id: string) => void; onClose: () => void; onGone: () => void;
  onShare: (item: PhotoItem) => void; onDelete: (item: PhotoItem) => void;
  /** the find in its room, or the room */
  onOpen: (item: PhotoItem) => void;
}) {
  const win = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [box, setBox] = useState({ width: win.width, height: win.height });
  const [ratios, setRatios] = useState<Record<string, number>>({});
  const index = Math.max(0, items.findIndex((x) => x.photo.id === id));
  const item = items[index];
  const step = box.width + GAP;

  const grow = useSpring(0, 'gv');
  const page = useSpring(-index * step, 'gx');
  const drop = useSpring(0, 'gv');
  const scale = useSpring(1, 'gv');
  const x = useSpring(0, 'gv');
  const y = useSpring(0, 'gv');
  const zoom = useRef<Zoom>(NO_ZOOM);
  const [zoomed, setZoomed] = useState(false);

  useBack('photo', open, onClose);
  const gone = useRef(onGone);
  useEffect(() => { gone.current = onGone; });
  useEffect(() => {
    drop.to(0); // pulled down: into its tile, or, tapped again while it was closing, back up
    if (open) grow.to(1);
    else grow.to(0, { onEnd: (arrived) => arrived && gone.current() });
  }, [drop, grow, open]);

  const put = (z: Zoom, spring: boolean) => {
    zoom.current = z;
    if (spring) {
      scale.to(z.scale);
      x.to(z.x);
      y.to(z.y);
    } else {
      scale.jump(z.scale);
      x.jump(z.x);
      y.jump(z.y);
    }
    setZoomed(z.scale > 1.05);
  };

  // Another photo: a swipe has already sent the page there; the strip, a delete or a turned phone puts it there at once
  useLayoutEffect(() => {
    if (Math.abs(page.target() + index * step) > 0.5) page.jump(-index * step);
  }, [index, page, step]);
  useLayoutEffect(() => {
    if (zoom.current.scale === 1) return;
    zoom.current = NO_ZOOM;
    scale.jump(1);
    x.jump(0);
    y.jump(0);
    setZoomed(false);
  }, [id, scale, x, y]);

  const turn = (by: -1 | 1) => {
    const next = items[index + by];
    if (!next) return;
    fx('tick');
    page.to(-(index + by) * step);
    onId(next.photo.id);
  };

  // What the fingers need to know, always of the last render
  const live = useRef({ box, fit: box, step, index, count: items.length, turn, put, onClose });
  useEffect(() => {
    live.current = { box, fit: fitted(box, ratios[id] ?? 1), step, index, count: items.length, turn, put, onClose };
  });
  const [pan] = useState(() => {
    type Hold = {
      fingers: number; from: Point; apart: number; zoom: Zoom; axis: 'x' | 'y' | null; page: number; moved: boolean;
      last: { p: Point; t: number }; v: Point;
    };
    let hold: Hold | null = null;
    let tapped: { t: number; p: Point } | null = null;
    /** the middle of the fingers, from the middle of the screen, and how far apart they are */
    const read = (e: GestureResponderEvent) => {
      const { box: b } = live.current;
      const t = e.nativeEvent.touches;
      const all = t.length > 0 ? t.slice(0, 2).map((f) => ({ x: f.pageX, y: f.pageY })) : [{ x: e.nativeEvent.pageX, y: e.nativeEvent.pageY }];
      const p = { x: all.reduce((s, f) => s + f.x, 0) / all.length - b.width / 2, y: all.reduce((s, f) => s + f.y, 0) / all.length - b.height / 2 };
      return { p, fingers: all.length, apart: all.length === 2 ? Math.hypot(all[0].x - all[1].x, all[0].y - all[1].y) : 0 };
    };
    const grab = (e: GestureResponderEvent, moved: boolean, axis: 'x' | 'y' | null = null) => {
      const { p, fingers, apart } = read(e);
      hold = { fingers, from: p, apart, zoom: zoom.current, axis, page: -live.current.index * live.current.step, moved, last: { p, t: Date.now() }, v: { x: 0, y: 0 } };
    };
    const back = () => {
      drop.to(0);
      page.to(-live.current.index * live.current.step);
    };
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: (e) => grab(e, false),
      onPanResponderMove: (e) => {
        const { p, fingers, apart } = read(e);
        // A finger more or less: go on from here
        if (!hold || hold.fingers !== fingers) return grab(e, true, zoom.current.scale > 1 ? null : hold?.axis);
        const now = Date.now();
        if (now > hold.last.t) {
          const dt = now - hold.last.t;
          hold.v = { x: (p.x - hold.last.p.x) / dt, y: (p.y - hold.last.p.y) / dt };
          hold.last = { p, t: now };
        }
        const [dx, dy] = [p.x - hold.from.x, p.y - hold.from.y];
        if (fingers === 2) {
          hold.moved = true;
          if (hold.axis) back();
          hold.axis = null;
          return live.current.put(pinch(hold.zoom, apart / Math.max(1, hold.apart), hold.from, p), false);
        }
        const axis = axisOf(dx, dy);
        if (axis) hold.moved = true;
        if (hold.zoom.scale > 1.05) return live.current.put({ ...hold.zoom, x: hold.zoom.x + dx, y: hold.zoom.y + dy }, false);
        hold.axis ??= axis;
        if (hold.axis === 'x') {
          const { index: i, count } = live.current;
          page.jump(hold.page + ((dx > 0 ? i > 0 : i < count - 1) ? dx : dx * 0.3));
        } else if (hold.axis === 'y') drop.jump(dy > 0 ? dy : dy * 0.2);
      },
      onPanResponderRelease: (e) => {
        const h = hold;
        hold = null;
        if (!h) return;
        const { box: b, fit, index: i, count } = live.current;
        const at = h.last.p;
        if (!h.moved) {
          const now = Date.now();
          const two = tapped !== null && now - tapped.t < DOUBLE_TAP_MS && Math.hypot(at.x - tapped.p.x, at.y - tapped.p.y) < 30;
          tapped = two ? null : { t: now, p: at };
          if (two) {
            fx('tick');
            live.current.put(tapZoom(zoom.current, at, b, fit), true);
          }
          return;
        }
        if (zoom.current.scale !== 1) live.current.put(settle(zoom.current, b, fit), true);
        const [dx, dy] = [at.x - h.from.x, at.y - h.from.y];
        if (h.axis === 'x') {
          const by = turnBy(dx, h.v.x, i > 0, i < count - 1);
          if (by) return live.current.turn(by);
        }
        if (h.axis === 'y' && closes(dy, h.v.y)) {
          fx('close');
          return live.current.onClose(); // it shrinks from where the finger left it
        }
        back();
      },
      onPanResponderTerminate: () => {
        hold = null;
        live.current.put(settle(zoom.current, live.current.box, live.current.fit), true);
        back();
      },
    });
  });

  // From the tile to the whole screen, and back into it
  const start = useMemo(() => (from
    ? { x: from.x + from.width / 2 - box.width / 2, y: from.y + from.height / 2 - box.height / 2, scale: Math.max(0.2, from.width / box.width) }
    : { x: 0, y: 0, scale: 0.9 }), [from, box]);
  const moves = useMemo(() => {
    const mix = (a: number, b: number) => grow.value.interpolate({ inputRange: [0, 1], outputRange: [a, b] });
    const fade = drop.value.interpolate({ inputRange: [0, 420], outputRange: [1, 0], extrapolate: 'clamp' });
    const shown = grow.value.interpolate({ inputRange: [0, 0.6], outputRange: [0, 1], extrapolate: 'clamp' });
    return {
      ground: Animated.multiply(shown, fade),
      chrome: Animated.multiply(
        grow.value.interpolate({ inputRange: [0.5, 1], outputRange: [0, 1], extrapolate: 'clamp' }),
        drop.value.interpolate({ inputRange: [0, 160], outputRange: [1, 0], extrapolate: 'clamp' }),
      ),
      photo: shown,
      grow: [{ translateX: mix(start.x, 0) }, { translateY: Animated.add(mix(start.y, 0), drop.value) }, { scale: mix(start.scale, 1) }],
    };
  }, [grow, drop, start]);

  if (!item) return null;
  const words = photoWords(item);
  const bottom = Math.max(28, insets.bottom + 8);
  return (
    <View
      style={StyleSheet.absoluteFill} pointerEvents={open ? 'auto' : 'none'} accessibilityViewIsModal={open} importantForAccessibility={open ? 'yes' : 'no-hide-descendants'}
      onLayout={(e) => {
        const { width, height } = e.nativeEvent.layout;
        setBox((b) => (b.width === width && b.height === height ? b : { width, height }));
      }}
    >
      <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: K.black, opacity: moves.ground }]} />
      <Animated.View
        {...pan.panHandlers} style={[StyleSheet.absoluteFill, { opacity: moves.photo, transform: moves.grow }]}
        accessible accessibilityRole="adjustable" accessibilityLabel={`${item.name}. ${words}`}
        accessibilityValue={{ text: PHOTOS.position(index + 1, items.length) }}
        accessibilityActions={[
          { name: 'increment', label: PHOTOS.nextOne }, { name: 'decrement', label: PHOTOS.previous },
          { name: 'activate', label: zoomed ? PHOTOS.zoomOut : PHOTOS.zoomIn },
        ]}
        onAccessibilityAction={(e) => {
          const { actionName } = e.nativeEvent;
          if (actionName === 'increment') turn(1);
          else if (actionName === 'decrement') turn(-1);
          else put(tapZoom(zoom.current, { x: 0, y: 0 }, box, fitted(box, ratios[id] ?? 1)), true);
        }}
      >
        <Animated.View style={[StyleSheet.absoluteFill, { transform: [{ translateX: page.value }] }]}>
          {items.slice(Math.max(0, index - 1), index + 2).map((p) => {
            const at = items.indexOf(p);
            const here = p.photo.id === id;
            return (
              <Animated.View
                key={p.photo.id}
                style={[styles.page, { left: at * step, width: box.width, height: box.height }, here && { transform: [{ translateX: x.value }, { translateY: y.value }, { scale: scale.value }] }]}
              >
                <Whole pictureId={p.photo.pictureId} onRatio={(r) => setRatios((all) => (all[p.photo.id] === r ? all : { ...all, [p.photo.id]: r }))} />
              </Animated.View>
            );
          })}
        </Animated.View>
      </Animated.View>

      <Animated.View pointerEvents={open ? 'box-none' : 'none'} style={[StyleSheet.absoluteFill, { opacity: moves.chrome }]}>
        <View style={[styles.back, { top: insets.top + 12 }]}>
          <RoundButton icon="back" label={PHOTOS.back} sound="close" onPress={onClose} size={44} />
        </View>
        <View pointerEvents="box-none" style={[styles.bottom, { bottom }]}>
          <Strip items={items} index={index} width={box.width} onPick={onId} />
          <View pointerEvents="box-none" style={styles.actions}>
            <RoundButton icon="share" label={PHOTOS.share} onPress={() => onShare(item)} size={52} />
            <Press label={PHOTOS.openFind(`${item.name}. ${words}`)} onPress={() => onOpen(item)} style={styles.name}>
              <Glass look="pill" radius={26} style={styles.nameGlass}>
                <Txt t="chip" center>{item.name}</Txt>
                <Txt t="hint" center color={item.state ? STATES[item.state].textColor : K.text2}>{words}</Txt>
              </Glass>
            </Press>
            <RoundButton icon="trash" label={PHOTOS.remove} sound={null} onPress={() => onDelete(item)} size={52} />
          </View>
        </View>
      </Animated.View>
    </View>
  );
}

/** The whole photo, never cut: it can be evidence. */
function Whole({ pictureId, onRatio }: { pictureId: string; onRatio: (ratio: number) => void }) {
  const { uri, failed } = usePicture(pictureId);
  if (failed) return <Icon name="photos" size={56} color={K.text2} />;
  if (!uri) return <Spinner />;
  return (
    <Image
      source={{ uri }} style={StyleSheet.absoluteFill} resizeMode="contain" fadeDuration={0}
      onLoad={(e) => {
        const { width, height } = e.nativeEvent.source;
        if (width > 0 && height > 0) onRatio(width / height);
      }}
    />
  );
}

/** All of them, small, under the photo. */
function Strip({ items, index, width, onPick }: { items: readonly PhotoItem[]; index: number; width: number; onPick: (id: string) => void }) {
  const list = useRef<FlatListInstance>(null);
  const side = Math.max(16, (width - items.length * THUMB) / 2);
  useEffect(() => {
    if (items.length > 1) list.current?.scrollToOffset({ offset: Math.max(0, side + index * THUMB + THUMB / 2 - width / 2), animated: true });
  }, [index, items.length, side, width]);
  if (items.length < 2) return null;
  return (
    <FlatList
      ref={list} horizontal data={items as PhotoItem[]} keyExtractor={(x) => x.photo.id} showsHorizontalScrollIndicator={false} overScrollMode="never"
      style={styles.strip} contentContainerStyle={{ paddingHorizontal: side }} initialNumToRender={10} windowSize={3}
      getItemLayout={(_, i) => ({ length: THUMB, offset: side + THUMB * i, index: i })}
      renderItem={({ item, index: i }) => (
        <Press
          label={`${item.name}. ${photoWords(item)}`} role="radio" state={{ checked: i === index }} sound="detent" inList onPress={() => onPick(item.photo.id)}
          style={styles.thumbHit}
        >
          <SmallPhoto pictureId={item.photo.pictureId} style={[styles.thumb, i === index ? styles.thumbOn : styles.thumbOff]} />
        </Press>
      )}
    />
  );
}

export function SmallPhoto({ pictureId, style }: { pictureId: string; style: React.ComponentProps<typeof View>['style'] }) {
  const { uri, failed } = usePicture(pictureId);
  return (
    <View style={[styles.small, style]}>
      {uri ? <Image source={{ uri }} style={styles.fill} resizeMode="cover" fadeDuration={0} /> : failed ? <Icon name="photos" color={K.text2} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  page: { position: 'absolute', top: 0, alignItems: 'center', justifyContent: 'center' },
  back: { position: 'absolute', left: 16 },
  bottom: { position: 'absolute', left: 0, right: 0, gap: 14 },
  actions: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16 },
  name: { flex: 1 },
  nameGlass: { minHeight: 52, justifyContent: 'center', paddingHorizontal: 16, paddingVertical: 6 },
  strip: { flexGrow: 0, height: THUMB },
  thumbHit: { width: THUMB, height: THUMB, alignItems: 'center', justifyContent: 'center' },
  thumb: { width: 44, height: 44, borderRadius: 11 },
  thumbOn: { borderWidth: 2, borderColor: '#FFFFFF' },
  thumbOff: { opacity: 0.55 },
  small: { overflow: 'hidden', backgroundColor: '#101513', alignItems: 'center', justifyContent: 'center' },
  fill: { width: '100%', height: '100%' },
});
