import { requireNativeView } from 'expo';
import * as React from 'react';

import { GlintRoomViewProps } from './Glint.types';

const NativeView = requireNativeView<GlintRoomViewProps>('Glint', 'GlintRoomView');

/**
 * The 3D room, see-through round it. Draw markers in JS from onProject, as siblings on top of it, and give each marker a
 * spoken label: TalkBack can't see into the picture.
 */
export default function GlintRoomView(props: GlintRoomViewProps) {
  return <NativeView {...props} />;
}
