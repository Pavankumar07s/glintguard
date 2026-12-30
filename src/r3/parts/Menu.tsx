import { useCallback, useEffect, useRef, useState } from 'react';
import { Animated, BackHandler, type HostInstance, Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { fx } from '../fx';
import { useSpring } from '../springs';
import { K, S } from '../tokens';
import { EDGE, SOLID } from './Glass';
import { Icon } from './Icon';
import { Txt, useTextScale } from './Txt';

/** Where something is on the screen. */
export type Anchor = { x: number; y: number; width: number; height: number };

export type MenuItem = {
  key: string;
  label: string;
  sub?: string;
  /** true or false makes it a choice; leave it out for an action. */
  checked?: boolean;
  /** Orange words, for deleting. */
  danger?: boolean;
  onPress: () => void;
};

/** A ref for the thing that opens a menu, and a function that says where it is. */
export function useAnchor(): [React.RefObject<HostInstance | null>, (then: (a: Anchor) => void) => void] {
  const ref = useRef<HostInstance>(null);
  const measure = useCallback((then: (a: Anchor) => void) => {
    ref.current?.measureInWindow((x, y, width, height) => then({ x, y, width, height }));
  }, []);
  return [ref, measure];
}

/**
 * A menu that grows from the thing you tapped. Render it last in the screen, filling it. `anchor` null closes it.
 * Back, a tap outside and a choice all close it.
 */
export function Menu({ anchor, items, onClose, width = 256, label = 'Menu' }: {
  anchor: Anchor | null; items: MenuItem[]; onClose: () => void; width?: number; label?: string;
}) {
  const insets = useSafeAreaInsets();
  const win = useWindowDimensions();
  const scale = useTextScale();
  const grow = useSpring(0, 'mnu');
  const root = useRef<HostInstance>(null);
  const [origin, setOrigin] = useState({ x: 0, y: 0 }); // of this overlay, in the same measure as the anchor
  const [wide, setWide] = useState(win.width); // of this overlay: in a wide window it has only a part
  const [tall, setTall] = useState<number | null>(null);
  // Keep the last menu on screen while it closes
  const [last, setLast] = useState<{ anchor: Anchor; items: MenuItem[] } | null>(null);
  if (anchor && (last?.anchor !== anchor || last.items !== items)) setLast({ anchor, items });
  const open = anchor !== null;
  const wasOpen = useRef(false);
  const ready = tall !== null;

  useEffect(() => {
    if (open && !ready) return;
    if (open === wasOpen.current) return;
    wasOpen.current = open;
    if (open) {
      grow.jump(0);
      grow.to(1);
      fx('open');
    } else {
      grow.to(0, {
        spring: { stiffness: 420, damping: 38 },
        onEnd: (arrived) => {
          if (!arrived) return;
          setLast(null);
          setTall(null);
        },
      });
    }
  }, [grow, open, ready]);

  useEffect(() => {
    if (!open) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      fx('close');
      onClose();
      return true;
    });
    return () => sub.remove();
  }, [onClose, open]);

  const now = open && anchor ? { anchor, items } : last;
  if (!now) return null;
  const a = { ...now.anchor, x: now.anchor.x - origin.x, y: now.anchor.y - origin.y };
  const w = Math.min(width * Math.min(scale, 1.4), wide - 2 * S.side);
  const top = insets.top + 8;
  const floor = win.height - Math.max(insets.bottom, 8) - 8;
  const height = Math.min(tall ?? 0, floor - top);
  // Below the tapped thing when it fits there, else above it; it always covers no more than its edge
  const below = a.y + a.height + height + 4 <= floor || a.y < win.height / 2;
  const menuY = Math.max(top, Math.min(below ? a.y + a.height + 4 : a.y - height - 4, floor - height));
  const right = a.x + a.width / 2 > wide / 2;
  const menuX = Math.max(S.side, Math.min(right ? a.x + a.width - w : a.x, wide - S.side - w));
  const originX = Math.max(20, Math.min(a.x + (right ? a.width - 30 : 30) - menuX, w - 20));

  return (
    <View
      ref={root}
      onLayout={(e) => {
        setWide(e.nativeEvent.layout.width);
        root.current?.measureInWindow((x, y) => setOrigin((o) => (o.x === x && o.y === y ? o : { x, y })));
      }}
      style={StyleSheet.absoluteFill}
      pointerEvents={open ? 'auto' : 'none'}
      accessibilityViewIsModal={open}
      importantForAccessibility={open ? 'yes' : 'no-hide-descendants'}
    >
      <Pressable
        style={StyleSheet.absoluteFill}
        accessibilityRole="button"
        accessibilityLabel="Close menu"
        onPress={() => {
          fx('close');
          onClose();
        }}
      />
      <Animated.View
        accessibilityRole="menu"
        aria-label={label}
        style={[
          styles.menu,
          {
            left: menuX, top: menuY, width: w, maxHeight: floor - top,
            opacity: ready ? grow.value.interpolate({ inputRange: [0, 0.625], outputRange: [0, 1], extrapolate: 'clamp' }) : 0,
            transformOrigin: [originX, menuY < a.y ? height : 0, 0],
            transform: [{ scale: grow.value.interpolate({ inputRange: [0, 1], outputRange: [0.7, 1] }) }],
          },
        ]}
      >
        <ScrollView bounces={false} overScrollMode="never" showsVerticalScrollIndicator={false}>
          <View style={styles.items} onLayout={(e) => setTall(e.nativeEvent.layout.height)}>
            {now.items.map((it, i) => {
              const choice = it.checked !== undefined;
              return (
                <Pressable
                  key={it.key}
                  accessibilityRole={choice ? 'radio' : 'menuitem'}
                  accessibilityState={choice ? { checked: it.checked } : undefined}
                  accessibilityLabel={it.sub ? `${it.label}, ${it.sub}` : it.label}
                  onPress={() => {
                    fx('detent');
                    onClose();
                    it.onPress();
                  }}
                  style={({ pressed }) => [
                    styles.item, { minHeight: it.sub ? 56 : 48 }, pressed && { backgroundColor: 'rgba(255,255,255,0.12)' },
                  ]}
                >
                  {i > 0 ? <View style={styles.line} /> : null}
                  <View style={styles.tick}>{it.checked ? <Icon name="check" size={20} stroke={2.5} color={K.green} /> : null}</View>
                  <View style={styles.words}>
                    <Txt t="settingsRow" color={it.danger ? K.orangeText : K.text}>{it.label}</Txt>
                    {it.sub ? <Txt t="note" color="rgba(255,255,255,0.7)" style={styles.sub}>{it.sub}</Txt> : null}
                  </View>
                </Pressable>
              );
            })}
          </View>
        </ScrollView>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  menu: { position: 'absolute', borderRadius: 26, overflow: 'hidden', backgroundColor: SOLID.menu, boxShadow: EDGE.menu },
  items: { paddingVertical: 6 },
  item: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingLeft: 14, paddingRight: 16, paddingVertical: 6 },
  line: { position: 'absolute', left: 44, right: 0, top: 0, height: StyleSheet.hairlineWidth, backgroundColor: K.hairline },
  tick: { width: 20 },
  words: { flex: 1, minWidth: 0 },
  sub: { lineHeight: 17 },
});
