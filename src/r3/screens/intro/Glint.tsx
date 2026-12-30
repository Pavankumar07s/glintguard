import { StyleSheet, View } from 'react-native';
import Svg, { Defs, Ellipse, RadialGradient, Rect, Stop } from 'react-native-svg';

const SIZE = 120;

/** The light a lens throws back: a point with a thin cross. Its middle is the top left corner of its place. Drawn once; move it by its parent. */
export function Glint() {
  return (
    <View style={styles.glint}>
      <Svg width={SIZE} height={SIZE} viewBox="-60 -60 120 120">
        <Defs>
          <RadialGradient id="core" cx="0.5" cy="0.5" r="0.5">
            <Stop offset="0" stopColor="#FFFFFF" stopOpacity={1} />
            <Stop offset="0.3" stopColor="#FFFBEF" stopOpacity={0.85} />
            <Stop offset="1" stopColor="#FFF7E6" stopOpacity={0} />
          </RadialGradient>
          <RadialGradient id="ray" cx="0.5" cy="0.5" r="0.5">
            <Stop offset="0" stopColor="#FFFBEF" stopOpacity={0.8} />
            <Stop offset="1" stopColor="#FFFBEF" stopOpacity={0} />
          </RadialGradient>
        </Defs>
        <Rect x={-60} y={-60} width={120} height={120} fill="none" />
        <Ellipse cx={0} cy={0} rx={56} ry={1.6} fill="url(#ray)" />
        <Ellipse cx={0} cy={0} rx={1.4} ry={36} fill="url(#ray)" />
        <Ellipse cx={0} cy={0} rx={13} ry={13} fill="url(#core)" />
        <Ellipse cx={0} cy={0} rx={4} ry={4} fill="#FFFFFF" />
      </Svg>
    </View>
  );
}

const styles = StyleSheet.create({ glint: { position: 'absolute', left: -SIZE / 2, top: -SIZE / 2, width: SIZE, height: SIZE } });
