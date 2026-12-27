import { useIsFocused } from 'expo-router';
import { useEffect, useRef } from 'react';
import { BackHandler } from 'react-native';

import { type BackLayer, createBackStack } from './backOrder';

const stack = createBackStack();
let sub: { remove: () => void } | null = null;

function add(layer: BackLayer, run: () => boolean | void) {
  const remove = stack.add(layer, run);
  sub ??= BackHandler.addEventListener('hardwareBackPress', () => stack.press());
  return () => {
    remove();
    if (stack.size() > 0) return;
    sub?.remove();
    sub = null;
  };
}

/**
 * Take the back button and the back gesture while `active` and while this screen is in front. What closes first is decided
 * by `layer`, not by which part was drawn last: see BACK_ORDER. Return false from `onBack` to pass it on.
 * PanelScreen already does 'panel'. The Menu part closes itself.
 */
export function useBack(layer: BackLayer, active: boolean, onBack: () => boolean | void): void {
  const inFront = useIsFocused();
  const latest = useRef(onBack);
  useEffect(() => {
    latest.current = onBack;
  });
  useEffect(() => (active && inFront ? add(layer, () => latest.current()) : undefined), [active, inFront, layer]);
}
