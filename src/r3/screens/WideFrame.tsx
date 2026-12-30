import { usePathname } from 'expo-router';
import { type ReactNode, useEffect } from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { GlintBackEdge } from '@glint';

import { PaneContext, usePaneWidths } from '../shell';
import { K } from '../tokens';
import { hasPlacesBeside } from './lists';
import { PlacesList } from './PlacesScreen';

/**
 * Round every Round 3 page (104). From 600 dp the places stay on the left while a place or a room is open on the right; the
 * camera and everything else has the whole window. `children` keeps its place in the tree, so folding the phone or turning a
 * tablet never closes the page that is open. The sides stay clear of a camera hole and of buttons at the side.
 */
export function WideFrame({ children }: { children: ReactNode }) {
  const { width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const beside = hasPlacesBeside(usePathname());
  const widths = usePaneWidths(width - insets.left - insets.right);
  // The liquid edge of the back gesture (100), over every page
  useEffect(() => {
    GlintBackEdge?.watch(true);
    return () => GlintBackEdge?.watch(false);
  }, []);
  const list = beside && widths ? widths.list : 0;
  return (
    <View style={[styles.row, { paddingLeft: insets.left, paddingRight: insets.right }]}>
      {list > 0 ? (
        <View key="list" style={{ width: list }}>
          <PaneContext value="list"><PlacesList /></PaneContext>
        </View>
      ) : null}
      <View key="page" style={styles.page}>
        <PaneContext value={list > 0 ? 'detail' : 'single'}>{children}</PaneContext>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flex: 1, flexDirection: 'row', backgroundColor: K.night },
  page: { flex: 1, minWidth: 0, overflow: 'hidden' },
});
