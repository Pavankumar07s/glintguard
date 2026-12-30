// Path data of the design's icons (assets/r3/icons, copied by script), then the ones the design draws inside its screens
// but ships no file for, then the few drawn here in the same style: 22 grid, 1.8 line, round ends, no fill.

export type IconShape = { d: string; box?: string; fill?: boolean; stroke?: number };

const P = {
  again: { d: 'M17.8 9A7 7 0 1 0 18 12.5M18.3 4.3V9h-4.7' },
  back: { d: 'M13.5 4.5L7 11l6.5 6.5' },
  call: { d: 'M5.3 3.5h2.5l1.5 4-1.9 1.4a10.5 10.5 0 0 0 5.2 5.2l1.4-1.9 4 1.5v2.5a2 2 0 0 1-2.2 2A14.5 14.5 0 0 1 3.3 5.7a2 2 0 0 1 2-2.2z' },
  cam: { d: 'M4.8 7.2h2l1.4-2.3h5.6l1.4 2.3h2A1.8 1.8 0 0 1 19 9v7a1.8 1.8 0 0 1-1.8 1.8H4.8A1.8 1.8 0 0 1 3 16V9a1.8 1.8 0 0 1 1.8-1.8zM11 9.3a2.9 2.9 0 1 0 0 5.8 2.9 2.9 0 0 0 0-5.8z' },
  check: { d: 'M4.5 11.8l4.3 4.2L17.5 6.5' },
  chevron: { d: 'M8.5 4.5L15 11l-6.5 6.5' },
  clock: { d: 'M11 3a8 8 0 1 0 0 16 8 8 0 0 0 0-16zM11 6.8V11l3 2' },
  close: { d: 'M5.5 5.5l11 11M16.5 5.5l-11 11' },
  doc: { d: 'M6 2.8h7l4 4v11.4a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V3.8a1 1 0 0 1 1-1zM13 2.8v4h4M8.2 11h5.6M8.2 14.5h5.6' },
  exit: { d: 'M9 3.5H5.5a1.5 1.5 0 0 0-1.5 1.5v12a1.5 1.5 0 0 0 1.5 1.5H9M9 11h9.5M15 7.3l3.7 3.7-3.7 3.7' },
  'eye-sensitivity': { d: 'M11 2.5v3.5M11 16v3.5M2.5 11H6M16 11h3.5M11 7.8a3.2 3.2 0 1 0 0 6.4 3.2 3.2 0 0 0 0-6.4z' },
  flag: { d: 'M5 19V3.8M5 4.5h11.5l-2.5 4 2.5 4H5' },
  grid: { d: 'M5.5 3.5h11a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2h-11a2 2 0 0 1-2-2v-11a2 2 0 0 1 2-2zM8.5 3.5v15M13.5 3.5v15M3.5 8.5h15M3.5 13.5h15' },
  hotel: { d: 'M3 18V5M3 14.5h16M19 18v-5.5a3 3 0 0 0-3-3H9.5v5M6.3 9.3a1.4 1.4 0 1 0 0 2.8 1.4 1.4 0 0 0 0-2.8z' },
  house: { d: 'M3 10.8L11 4l8 6.8M5.3 9v9h11.4V9M9 18v-4.8h4V18' },
  'layer-glint': { d: 'M11 3l6.5 2.3v5.2c0 4-2.7 6.9-6.5 8.5-3.8-1.6-6.5-4.5-6.5-8.5V5.3zM8 10.9l2.2 2.2 3.9-4.3' },
  'layer-room': { d: 'M11 2.8l7.2 4.1v8.2L11 19.2l-7.2-4.1V6.9zM3.8 6.9L11 11l7.2-4.1M11 11v8.2' },
  'lock-2': { d: 'M6 9.5h10a1.5 1.5 0 0 1 1.5 1.5v6a1.5 1.5 0 0 1-1.5 1.5H6A1.5 1.5 0 0 1 4.5 17v-6A1.5 1.5 0 0 1 6 9.5zM7.5 9.5V7a3.5 3.5 0 0 1 7 0v2.5' },
  lock: { d: 'M6.3 17.5c.9-1.7 1.4-3.5 1.4-5.7a3.3 3.3 0 0 1 6.6 0c0 2.4-.4 4.5-1.2 6.5M11 11.8c0 2.9-.6 5.2-1.8 7M4 14.6c.4-1 .6-1.9.6-2.9a6.4 6.4 0 0 1 10.2-5.1M17.1 9.5c.2.7.3 1.5.3 2.3 0 1.7-.2 3.3-.5 4.7M5.8 4.7a9 9 0 0 1 10.4 0' },
  message: { d: 'M4.5 4h13A1.5 1.5 0 0 1 19 5.5v8a1.5 1.5 0 0 1-1.5 1.5H11l-4.5 3.8V15h-2A1.5 1.5 0 0 1 3 13.5v-8A1.5 1.5 0 0 1 4.5 4zM7 8h8M7 11h5' },
  mic: { d: 'M11 3a2.7 2.7 0 0 1 2.7 2.7v4.6a2.7 2.7 0 0 1-5.4 0V5.7A2.7 2.7 0 0 1 11 3zM5.5 10.5a5.5 5.5 0 0 0 11 0M11 16v3' },
  navigate: { d: 'M18.3 3.7L3.9 9.7l6 2.4 2.4 6z' },
  'pin-2': { d: 'M11 11a3.7 3.7 0 1 0 0-7.4 3.7 3.7 0 0 0 0 7.4zM4.5 18.5c.6-3 3.1-5 6.5-5M14.5 14.5l4.5 4.5M19 14.5L14.5 19' },
  pin: { d: 'M11 19s6-5.2 6-10.2a6 6 0 1 0-12 0C5 13.8 11 19 11 19zM11 6.8a2.1 2.1 0 1 0 0 4.2 2.1 2.1 0 0 0 0-4.2z' },
  save: { d: 'M6 3.5h10v15l-5-3.8-5 3.8z' },
  scan: { d: 'M3.5 7.5v-2a2 2 0 0 1 2-2h2M14.5 3.5h2a2 2 0 0 1 2 2v2M18.5 14.5v2a2 2 0 0 1-2 2h-2M7.5 18.5h-2a2 2 0 0 1-2-2v-2M3 11h16' },
  share: { d: 'M11 13.5v-10M7.5 6.6L11 3.2l3.5 3.4M6.5 10h-1v8.5h11V10h-1' },
  shop: { d: 'M11 8.3V7a2.1 2.1 0 1 0-2.1-2.1M11 8.3L2.9 14.8c-.9.8-.4 2.2.8 2.2h14.6c1.2 0 1.7-1.4.8-2.2z' },
  sound: { d: 'M3.5 8.5h3L11 4.5v13l-4.5-4h-3zM14.5 8.2a4 4 0 0 1 0 5.6M17 5.5a7.8 7.8 0 0 1 0 11' },
  touch: { d: 'M9 3.5h4a1.7 1.7 0 0 1 1.7 1.7v11.6a1.7 1.7 0 0 1-1.7 1.7H9a1.7 1.7 0 0 1-1.7-1.7V5.2A1.7 1.7 0 0 1 9 3.5zM4 8v6M18 8v6' },
  trash: { d: 'M4 6h14M8.5 6V4h5v2M5.8 6l.8 12.5h8.8L16.2 6M9.3 9.5V15M12.7 9.5V15' },
  voice: { d: 'M4 9v4M7.8 6v10M11.6 3.5v15M15.4 7v8M19 9.5v3' },
  wifi: { d: 'M2.5 8.5a12.5 12.5 0 0 1 17 0M5.5 11.8a8.2 8.2 0 0 1 11 0M8.5 15a3.8 3.8 0 0 1 5 0M11 18v.01' },

  // Drawn inside the design's screens
  photos: { d: 'M6 4h10a2.5 2.5 0 0 1 2.5 2.5v9A2.5 2.5 0 0 1 16 18H6a2.5 2.5 0 0 1-2.5-2.5v-9A2.5 2.5 0 0 1 6 4zM4 15.2l4-4.2 3.5 3.5 2.3-2.3 4.2 3.8' },
  options: { d: 'M3 6.5h8.5M16.5 6.5H19M3 15.5h2.5M10.5 15.5H19M14 4.2a2.3 2.3 0 1 0 0 4.6 2.3 2.3 0 0 0 0-4.6zM8 13.2a2.3 2.3 0 1 0 0 4.6 2.3 2.3 0 0 0 0-4.6z' },
  search: { d: 'M9.5 4a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11zM13.7 13.7L18 18' },
  plus: { d: 'M11 5v12M5 11h12' },
  play: { d: 'M7 4.5l10.5 6.5L7 17.5z', fill: true },
  pause: { d: 'M7 5v12M15 5v12' },
  'chevron-down': { d: 'M6 8.5l5 5 5-5' },
  'up-down': { d: 'M2 6l3.5-3.5L9 6M2 10l3.5 3.5L9 10', box: '0 0 11 16' },
  compare: { d: 'M5.5 2L1.5 6l4 4M12.5 2l4 4-4 4', box: '0 0 18 12' },
  heading: { d: 'M17 5l10.5 23L17 23.5 6.5 28z', box: '0 0 34 34', fill: true, stroke: 3 },
  torch: {
    d: 'M7 3h10a1 1 0 0 1 1 1v1.8H6V4a1 1 0 0 1 1-1zM6 7.3h12c0 2.2-.9 3.4-1.9 4.6-.7.9-1.1 1.6-1.1 2.7v4.7a1.7 1.7 0 0 1-1.7 1.7h-2.6A1.7 1.7 0 0 1 9 19.3v-4.7c0-1.1-.4-1.8-1.1-2.7C6.9 10.7 6 9.5 6 7.3zm6 5.1a1.2 1.2 0 0 0-1.2 1.2v1.6a1.2 1.2 0 0 0 2.4 0v-1.6a1.2 1.2 0 0 0-1.2-1.2z',
    box: '0 0 24 24', fill: true, stroke: 0,
  },

  // The signs inside markers, 18 grid
  'sign-likely': { d: 'M9 4.4v5.4M9 13.2v.01', box: '0 0 18 18', stroke: 2.4 },
  'sign-unsure': { d: 'M6.7 7.2a2.3 2.3 0 1 1 3.4 2c-.7.4-1.1.8-1.1 1.6M9 13.4v.01', box: '0 0 18 18', stroke: 2.4 },
  'sign-fine': { d: 'M5 9.4l2.8 2.8 5.4-6', box: '0 0 18 18', stroke: 2.4 },
  'sign-unseen': { d: 'M9 4.5v9M4.5 9h9', box: '0 0 18 18', stroke: 2.4 },
  'sign-nothing': { d: 'M9 5.2a3.8 3.8 0 1 0 0 7.6 3.8 3.8 0 0 0 0-7.6z', box: '0 0 18 18', stroke: 2.4 },
  'sign-unfinished': { d: 'M5.5 9h7', box: '0 0 18 18', stroke: 2.4 },

  // Drawn here
  battery: { d: 'M5 6.5h10.5a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2zM19.7 9.7v2.6M6.3 9.7v2.6' },
  storage: { d: 'M5.5 3.5h11a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2h-11a2 2 0 0 1-2-2v-11a2 2 0 0 1 2-2zM3.5 12.5h15M14.7 15.5h.01' },
  heat: { d: 'M11 3a2.2 2.2 0 0 1 2.2 2.2v6.3a4 4 0 1 1-4.4 0V5.2A2.2 2.2 0 0 1 11 3zM11 9v5.8' },
  bright: { d: 'M11 7.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7zM11 2.5v1.7M11 17.8v1.7M2.5 11h1.7M17.8 11h1.7M5 5l1.2 1.2M15.8 15.8l1.2 1.2M17 5l-1.2 1.2M6.2 15.8L5 17' },
  // An infrared light (an LED on its two legs) and its waves
  infrared: { d: 'M7.3 14.6v-2.4a3.7 3.7 0 0 1 7.4 0v2.4zM9.2 14.6v4.6M12.8 14.6v4.6M7.7 6.3a5.6 5.6 0 0 1 6.6 0M5 3.5a9.8 9.8 0 0 1 12 0' },
  // The walls of a room round the one who stands in it, and a floor with an arrow coming down on it
  'view-inside': { d: 'M7.8 7.8h6.4v6.4H7.8zM3.3 3.3l4.5 4.5M18.7 3.3l-4.5 4.5M3.3 18.7l4.5-4.5M18.7 18.7l-4.5-4.5' },
  'view-above': { d: 'M11 2.5v6.3M8.3 6.3L11 9l2.7-2.7M7.2 11.6L2.8 14.3 11 19l8.2-4.7-4.4-2.7' },
  // A phone that is turned to both sides
  'look-around': { d: 'M9.3 5.5h3.4a1.3 1.3 0 0 1 1.3 1.3v8.4a1.3 1.3 0 0 1-1.3 1.3H9.3A1.3 1.3 0 0 1 8 15.2V6.8a1.3 1.3 0 0 1 1.3-1.3zM5.2 7.8L2 11l3.2 3.2M16.8 7.8L20 11l-3.2 3.2' },
  dark: { d: 'M18.2 12.9A7.7 7.7 0 1 1 9.1 3.8a6 6 0 0 0 9.1 9.1z' },
} satisfies Record<string, IconShape>;

export type IconName = keyof typeof P | 'touch-id';

// The design's "lock" file is the fingerprint it uses for App lock, so Touch ID is the same drawing.
export const ICONS: Record<IconName, IconShape> = { ...P, 'touch-id': P.lock };
export const ICON_NAMES = Object.keys(ICONS) as IconName[];

/**
 * One circle, one slit, one opening: the same shape as assets/r3/icons/glintguard-*.svg, which cuts it out with a clip
 * path. Here each half is one closed line, so it can move. Checked against the file in tools/r3-parts.test.mjs.
 */
export const LOGO_HALVES = {
  left: 'M68.874 3.699A50 50 0 0 0 26.508 94.138L43.101 58.718A10 10 0 0 1 51.562 40.656Z',
  right: 'M73.492 5.862A50 50 0 0 1 31.126 96.301L48.131 59.999A10 10 0 0 0 55.766 43.7Z',
} as const;
