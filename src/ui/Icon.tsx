import Svg, { Circle, Path } from 'react-native-svg';

import { C } from './theme';

/** 24 dp, 2 dp stroke, round ends (paths traced from the design's icon set). */
const P: Record<string, (string | ['c', number, number, number])[]> = {
  back: ['M14.5 6 8.5 12l6 6'],
  close: ['M6.5 6.5l11 11M17.5 6.5l-11 11'],
  next: ['M5 12h14M13.5 6.5 19 12l-5.5 5.5'],
  open: ['M9.5 6l6 6-6 6'],
  torch: ['M13 3 6 13h5.5l-1 8 7-10H12z'],
  torchOff: ['M13 3 6 13h5.5l-1 8 7-10H12z', 'M4 4l16 16'],
  focus: ['M4 8V6.5A2.5 2.5 0 0 1 6.5 4H8M16 4h1.5A2.5 2.5 0 0 1 20 6.5V8M20 16v1.5a2.5 2.5 0 0 1-2.5 2.5H16M8 20H6.5A2.5 2.5 0 0 1 4 17.5V16', ['c', 12, 12, 2.5]],
  grid: ['M9.5 4.5v15M14.5 4.5v15M4.5 9.5h15M4.5 14.5h15'],
  help: [['c', 12, 12, 9], 'M9.6 9.3a2.5 2.5 0 0 1 4.8.9c0 1.7-2.4 2.1-2.4 3.6M12 17h.01'],
  room: ['M4.5 10.2 12 4l7.5 6.2V17.5a2.5 2.5 0 0 1-2.5 2.5H7a2.5 2.5 0 0 1-2.5-2.5z', 'M10 20v-4a2 2 0 0 1 4 0v4'],
  switch: ['M19.5 10A7.5 7.5 0 0 0 5.6 7.6M4.5 14a7.5 7.5 0 0 0 13.9 2.4M19.5 4.5V10H14M4.5 19.5V14H10'],
  rescan: ['M19.5 12a7.5 7.5 0 1 1-2.4-5.5M19.5 4.5V9H15'],
  settings: ['M10 7.5h10M4 16.5h10', ['c', 7.5, 7.5, 2.5], ['c', 16.5, 16.5, 2.5]],
  views: [['c', 6, 12, 1.8], ['c', 12, 12, 1.8], ['c', 18, 12, 1.8]],
  vibrate: ['M10 4h4a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM4 9.5v5M20 9.5v5'],
  sound: ['M4 10.5v3A1.5 1.5 0 0 0 5.5 15H8l4.5 3.5v-13L8 9H5.5A1.5 1.5 0 0 0 4 10.5zM16.5 9.5a3.5 3.5 0 0 1 0 5'],
  sensitivity: ['M4 17a8 8 0 0 1 16 0M12 17l4-5'],
  infrared: [['c', 12, 12, 2.5], 'M7.8 7.8a6 6 0 0 0 0 8.4M16.2 7.8a6 6 0 0 1 0 8.4'],
  privacy: ['M12 3.5 5 6v5.5c0 4.2 2.9 7.6 7 9 4.1-1.4 7-4.8 7-9V6z'],
  delete: ['M4 7h16M10 11v6M14 11v6M5.5 7l1 12a2 2 0 0 0 2 1.8h7a2 2 0 0 0 2-1.8l1-12M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2'],
  drag: ['M9 7.5 4.5 12 9 16.5M15 7.5l4.5 4.5-4.5 4.5'],
  wifi: ['M5 10.5a10 10 0 0 1 14 0M8 13.5a5.7 5.7 0 0 1 8 0', ['c', 12, 17, 1.2]],
  share: ['M12 4v11M8 8l4-4 4 4M5 13v5a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-5'],
  phone: ['M7 3h10a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM11 18h2'],
  spark: ['M12 3v5M12 16v5M3 12h5M16 12h5M6.5 6.5l2.8 2.8M14.7 14.7l2.8 2.8M6.5 17.5l2.8-2.8M14.7 9.3l2.8-2.8'],
  download: ['M12 4v11M8 11l4 4 4-4M5 19h14'],
};

export type IconName = keyof typeof P;

export function Icon({ name, size = 24, color = C.ink }: { name: IconName; size?: number; color?: string }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
      {P[name].map((d, i) =>
        typeof d === 'string' ? <Path key={i} d={d} /> : <Circle key={i} cx={d[1]} cy={d[2]} r={d[3]} />,
      )}
    </Svg>
  );
}
