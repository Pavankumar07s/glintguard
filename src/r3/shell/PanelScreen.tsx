import { type ReactNode, useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { Animated, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { MessageHost } from '../parts/Message';
import { Panel } from '../parts/Panel';
import type { Heights } from '../parts/panelHeights';
import { K, S } from '../tokens';
import { usePageNow } from '../update';
import { usePane } from './pane';
import { contentId, createPanels, type Entry, SERIOUS_PANELS, topOf } from './panelStack';
import type { StageSpace } from './stage';
import { useBack } from './useBack';
import { useFade } from './useFade';
import { useInFront } from './useInFront';

/** Names of the panels of a screen and what each needs, for example `{ room: undefined; find: { findId: string } }`. */
export type PanelMap = Record<string, unknown>;
type Name<M> = keyof M & string;
type Args<P> = undefined extends P ? [params?: P] : [params: P];

export type PanelNav<M> = {
  /** What is open, null = no panel. */
  current: { [N in Name<M>]: { id: N; params: M[N] } }[Name<M>] | null;
  /** Only the base panel is there, or none. */
  atBase: boolean;
  /** Open a panel over the one that is there. The same name with other params swaps the content. */
  open: <N extends Name<M>>(id: N, ...args: Args<M[N]>) => void;
  /** One step back: to the parent of docs/08 "Panel and back", or to where it was opened from. False = nothing to close. */
  back: () => boolean;
  /** Back to the base panel, or to no panel. */
  closeAll: () => void;
};

/**
 * The panels of one screen. `base` is the panel that is always there and can't be closed ('room', 'place'); null = none.
 * It may change while the screen is open.
 */
export function usePanels<M extends PanelMap>(base: Name<M> | null): PanelNav<M> {
  const [store] = useState(() => createPanels(base));
  const stack = useSyncExternalStore(store.subscribe, store.get);
  useEffect(() => store.setBase(base), [base, store]);
  return useMemo(() => ({
    current: topOf(stack) as PanelNav<M>['current'],
    atBase: stack.over.length === 0,
    open: (id, ...args) => store.open(id, args[0]),
    back: store.back,
    closeAll: store.closeAll,
  }), [stack, store]);
}

/** One panel. Start `render` with a PanelHeader: `onClose: nav.back` for a cross, `onBack: nav.back` for an arrow. */
export type PanelDef<P> = {
  /** Name for TalkBack. */
  label: string;
  render: (params: P) => ReactNode;
  /** 'room' and 'tiles': three heights that can be dragged (parts/Panel.tsx). Default 'fit'. */
  heights?: Heights;
  /** With three heights, the one it opens at: 0 low, 1 middle. Default: 'tiles' low, 'room' middle. */
  opens?: 0 | 1;
  /** false: it can't be dragged away or closed by a tap beside it. The base panel never can. */
  closable?: boolean;
  /** Darken what is behind. */
  dim?: boolean;
  /** No bounce. By itself for screens 64 to 74: SERIOUS_PANELS. */
  serious?: boolean;
  /** false when the panel plays its own sound. */
  sounds?: boolean;
  /** Space under the content. */
  padBottom?: number;
  /** Runs instead of nav.back for back, the drag and the tap beside it, for example to keep a scan going. */
  onDismiss?: () => void;
};
/** What the stage may do with the panel in front of it. */
export type PanelInFront = {
  /** over its middle height: a tap on the picture then lowers it, and does nothing else */
  tall: boolean;
  /** 0 low, 1 middle, 2 tall */
  to: (stop: 0 | 1 | 2) => void;
};
export type PanelDefs<M> = { [N in Name<M>]: PanelDef<M[N]> };

/**
 * A whole screen: stage, top bar, the one panel, messages, in the right order. It measures the free space for the stage,
 * and does back for its panels. What opens over the panel goes into `children`, a Menu into `menu`.
 */
export function PanelScreen<M extends PanelMap>({ nav, panels, top, stage, bare = false, children, menu, onBack }: {
  nav: PanelNav<M>;
  panels: PanelDefs<M>;
  /** Usually a TopBar. */
  top?: ReactNode;
  stage?: (space: StageSpace, panel: PanelInFront) => ReactNode;
  /** Only the stage: the bar and the panel fade away and can't be touched. They keep their place, so the picture doesn't move. */
  bare?: boolean;
  /** Over the panel, under messages: photos, Show message. */
  children?: ReactNode;
  /** Over everything. */
  menu?: ReactNode;
  /** Back when no panel can be closed. Left out: Android's own back, one screen up. */
  onBack?: () => void;
}) {
  const insets = useSafeAreaInsets();
  const pane = usePane();
  const win = useWindowDimensions();
  const [size, setSize] = useState({ width: win.width, height: win.height });
  const [barHeight, setBarHeight] = useState(46);
  const [panelHeight, setPanelHeight] = useState(0);
  const [tall, setTall] = useState(false);
  const [stops, setStops] = useState<Record<string, number>>({});
  const bars = useFade(!bare);

  // While the panel slides away it keeps what was in it
  const open = nav.current as Entry | null;
  const [last, setLast] = useState<Entry | null>(open);
  if (open && open !== last && (last === null || contentId(open) !== contentId(last))) setLast(open);
  const shown = open ?? last;
  const name = shown?.id ?? '';
  const key = shown ? contentId(shown) : ''; // another find is another panel: it opens at its own height
  const def = shown ? (panels as Record<string, PanelDef<unknown>>)[shown.id] : null;

  // The base panel keeps the height it was given. The others open at their own again, once everything over the base was closed
  const level = open === null ? 'none' : nav.atBase ? 'base' : 'over';
  const [was, setWas] = useState(level);
  if (level !== was) {
    setWas(level);
    if (level === 'base') setStops((s) => (key in s ? { [key]: s[key] } : {}));
    else if (was === 'none') setStops({});
  }
  const setStop = (stop: number) => setStops((s) => ({ ...s, [key]: stop }));

  const dismiss = useCallback(() => (def?.onDismiss ? def.onDismiss() : void nav.back()), [def, nav]);
  useBack('panel', !nav.atBase, dismiss);
  useBack('screen', !!onBack, () => onBack?.());
  // Nothing is open over the page, or it is the one about updates: a new version may be looked for. A safety panel stops even a download
  const inFront = useInFront();
  const over = nav.current?.id ?? '';
  usePageNow(!inFront ? null : SERIOUS_PANELS.has(over) ? 'serious' : nav.atBase || over === 'updates' ? 'quiet' : 'panel');

  // The same place as in Panel.tsx
  const under = insets.bottom > 32 ? insets.bottom + S.panelInset : S.panelInset;
  const barTop = insets.top + 12;
  const space: StageSpace = { ...size, top: barTop + (top ? barHeight : 0), bottom: panelHeight > 0 ? panelHeight + under : 0 };

  return (
    <View
      style={styles.root}
      onLayout={(e) => {
        const { width, height } = e.nativeEvent.layout;
        setSize((s) => (s.width === width && s.height === height ? s : { width, height }));
      }}
    >
      {stage?.(space, { tall, to: setStop })}
      {top ? (
        <Animated.View
          pointerEvents={bare ? 'none' : 'box-none'} importantForAccessibility={bare ? 'no-hide-descendants' : 'auto'}
          style={[styles.top, { top: barTop, opacity: bars }]}
          onLayout={(e) => setBarHeight(Math.round(e.nativeEvent.layout.height))}
        >
          {top}
        </Animated.View>
      ) : null}
      {/* Always here, also before the first one opens: a Panel that appears already open doesn't slide in */}
      <Animated.View
        pointerEvents={bare ? 'none' : 'box-none'} importantForAccessibility={bare ? 'no-hide-descendants' : 'auto'} needsOffscreenAlphaCompositing
        style={[StyleSheet.absoluteFill, { opacity: bars }]}
      >
        <Panel
          open={open !== null && !!def} id={key} label={def?.label} heights={def?.heights} dim={def?.dim} sounds={def?.sounds}
          serious={def?.serious ?? SERIOUS_PANELS.has(name)} padBottom={def?.padBottom}
          stop={stops[key] ?? def?.opens ?? (def?.heights === 'tiles' ? 0 : 1)} onStop={setStop}
          onClose={nav.atBase || def?.closable === false ? undefined : dismiss}
          onHeight={(height, over) => { setPanelHeight(height); setTall(over); }}
        >
          {shown && def ? def.render(shown.params) : null}
        </Panel>
      </Animated.View>
      {children}
      {/* One message, one place: the page that was opened has it */}
      {pane === 'list' ? null : <MessageHost top={barTop + (top ? barHeight : 46) + 10} />}
      {menu}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: K.night },
  top: { position: 'absolute', left: 0, right: 0 },
});
