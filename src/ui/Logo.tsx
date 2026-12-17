import Svg, { Circle, ClipPath, Defs, G, Mask, Polygon, Rect } from 'react-native-svg';

import { C } from './theme';

/** GlintGuard symbol: a circle split by a refracted cut, with a round aperture. */
export function Logo({ size = 72, color = C.brand }: { size?: number; color?: string }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 100 100" accessibilityLabel="GlintGuard symbol">
      <Defs>
        <ClipPath id="gg-a">
          <Polygon points="77.4,-14.5 18,112.3 -60,112.3 -60,-14.5" />
        </ClipPath>
        <ClipPath id="gg-b">
          <Polygon points="82,-12.3 160,-12.3 160,114.5 22.6,114.5" />
        </ClipPath>
        <Mask id="gg-m" x="0" y="0" width="100" height="100">
          <Rect x="0" y="0" width="100" height="100" fill="#FFFFFF" />
          <Circle cx="50" cy="50" r="10" fill="#000000" />
        </Mask>
      </Defs>
      <Circle cx="50" cy="50" r="40" fill={color} clipPath="url(#gg-a)" mask="url(#gg-m)" />
      <G transform="translate(-3 6.3)">
        <Circle cx="50" cy="50" r="40" fill={color} clipPath="url(#gg-b)" mask="url(#gg-m)" />
      </G>
    </Svg>
  );
}
