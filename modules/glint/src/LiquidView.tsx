import { requireNativeView } from 'expo';
import * as React from 'react';
import { View } from 'react-native';

import { GlintLiquidViewProps } from './Glint.types';

const NativeView = requireNativeView<GlintLiquidViewProps>('Glint', 'GlintLiquidView');
const FILL = { flex: 1 } as const;

/** The scan liquid. Lay it exactly over GlintCameraView, with the same size. Touches go through it. */
export default function GlintLiquidView({ style, ...props }: GlintLiquidViewProps) {
  return (
    <View style={style} pointerEvents="none" accessible={false} importantForAccessibility="no-hide-descendants">
      <NativeView {...props} style={FILL} />
    </View>
  );
}
