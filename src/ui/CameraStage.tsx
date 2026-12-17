import { ReactNode } from 'react';
import { Dimensions, Pressable, Text, View } from 'react-native';
import Svg, { Line } from 'react-native-svg';

import { C, F } from './theme';

/** The 3:4 camera window shared by the camera screens (matches the 3:4 frames the pipeline analyses). */
export function useStageSize() {
  const w = Dimensions.get('window').width;
  return { w, h: Math.round((w * 4) / 3) };
}

export function CameraStage({ children, grid, zoom, onZoom, zooms = [1, 2, 3] }: {
  children: ReactNode; grid?: boolean; zoom?: number; onZoom?: (z: number) => void; zooms?: number[];
}) {
  const { w, h } = useStageSize();
  return (
    <View style={{ width: w, height: h, backgroundColor: C.raised, overflow: 'hidden' }}>
      {children}
      {grid ? (
        <Svg width={w} height={h} style={{ position: 'absolute' }} pointerEvents="none">
          {[1, 2].map((k) => (
            <Line key={`v${k}`} x1={(w * k) / 3} y1={0} x2={(w * k) / 3} y2={h} stroke="rgba(243,243,240,0.35)" strokeWidth={1} />
          ))}
          {[1, 2].map((k) => (
            <Line key={`h${k}`} x1={0} y1={(h * k) / 3} x2={w} y2={(h * k) / 3} stroke="rgba(243,243,240,0.35)" strokeWidth={1} />
          ))}
        </Svg>
      ) : null}
      {onZoom ? (
        <View style={{ position: 'absolute', left: 0, right: 0, bottom: 4, flexDirection: 'row', justifyContent: 'center' }}>
          {zooms.map((z) => {
            const on = z === zoom;
            return (
              <Pressable
                key={z}
                accessibilityRole="button"
                accessibilityLabel={`Zoom ${z} times`}
                accessibilityState={{ selected: on }}
                onPress={() => onZoom(z)}
                style={{ width: 48, height: 48, alignItems: 'center', justifyContent: 'center' }}
              >
                <View style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: C.base, alignItems: 'center', justifyContent: 'center' }}>
                  <Text style={{ fontFamily: F.monoMedium, fontSize: 12, color: on ? C.ink : C.muted }}>{on ? `${z}×` : `${z}`}</Text>
                </View>
              </Pressable>
            );
          })}
        </View>
      ) : null}
    </View>
  );
}
