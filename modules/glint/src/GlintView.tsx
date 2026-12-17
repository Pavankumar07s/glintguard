import { requireNativeView } from 'expo';
import * as React from 'react';

import { GlintCameraViewProps, GlintCameraViewRef } from './Glint.types';

const NativeView = requireNativeView<GlintCameraViewProps & { ref?: React.Ref<GlintCameraViewRef> }>('Glint');

/** Live camera preview + torch-pulsed scan controller (native, Camera2). */
export default function GlintCameraView(
  props: GlintCameraViewProps & { ref?: React.Ref<GlintCameraViewRef> },
) {
  return <NativeView {...props} />;
}
