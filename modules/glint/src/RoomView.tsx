import { requireNativeView } from 'expo';
import * as React from 'react';

import { GlintRoomViewProps, GlintRoomViewRef } from './Glint.types';

const NativeView = requireNativeView<GlintRoomViewProps & { ref?: React.Ref<GlintRoomViewRef> }>('Glint', 'GlintRoomView');

/**
 * The 3D room, see-through round it. Draw markers in JS from onProject, as siblings on top of it, and give each marker a
 * spoken label: TalkBack can't see into the picture. On a sharp picture the view draws markers with a `look` itself; JS keeps
 * their touch areas and labels.
 */
export default function GlintRoomView(props: GlintRoomViewProps & { ref?: React.Ref<GlintRoomViewRef> }) {
  return <NativeView {...props} />;
}
