import Svg, { Path } from 'react-native-svg';

import { K } from '../tokens';
import { type IconName, type IconShape, ICONS } from './iconPaths';

export { ICON_NAMES, type IconName } from './iconPaths';

/** An icon never carries the label: the control around it does. `size` is the height. */
export function Icon({ name, size = 22, color = K.text, stroke, fill }: {
  name: IconName; size?: number; color?: string; stroke?: number; fill?: boolean;
}) {
  const s: IconShape = ICONS[name];
  const box = s.box ?? '0 0 22 22';
  const [, , w, h] = box.split(' ').map(Number);
  const line = stroke ?? s.stroke ?? 1.8;
  return (
    <Svg width={(size * w) / h} height={size} viewBox={box}>
      <Path
        d={s.d}
        fill={(fill ?? s.fill) ? color : 'none'}
        stroke={line > 0 ? color : 'none'}
        strokeWidth={line}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}
