import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  type AccessibilityActionEvent, Animated, Keyboard, PanResponder, Pressable, ScrollView, type ScrollViewInstance, StyleSheet, useWindowDimensions, View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { fx } from '../fx';
import { clamp, nearestIndex, rubber } from '../springMath';
import { SeriousContext, useSpring } from '../springs';
import { R, S } from '../tokens';
import { EDGE, SOLID } from './Glass';
import { type Heights, lowOf, nextStop, panelStops } from './panelHeights';
import { useTextScale } from './Txt';

/** Panel content on its way out: gone in about 60 ms, so the next can arrive. */
const OUT = { stiffness: 1500, damping: 78 };
const IN_AFTER_MS = 120;
/** Extra room above the tallest height, so a spring that overshoots isn't cut off. */
const HEADROOM = 40;
/** A flick counts for as far as it would go in this time. */
const THROW_MS = 150;

export type PanelProps = {
  open: boolean;
  /** Name of what is inside ("room", "find"...). A new id swaps the content: old out fast, new in, height by spring. */
  id: string;
  children: ReactNode;
  /**
   * 'fit': as tall as its content. Three heights to drag between, or to tap through on the bar: 'room' 88, 306 and as tall as
   * needed; 'tiles' 188, 408 and as tall as needed. Put what the low one must always show into a PanelLow. When it shows
   * everything, there is only one height.
   */
  heights?: Heights;
  /** With 'room' and 'tiles': 0 low, 1 middle, 2 tall. */
  stop?: number;
  onStop?: (stop: number) => void;
  /** Close button, drag down, or a tap on the dimmed screen behind. Without it the panel can't be dragged away. */
  onClose?: () => void;
  /** Darken what is behind (over the camera). */
  dim?: boolean;
  /** Screens 64 to 74: no bounce. */
  serious?: boolean;
  label?: string;
  /** Click when it opens, changes and closes. false when the screen plays its own. */
  sounds?: boolean;
  /** Told how tall the panel is heading to be, 0 when closed: the room picture moves out of its way. `tall`: over its middle height. */
  onHeight?: (height: number, tall: boolean) => void;
  /** Space under the content. */
  padBottom?: number;
};

/**
 * One panel that changes height and content for every task: keep a single Panel on a screen and change `id`. Fills its
 * parent (the whole screen) and lets touches through above itself.
 */
export function Panel(props: PanelProps) {
  return (
    <SeriousContext value={!!props.serious}>
      <PanelBody {...props} />
    </SeriousContext>
  );
}

type First = { height: number; short: boolean };
const LowContext = createContext<{ least: number; report: (first: First) => void } | null>(null);

/** The first part of a panel's content: what its low height shows. The rest starts below it, so nothing is cut in half there. */
export function PanelLow({ children, padBottom = 0, short = false }: {
  children: ReactNode;
  /** between its content and the edge of the panel */
  padBottom?: number;
  /** less than the low height has room for: the panel is then as low as this part */
  short?: boolean;
}) {
  const low = useContext(LowContext); // `least` 0: a panel with one height
  return <View onLayout={(e) => low?.report({ height: e.nativeEvent.layout.height, short })} style={{ minHeight: short ? 0 : low?.least, paddingBottom: padBottom }}>{children}</View>;
}

function PanelBody({
  open, id, children, heights = 'fit', stop: stopProp, onStop, onClose, dim, label = 'Panel', sounds = true, onHeight, padBottom = 22,
}: PanelProps) {
  const insets = useSafeAreaInsets();
  const win = useWindowDimensions();
  const scale = useTextScale();
  // The panel sits 8 from the bottom, over the gesture bar as in the design, but above a three-button bar.
  const bottom = insets.bottom > 32 ? insets.bottom + S.panelInset : S.panelInset;
  const tallest = Math.min(heights === 'room' ? 660 : 792, win.height - insets.top - 12 - bottom);

  const h = useSpring(306, 'pnH');
  const y = useSpring(1, 'pnY'); // 1 = below the screen, 0 = in place
  const lift = useSpring(0, 'pnY'); // dp above the keyboard

  const [innerStop, setInnerStop] = useState(1);
  const stop = clamp(stopProp ?? innerStop, 0, 2);
  const [alive, setAlive] = useState(open);
  if (open && !alive) setAlive(true);

  // ---- Content: the current one, and the one on its way out ----
  const [layers, setLayers] = useState<{ id: string; out: { id: string; node: ReactNode; least: number } | null }>({ id, out: null });
  const least = lowOf(heights, scale);
  const lastNode = useRef<ReactNode>(children);
  const lastLeast = useRef(least);
  if (layers.id !== id) setLayers({ id, out: open ? { id: layers.id, node: lastNode.current, least: lastLeast.current } : null });
  useEffect(() => {
    lastNode.current = children;
    lastLeast.current = least;
  });
  const [sizes, setSizes] = useState<Record<string, number>>({});
  const measured = sizes[id];
  const onSize = useCallback((key: string, height: number) => {
    setSizes((s) => (Math.abs((s[key] ?? 0) - height) < 0.5 ? s : { ...s, [key]: height }));
  }, []);
  const [firsts, setFirsts] = useState<Record<string, First>>({});
  const onFirst = useCallback((key: string, first: First) => {
    setFirsts((s) => (s[key]?.short === first.short && Math.abs(s[key].height - first.height) < 0.5 ? s : { ...s, [key]: first }));
  }, []);

  // ---- Heights ----
  const stops = panelStops(heights, { content: measured ?? 306, tallest, scale, first: firsts[id]?.height, short: firsts[id]?.short, pad: padBottom });
  const full = stops[stops.length - 1];
  const target = stops[Math.min(stop, stops.length - 1)];
  const tall = stops.length > 1 && target > stops[1] + 0.5;
  const atTop = target >= full - 0.5;
  const scrolls = atTop && (measured ?? 0) > tallest + 1;

  const scrollY = useRef(0);
  const drag = useRef<{ h: number; down: number } | null>(null); // height, and how far it was slid down, when grabbed
  const shown = useRef(false); // in place, or on its way there
  const wasOpen = useRef(open); // no sound for a panel that is there when the screen opens
  const wasId = useRef(id);
  const ready = measured !== undefined;
  useEffect(() => {
    if (!open) {
      if (shown.current) {
        shown.current = false;
        Keyboard.dismiss();
        y.to(1, { spring: { stiffness: 190, damping: 28 }, onEnd: (arrived) => arrived && setAlive(false) });
        if (sounds) fx('close');
      } else setAlive(false);
      wasOpen.current = false;
      wasId.current = id;
      onHeight?.(0, false);
      return;
    }
    if (!ready) return; // wait for the first layout, so it comes in at its own height
    if (!shown.current) {
      shown.current = true;
      drag.current = null;
      if (y.now().x > 0.9) h.jump(target);
      else h.to(target);
      if (wasOpen.current) y.jump(0);
      else {
        y.to(0);
        if (sounds) fx('open');
      }
    } else {
      if (wasId.current !== id && sounds) fx('open');
      if (!drag.current) {
        if (Math.abs(h.target() - target) > 0.5) h.to(target);
        if (y.target() !== 0) y.to(0);
      }
    }
    wasOpen.current = true;
    wasId.current = id;
    onHeight?.(target, tall);
    // onHeight and sounds are read when something moves, they don't move it
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, ready, id, target, tall, h, y]);

  // ---- Keyboard ----
  useEffect(() => {
    const show = Keyboard.addListener('keyboardDidShow', (e) => {
      const over = e.endCoordinates.height + insets.bottom - bottom + S.panelInset;
      const free = win.height - insets.top - 12 - bottom - h.target(); // never push the title off the screen
      lift.to(clamp(over, 0, Math.max(0, free)));
    });
    const hide = Keyboard.addListener('keyboardDidHide', () => lift.to(0));
    return () => {
      show.remove();
      hide.remove();
    };
  }, [bottom, h, insets.bottom, insets.top, lift, win.height]);

  // ---- Drag from anywhere on it. The finger is in charge: follow exactly, then carry the speed on. ----
  const live = useRef({ stops, bottom, onClose, scrolls, stop, setStop: (_: number) => {} });
  useEffect(() => {
    live.current = {
      stops, bottom, onClose, scrolls, stop,
      setStop: (i) => {
        setInnerStop(i);
        onStop?.(i);
      },
    };
  });
  const [pan] = useState(() => {
    // Below its lowest height it slides down, if it can be closed; above that, its height follows the finger
    const away = (height: number, p: { bottom: number }) => height + p.bottom + 30; // the slide from in place to gone
    const finish = (dy: number, vy: number) => {
      const p = live.current;
      const start = drag.current;
      drag.current = null;
      if (!start) return;
      const low = p.stops[0];
      const down = p.onClose ? y.now().x : 0;
      if (p.onClose && down > 0 && dy > 0 && (down > 0.24 || vy > 0.5)) {
        y.to(1, { velocity: (vy * 1000) / away(low, p) }); // keep the finger's speed; closing for real takes it from here
        p.onClose();
        // The screen may answer with other content instead of closing: then come back up.
        setTimeout(() => {
          if (shown.current && !drag.current && y.target() !== 0) y.to(0);
        }, 60);
        return;
      }
      if (p.onClose) y.to(0, { velocity: down > 0 ? (vy * 1000) / away(low, p) : 0 });
      if (p.stops.length === 1) {
        h.to(low);
        return;
      }
      const i = down > 0 ? 0 : nearestIndex(p.stops, h.now().x - vy * THROW_MS);
      h.to(p.stops[i], { velocity: down > 0 ? 0 : -vy * 1000 });
      fx('detent');
      if (i !== p.stop) p.setStop(i);
    };
    return PanResponder.create({
      onMoveShouldSetPanResponderCapture: (_, g) => {
        if (Math.abs(g.dy) < 7 || Math.abs(g.dy) < Math.abs(g.dx) * 1.2) return false;
        return !live.current.scrolls || (g.dy > 0 && scrollY.current <= 0);
      },
      onPanResponderGrant: () => {
        const p = live.current;
        const height = h.stop();
        // One that can't be closed: only the height is dragged, and a slide in progress goes on
        drag.current = { h: height, down: p.onClose ? y.stop() * away(height, p) : 0 };
        Keyboard.dismiss();
      },
      onPanResponderMove: (_, g) => {
        const d = drag.current;
        const p = live.current;
        if (!d) return;
        const [low, top] = [p.stops[0], p.stops[p.stops.length - 1]];
        const height = d.h - d.down - g.dy;
        if (height < low && p.onClose) {
          h.jump(low);
          y.jump((low - height) / away(low, p));
        } else {
          if (p.onClose) y.jump(0);
          h.jump(rubber(height, low, top));
        }
      },
      onPanResponderRelease: (_, g) => finish(g.dy, g.vy),
      onPanResponderTerminate: (_, g) => finish(g.dy, 0),
      onPanResponderTerminationRequest: () => false,
    });
  });

  const stepTo = (i: number | null) => {
    if (i === null) return;
    fx('detent');
    setInnerStop(i);
    onStop?.(i);
  };
  const step = (e: AccessibilityActionEvent) => {
    const { actionName } = e.nativeEvent;
    if (actionName !== 'increment' && actionName !== 'decrement') return;
    stepTo(nextStop(stops, stop, actionName === 'increment' ? 1 : -1));
  };

  const frame = tallest + HEADROOM;
  const move = useMemo(() => ({
    slide: Animated.subtract(Animated.multiply(y.value, Animated.add(h.value, bottom + 30)), lift.value),
    rise: Animated.subtract(frame, h.value),
    dim: y.value.interpolate({ inputRange: [0, 1], outputRange: [0.34, 0], extrapolate: 'clamp' }),
  }), [bottom, frame, h, lift, y]);
  const dropOut = useCallback((gone: string) => {
    setLayers((l) => (l.out?.id === gone ? { ...l, out: null } : l));
  }, []);

  if (!alive) return null;
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
      {dim ? (
        <Animated.View
          pointerEvents={open && onClose ? 'auto' : 'none'}
          style={[StyleSheet.absoluteFill, { backgroundColor: '#000000', opacity: move.dim }]}
        >
          {/* The Close button says the same to TalkBack */}
          <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessible={false} importantForAccessibility="no" />
        </Animated.View>
      ) : null}
      {/* A window as tall as the panel can get. The panel slides up inside it, so height moves on the native driver and
          the bottom corners stay round. */}
      <Animated.View pointerEvents="box-none" style={[styles.window, { bottom, height: frame, transform: [{ translateY: move.slide }] }]}>
        <Animated.View
          {...pan.panHandlers}
          pointerEvents={open ? 'auto' : 'none'}
          importantForAccessibility={open ? 'auto' : 'no-hide-descendants'}
          role="region"
          aria-label={label}
          style={[styles.sheet, { height: frame + HEADROOM, transform: [{ translateY: move.rise }] }]}
        >
          {[layers.out, { id, node: children, least }].map((l) =>
            l && (l.id === id) === (l !== layers.out) ? (
              <Layer
                key={l.id}
                id={l.id}
                shown={l !== layers.out}
                first={layers.out === null}
                height={tallest}
                padBottom={padBottom}
                scrolls={l !== layers.out && scrolls}
                onSize={onSize}
                onGone={dropOut}
                onScroll={(top) => {
                  if (l !== layers.out) scrollY.current = top;
                }}
              >
                <Low id={l.id} least={l.least} onFirst={onFirst}>{l.node}</Low>
              </Layer>
            ) : null,
          )}
          {/* The bar: a tap goes to the next height, from the tallest to the lowest */}
          <Pressable
            style={styles.barArea}
            pointerEvents={stops.length > 1 ? 'auto' : 'none'}
            onPress={() => stepTo(nextStop(stops, stop, 1, true))}
            accessible={stops.length > 1}
            importantForAccessibility={stops.length > 1 ? 'auto' : 'no-hide-descendants'}
            accessibilityRole="adjustable"
            accessibilityLabel="Panel size"
            accessibilityValue={{ text: ['Small', 'Medium', 'Large'][Math.min(stop, stops.length - 1)] }}
            accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
            onAccessibilityAction={step}
          >
            <View style={styles.bar} />
          </Pressable>
        </Animated.View>
        <View pointerEvents="none" style={styles.bottomEdge} />
      </Animated.View>
    </View>
  );
}

/** Tells PanelLow how tall it has to be at least, and the panel how tall it got. */
function Low({ id, least, onFirst, children }: { id: string; least: number; onFirst: (id: string, first: First) => void; children: ReactNode }) {
  const value = useMemo(() => ({ least, report: (first: First) => onFirst(id, first) }), [id, least, onFirst]);
  return <LowContext value={value}>{children}</LowContext>;
}

/** One panel content, fading in or out. It is keyed by id, so coming back halfway just turns the spring round. */
function Layer({ id, shown, first, height, padBottom, scrolls, onSize, onGone, onScroll, children }: {
  id: string; shown: boolean; first: boolean; height: number; padBottom: number; scrolls: boolean;
  onSize: (id: string, height: number) => void; onGone: (id: string) => void; onScroll: (top: number) => void; children: ReactNode;
}) {
  const s = useSpring(first ? 1 : 0, 'c_room');
  useEffect(() => {
    if (!shown) {
      s.to(0, { spring: OUT, onEnd: (arrived) => arrived && onGone(id) });
      return;
    }
    if (s.target() === 1) return;
    const wait = setTimeout(() => s.to(1), IN_AFTER_MS);
    return () => clearTimeout(wait);
  }, [id, onGone, s, shown]);
  const list = useRef<ScrollViewInstance>(null);
  useEffect(() => {
    if (!scrolls) list.current?.scrollTo({ y: 0, animated: false }); // a lower panel always shows its top
  }, [scrolls]);
  return (
    <Animated.View
      pointerEvents={shown ? 'auto' : 'none'}
      importantForAccessibility={shown ? 'auto' : 'no-hide-descendants'}
      style={[
        styles.layer,
        {
          height,
          opacity: s.value.interpolate({ inputRange: [0, 1], outputRange: [0, 1], extrapolate: 'clamp' }),
          transform: [{ translateY: s.value.interpolate({ inputRange: [0, 1], outputRange: [shown ? 14 : -6, 0] }) }],
        },
      ]}
    >
      <ScrollView
        ref={list}
        scrollEnabled={scrolls}
        showsVerticalScrollIndicator={false}
        overScrollMode="never"
        keyboardShouldPersistTaps="handled"
        scrollEventThrottle={16}
        onScroll={(e) => onScroll(e.nativeEvent.contentOffset.y)}
      >
        <View onLayout={(e) => onSize(id, e.nativeEvent.layout.height)} style={{ paddingBottom: padBottom }}>{children}</View>
      </ScrollView>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  window: {
    position: 'absolute', left: S.panelInset, right: S.panelInset, overflow: 'hidden',
    borderBottomLeftRadius: R.panel, borderBottomRightRadius: R.panel,
  },
  sheet: {
    position: 'absolute', left: 0, right: 0, top: 0, overflow: 'hidden', backgroundColor: SOLID.panel, boxShadow: EDGE.panel,
    borderTopLeftRadius: R.panel, borderTopRightRadius: R.panel,
  },
  layer: { position: 'absolute', left: 0, right: 0, top: 0 },
  barArea: { position: 'absolute', alignSelf: 'center', top: 0, width: 96, height: 24, alignItems: 'center', paddingTop: 6 },
  bar: { width: 34, height: 5, borderRadius: 3, backgroundColor: 'rgba(255,255,255,0.28)' },
  bottomEdge: {
    position: 'absolute', left: 0, right: 0, bottom: 0, height: R.panel, borderBottomLeftRadius: R.panel, borderBottomRightRadius: R.panel,
    borderWidth: 0.5, borderTopWidth: 0, borderColor: 'rgba(255,255,255,0.13)',
  },
});
