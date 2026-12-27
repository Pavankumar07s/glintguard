import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  type AccessibilityActionEvent, Animated, Keyboard, PanResponder, Pressable, ScrollView, type ScrollViewInstance, StyleSheet, useWindowDimensions, View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { fx } from '../fx';
import { clamp, nearestIndex, rubber } from '../springMath';
import { SeriousContext, useSpring } from '../springs';
import { K, R, S } from '../tokens';
import { EDGE, SOLID } from './Glass';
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
  /** 'fit': as tall as its content. 'room': three heights, 88, 306 and as tall as needed; drag between them. */
  heights?: 'fit' | 'room';
  /** With 'room': 0 low, 1 middle, 2 tall. */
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
  /** Told how tall the panel is heading to be, 0 when closed: the room picture moves out of its way. */
  onHeight?: (height: number) => void;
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
  const [layers, setLayers] = useState<{ id: string; out: { id: string; node: ReactNode } | null }>({ id, out: null });
  const lastNode = useRef<ReactNode>(children);
  if (layers.id !== id) setLayers({ id, out: open ? { id: layers.id, node: lastNode.current } : null });
  useEffect(() => {
    lastNode.current = children;
  });
  const [sizes, setSizes] = useState<Record<string, number>>({});
  const measured = sizes[id];
  const onSize = useCallback((key: string, height: number) => {
    setSizes((s) => (Math.abs((s[key] ?? 0) - height) < 0.5 ? s : { ...s, [key]: height }));
  }, []);

  // ---- Heights ----
  const full = Math.min(tallest, measured ?? 306);
  const stops = heights === 'room' ? [Math.min(full, 88 * scale), Math.min(full, 306 * scale), full] : [full];
  const target = heights === 'room' ? stops[stop] : full;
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
      onHeight?.(0);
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
    onHeight?.(target);
    // onHeight and sounds are read when something moves, they don't move it
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, ready, id, target, h, y]);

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
  const live = useRef({ heights, stops, full, bottom, onClose, scrolls, stop, setStop: (_: number) => {} });
  useEffect(() => {
    live.current = {
      heights, stops, full, bottom, onClose, scrolls, stop,
      setStop: (i) => {
        setInnerStop(i);
        onStop?.(i);
      },
    };
  });
  const [pan] = useState(() => {
    const away = (p: { full: number; bottom: number }) => p.full + p.bottom + 30; // the slide from in place to gone
    const finish = (dy: number, vy: number) => {
      const p = live.current;
      const start = drag.current;
      drag.current = null;
      if (!start) return;
      if (p.heights === 'room') {
        const height = h.now().x;
        const i = nearestIndex(p.stops, height - vy * THROW_MS);
        h.to(p.stops[i], { velocity: -vy * 1000 });
        fx('detent');
        if (i !== p.stop) p.setStop(i);
        return;
      }
      if (p.onClose && dy > 0 && (y.now().x > 0.24 || vy > 0.5)) {
        y.to(1, { velocity: (vy * 1000) / away(p) }); // keep the finger's speed; closing for real takes it from here
        p.onClose();
        // The screen may answer with other content instead of closing: then come back up.
        setTimeout(() => {
          if (shown.current && !drag.current && y.target() !== 0) y.to(0);
        }, 60);
        return;
      }
      h.to(p.full);
      y.to(0, { velocity: (vy * 1000) / away(p) });
    };
    return PanResponder.create({
      onMoveShouldSetPanResponderCapture: (_, g) => {
        if (Math.abs(g.dy) < 7 || Math.abs(g.dy) < Math.abs(g.dx) * 1.2) return false;
        return !live.current.scrolls || (g.dy > 0 && scrollY.current <= 0);
      },
      onPanResponderGrant: () => {
        const p = live.current;
        // Three heights: only the height is dragged, and a slide in progress goes on
        drag.current = { h: h.stop(), down: p.heights === 'room' ? 0 : y.stop() * away(p) };
        Keyboard.dismiss();
      },
      onPanResponderMove: (_, g) => {
        const d = drag.current;
        const p = live.current;
        if (!d) return;
        const down = d.down + g.dy;
        if (p.heights === 'room') h.jump(rubber(d.h - g.dy, p.stops[0], p.stops[2]));
        else if (down > 0 && p.onClose) {
          h.jump(p.full);
          y.jump(down / away(p));
        } else {
          y.jump(0);
          h.jump(rubber(p.full - down, p.full, p.full));
        }
      },
      onPanResponderRelease: (_, g) => finish(g.dy, g.vy),
      onPanResponderTerminate: (_, g) => finish(g.dy, 0),
      onPanResponderTerminationRequest: () => false,
    });
  });

  const step = (e: AccessibilityActionEvent) => {
    const i = clamp(stop + (e.nativeEvent.actionName === 'increment' ? 1 : -1), 0, 2);
    if (i === stop) return;
    fx('detent');
    setInnerStop(i);
    onStop?.(i);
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
          {[layers.out, { id, node: children }].map((l) =>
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
                {l.node}
              </Layer>
            ) : null,
          )}
          <View
            style={styles.barArea}
            pointerEvents={heights === 'room' ? 'auto' : 'none'}
            accessible={heights === 'room'}
            accessibilityRole="adjustable"
            accessibilityLabel="Panel size"
            accessibilityValue={{ text: ['Small', 'Medium', 'Large'][stop] }}
            accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
            onAccessibilityAction={step}
          >
            <View style={styles.bar} />
          </View>
        </Animated.View>
        <View pointerEvents="none" style={styles.bottomEdge} />
      </Animated.View>
    </View>
  );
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
  barArea: { position: 'absolute', alignSelf: 'center', top: 0, width: 96, height: 16, alignItems: 'center', paddingTop: 6 },
  bar: { width: 34, height: 5, borderRadius: 3, backgroundColor: 'rgba(255,255,255,0.28)' },
  bottomEdge: {
    position: 'absolute', left: 0, right: 0, bottom: 0, height: R.panel, borderBottomLeftRadius: R.panel, borderBottomRightRadius: R.panel,
    borderWidth: 0.5, borderTopWidth: 0, borderColor: 'rgba(255,255,255,0.13)',
  },
});
