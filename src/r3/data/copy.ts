// Every sentence of the main path: first run, scan, result, a find, "it is a camera", report, places.
// Taken from the handoff (docs/14-wording.md, reference/wording.json). Names, counts and times are parameters. Sentences
// that had to differ, or that the design did not have, are listed with the reason in REWORDED at the end; a test checks
// that everything else is in the handoff word for word, and that no banned word or sample name is in here.
// Pure: no React Native, so Node runs it directly.
import type { CloseWhy, PhotoKind, PlaceType, RoomKind, SpotKey, UserVerdict, Verdict } from './types';

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export const COMMON = {
  back: 'Back',
  close: 'Close',
  cont: 'Continue',
  skip: 'Skip',
  done: 'Done',
  save: 'Save',
  undo: 'Undo',
  putBack: 'Put back',
  tryAgain: 'Try again',
  settings: 'Settings',
  photos: 'Your photos',
  scan: 'Scan',
  openSettings: 'Open Settings',
  noSpace: 'Not enough space',
  notSaved: 'That wasn’t saved',
  photoLost: 'A photo couldn’t be kept',
};

export const ONBOARDING = {
  label: 'Setup',
  find: { title: 'There’s a camera in this practice room', text: 'Move the light to find it.', show: 'Show me' },
  found: { title: 'There it is', text: 'In the alarm clock.' },
  lens: { title: 'Every lens shines back', text: 'Even one this small. GlintGuard looks for that shine.' },
  spots: { title: 'Stand in three spots', text: 'It checks the room from each one, and tells you where to go.' },
  phone: { title: 'It stays on this phone', text: 'No account. No uploads. Delete it any time.' },
  tell: {
    title: 'How should it tell you?', text: 'A hidden camera may be able to hear too.',
    /** "Show me around again" */
    again: 'Tap one to try it. Your own choice stays as it is.',
    quiet: 'Quietly', quietSub: 'It buzzes and shows you', loud: 'Out loud', loudSub: 'It says what it finds',
  },
  where: {
    title: 'Where are you now?', text: 'No scan finds every camera, so take a look around too.',
    hotel: 'Hotel room', hotelSub: 'Bedroom, then bathroom',
    house: 'Rental or house', houseSub: 'Every room, one by one',
    changing: 'Changing room', changingSub: 'Shop, gym or pool',
    scan: 'Scan this room', practice: 'Try a practice room first',
  },
  practiceDone: 'Practice done. Nothing was saved',
};

/** The sample room, scanned like a real one (src/r3/screens/practice). */
export const PRACTICE = {
  /** before the hint, all through the run: the words over it change */
  label: (hint: string) => `Practice room. ${hint}`,
  ready: 'Practice room. Press to start',
  spot: (n: number, total: number) => `Practice, spot ${n} of ${total}`,
  how: 'Turn with your phone, or drag',
  drag: 'Drag to turn',
  view: 'The practice room. Swipe up or down to turn',
  goBack: 'Something shone back. Turn to it again',
  saved: 'Practice room. Nothing was saved',
  /** a room scan can't name things, so the practice room must not pretend it can */
  result: 'It was in the alarm clock. In your own room I can’t tell what it is, only where it shone.',
};

export const PLACES = {
  title: 'Places',
  backTo: 'Back to Places',
  none: 'None yet',
  count: (n: number) => count(n, 'place', 'places'),
  emptyTitle: 'No places yet',
  emptyText: 'Scan a room and it’s kept here, on this phone.',
  newScan: 'New scan',
  newScanSub: 'Three spots, one at a time',
  search: 'Search places and rooms',
  noMatch: 'Nothing called that',
  noMatchText: 'Try a room or the name of a place.',
  add: 'New place',
  rooms: (n: number) => count(n, 'room', 'rooms'),
  /** a place whose data can't be opened: it is kept, and the others are not affected */
  damaged: 'I can’t open this one. It’s still on this phone.',
  newer: 'Saved by a newer version of GlintGuard. Update the app to open it.',
  /** the storage can't be opened now: never call that empty */
  failed: 'I can’t open your places right now. Nothing was deleted.',
  /** a place whose name can't be read */
  unnamed: 'A place',
  gone: 'This place isn’t here any more.',
  roomGone: 'This room isn’t here any more.',
};

export const NEW_PLACE = {
  title: 'What are you checking?',
  kind: 'Kind of place',
  kinds: { hotel: 'Hotel', house: 'House', shop: 'Shop or gym', other: 'Other' } satisfies Record<PlaceType, string>,
  name: 'Name',
  /** in the empty field */
  nameHint: { hotel: 'Hotel name', house: 'House or villa', shop: 'Shop or gym', other: 'Name it' } satisfies Record<PlaceType, string>,
  unit: 'Room number',
  /** a number typed alone: "12" */
  unitName: (n: string) => `Room ${n}`,
  rooms: 'Rooms to scan',
  /** what can be ticked, and how many of them are ticked at first */
  choices: {
    hotel: [{ name: 'Bedroom', kind: 'bedroom' }, { name: 'Bathroom', kind: 'bathroom' }, { name: 'Living area', kind: 'living' }],
    house: [
      { name: 'Bedroom 1', kind: 'bedroom' }, { name: 'Bedroom 2', kind: 'bedroom' }, { name: 'Bathroom', kind: 'bathroom' },
      { name: 'Living room', kind: 'living' }, { name: 'Kitchen', kind: 'kitchen' },
    ],
    shop: [{ name: 'Changing room', kind: 'changing' }],
    other: [{ name: 'Room', kind: 'other' }],
  } satisfies Record<PlaceType, { name: string; kind: RoomKind }[]>,
  start: 'Start',
};

export const ROOM_NAMES: Record<RoomKind, string> = {
  bedroom: 'Bedroom', bathroom: 'Bathroom', changing: 'Changing room', living: 'Living room', kitchen: 'Kitchen', other: 'Room',
};

export const PLACE = {
  more: (name: string) => `${name}, more`,
  addRoom: 'Add room',
  addRoomRow: 'Add a room',
  addRoomSub: 'For somewhere you haven’t scanned',
  scanNext: 'Scan next',
  earlier: 'Earlier stay',
  report: 'Open the report',
  checked: 'What was checked',
  changed: 'I’ve changed rooms',
  changedSub: 'Same stay, new room number',
  rename: 'Rename',
  remove: 'Delete this place',
  renameRoom: 'Rename the room',
  renameField: 'Name',
  removeRoom: 'Delete this room',
  move: 'Move to another place',
  allRooms: 'All rooms',
  movedTo: (place: string) => `Moved to ${place}`,
  deleted: (name: string) => `${name} deleted`,
  photoDeleted: 'Photo deleted',
  renamePlace: 'Rename the place',
  newUnit: 'New room number',
  newUnitHint: 'Room number',
  ideas: ['Summer trip', 'Work trip', 'Home'],
  typeName: 'Type a name',
  nameLater: 'Name it later',
  kindOfRoom: 'Kind of room',
  floor: 'Floor',
  floors: ['Upstairs', 'Downstairs'],
};

/** Words of the frame round every screen (src/r3/shell). */
export const SHELL = {
  backTo: (name: string) => `Back to ${name}`,
  showRoomIn: 'Show the room in',
  theRoom: 'The room',
  checked: 'What was checked',
  /** second line of the top bar while `checked` is on */
  checkedNote: 'Green is where you turned past',
  picture: 'Picture of the room',
  opening: 'Opening the room',
  notOpened: 'I can’t open the picture of this room.',
  directionsOnly: 'Directions only. It doesn’t show how far.',
  started: 'Where you started',
  startedMark: 'The mark at the top is where you started.',
  noDirections: 'No directions to show for this room.',
  /** finds that were not seen from where the picture was made */
  notMarked: (n: number) => `${n} more in the list`,
};

/** Words for a room, a place or a find in lists. verdict.ts decides which one. */
export const STATUS = {
  notScanned: 'Not scanned yet',
  nothing: 'Nothing found',
  nothingLeft: 'Nothing to look at',
  confirmed: 'Camera confirmed',
  toLookAt: (n: number) => `${n} to look at`,
  notSure: (n: number) => `${n} not sure`,
  started: 'Only just started',
  spots: (done: number, total: number) => `${done} of ${total} spots`,
  pausedByCall: 'Paused by a call',
  paused: 'Paused',
  roomsLeft: (n: number) => count(n, 'room left', 'rooms left'),
  /** instead of "Nothing found": without a torch that shows, nothing was really looked for */
  torchWeak: 'The torch barely showed',
};

export const FIND_WORDS: Record<Verdict, string> = { likely: 'Likely a camera', unsure: 'Not sure', fine: 'Looks fine' };
export const DECIDED_WORDS: Record<Exclude<UserVerdict, 'none'>, string> = {
  confirmed: 'Confirmed camera', notCamera: 'Not a camera', mine: 'Yours', declared: 'Declared camera',
};
/** Until the user gives it a name. We don't recognise objects, so the app must not guess one. */
export const defaultFindName = (n: number) => `Glint ${n}`;

export type SpotCopy = {
  key: SpotKey;
  /** the card: where to stand */
  name: string;
  why: string;
  /** said when the spot before is done */
  go: string;
  /** said when they are there */
  at: string;
  /** in "Checked from" */
  short: string;
};

const TURN = 'Turn slowly, all the way round.';
const MIDDLE: SpotCopy = { key: 'middle', name: 'Middle of the room', why: '', go: '', at: TURN, short: 'middle' };
const PEOPLE: SpotCopy = {
  key: 'people', name: 'Where people sit or stand most', why: 'A camera would be pointed here',
  go: 'Last one. Stand where people sit or stand most.', at: 'Look back at the room from here.', short: 'where people sit or stand most',
};
export const SPOTS: Record<RoomKind, SpotCopy[]> = {
  bedroom: [
    MIDDLE,
    { key: 'bed', name: 'Beside the bed', why: 'Most cameras are pointed at the bed', go: 'Now stand beside the bed.', at: 'Good. Look back at the room from here.', short: 'beside the bed' },
    { key: 'desk', name: 'At the desk', why: 'Next most likely, a view of your screen', go: 'Last one. Go to the desk.', at: 'Look back from where you’d sit.', short: 'at the desk' },
  ],
  bathroom: [
    MIDDLE,
    { key: 'shower', name: 'In the shower', why: 'Cameras in here are pointed at you', go: 'Now stand in the shower.', at: 'Look back at the room from here.', short: 'in the shower' },
    { key: 'toilet', name: 'By the toilet', why: 'The other place to check', go: 'Last one. Go to the toilet.', at: 'Look back from here.', short: 'by the toilet' },
  ],
  changing: [
    MIDDLE,
    { key: 'bench', name: 'On the bench', why: 'Cameras are often set low', go: 'Now sit on the bench.', at: 'Look back from down here.', short: 'on the bench' },
  ],
  living: [MIDDLE, PEOPLE],
  kitchen: [MIDDLE, PEOPLE],
  other: [MIDDLE, PEOPLE],
};
export const EXTRA_SPOT: SpotCopy = {
  key: 'corner', name: 'Round the corner', why: 'The spot you added', go: 'One more. Go round the corner.', at: 'Look round from here.', short: 'round the corner',
};
export const SPOT_BY_KEY = Object.fromEntries(
  [...Object.values(SPOTS).flat(), EXTRA_SPOT].map((s) => [s.key, s]),
) as Record<SpotKey, SpotCopy>;

export const CAMERA = {
  ready: 'Press to scan the room',
  modes: { label: 'What to look for', room: 'Room', object: 'Object', dark: 'Dark', wifi: 'Wi-Fi' },
  zoom: (n: number) => `Zoom ${n} times`,
  seePhotos: 'See your photos',
  torchOff: 'Turn torch off',
  torchOn: 'Turn torch on',
  options: 'Camera options',
  scanRoom: 'Scan the room',
  talk: 'Talk to GlintGuard',
  objectReady: 'Fill the frame',
  check: 'Check',
  offPill: 'Camera off',
  offTitle: 'The camera is off',
  offText: 'GlintGuard needs it to look for lenses. Nothing is sent anywhere.',
  addSpot: 'Add another spot',
  addSpotSub: 'For a big or L-shaped room',
  starting: 'Starting the camera',
  retrying: 'The camera stopped. Starting it again',
  lostTitle: 'The camera stopped',
  lostText: 'Another app may be using it.',
  restart: 'Restart camera',
  /** once each time the camera is opened */
  lightsOn: 'It’s bright in here. Darker is better.',
};

/** Inside the pill at the top of the camera (26). */
export const OPTIONS = {
  close: 'Close options',
  voice: 'Voice',
  sounds: 'Sounds',
  grid: 'Grid',
  noGrid: 'No grid',
  closely: (level: string) => `How closely to look, ${level}`,
  levels: { low: 'Low', standard: 'Auto', high: 'High' },
  finds: 'Say finds out loud',
  /** under the button, and what TalkBack adds to its name */
  sayFinds: { never: 'Finds quiet', headphones: 'Finds in headphones', always: 'Finds out loud' },
};

/** Object mode: a few small steps to the side round one thing. */
export const CLOSE_UP = {
  go: 'Now move slowly to the right. Pause at each buzz.',
  step: (n: number, total: number) => `Move a little to the right, ${n} of ${total}`,
  checking: 'Checking what shone back',
  few: 'I need a steadier look. Try again, and move slowly',
  stopped: 'Stopped before the end, so nothing was checked',
  failed: 'That check didn’t work. Try it again',
  torchWeak: 'The torch barely shows. Move a little closer',
  photo: 'What the camera saw',
};

/** "Take me there" (61 to 63). There is no distance: we can't measure one. */
export const GUIDE = {
  start: (spot: string) => `Start from: ${spot}`,
  tapThere: 'Tap when you’re there',
  higher: 'A little higher',
  lower: 'A little lower',
  sayHigher: 'It’s a little higher.',
  sayLower: 'It’s a little lower.',
  finding: 'Finding which way it is',
  noGyro: 'This phone can’t tell which way it is turning, so it can’t lead you there.',
};

export const BEFORE = {
  title: 'Before you scan',
  sub: (n: number) => (n === 1 ? 'One thing could stop it halfway.' : 'Two things could stop it halfway.'),
  battery: (percent: number) => `Battery, ${percent}%`,
  batteryText: 'Plug in, or scan just one spot.',
  space: (free: string) => `Space, ${free} left`,
  spaceText: 'Your photos may not be saved.',
  torch: 'Torch',
  torchReady: 'Ready.',
  torchNone: 'This phone has no torch, so it can’t look for lenses.',
  gyroNone: 'This phone can’t tell which way it is turning, so it can’t scan a whole room.',
  one: 'Scan one spot',
  all: 'Scan it all',
};

export const SCAN = {
  spot: (n: number, total: number) => `Spot ${n} of ${total}`,
  tapPause: 'Tap to pause',
  tapCarryOn: 'Tap to carry on',
  tapThere: 'Face the room, then tap',
  tapStop: 'Tap to stop',
  pause: 'Pause',
  carryOn: 'Carry on',
  there: 'I’m there',
  stop: 'Stop',
  turn: TURN,
  nearly: 'Nearly there. Follow the green arrow.',
  spotDone: 'That’s every spot. Well done.',
  hold: 'Hold still',
  /** shown when it stays quiet about a find */
  foundQuiet: 'Something shines back. I’m staying quiet, in case it can hear.',
  /** said when finds may be heard */
  foundAloud: 'Something shines back.',
  wayBack: 'The orange arrow points back to what shone',
  slow: 'Slow down a little',
  lost: 'Lost my place. Point back at where you started',
  foundAgain: 'Got it. Carry on from there.',
  dark: 'Too dark to read. Turn the torch up',
  bright: 'Very bright. Close the curtains if you can',
  hot: 'Phone is warm',
  paused: 'Paused',
  pausedCall: 'Paused by a call',
  pausedFailed: 'That part didn’t work. Tap to try it again',
  pausedCamera: 'The camera stopped. Tap to carry on',
  pausedHot: 'Paused. The phone is too warm',
  again: 'Carrying on. Turn slowly from here.',
  reading: 'One moment. Checking what you turned past',
  saving: 'Saving this scan',
  leaving: 'One moment',
  torchWeak: 'The torch barely shows here. Darker is better.',
};

export const LEAVE = {
  title: 'Leave this scan?',
  label: 'Leave this scan',
  text: (done: number, total: number) =>
    done > 0 ? `You’ve done ${done} of ${total} spots.` : `You’re still on the first of ${total} spots.`,
  keep: 'Keep going',
  later: 'Save for later',
  discard: 'Discard',
};

export const BUILDING = {
  title: 'Building your room',
  skip: 'Skip the picture',
  without: 'Result saved without the picture',
  approximate: 'Shape is approximate',
};

export const RESULT = {
  title: (look: number, unsure: number) =>
    look > 0 ? `${count(look, 'thing', 'things')} to look at` : unsure > 0 ? `${count(unsure, 'thing', 'things')} I’m not sure about` : 'Nothing found',
  first: (label: string) => `${label}. I’d check that first.`,
  unsureText: 'Look closer, and I can tell you more.',
  goodSign: 'A good sign, though no scan is a promise.',
  torchWeak: 'A lens is easy to miss like that. Scan again when it’s darker.',
  stoodAt: 'Stood at',
  notStoodAt: 'Not stood at',
  notSure: 'Not sure',
  turnedPast: 'Turned past',
  allRound: 'All the way round',
  degrees: (n: number) => `${n}°`,
  nSpots: (n: number) => count(n, 'spot', 'spots'),
  nThings: (n: number) => count(n, 'thing', 'things'),
  none: 'None',
  room: 'Room',
  savedIn: 'Saved in',
  spots: STATUS.spots,
  checkedFrom: 'Checked from here',
  skipped: 'Skipped',
  see: 'See it',
  next: 'Next room',
  scanNext: 'Scan next room',
  done: 'Done',
};

export const ROOM = {
  options: (name: string) => `${name}, room options`,
  earlier: 'Earlier scans',
  overTime: (name: string) => `${name} over time`,
  scanAgain: 'Scan again',
  faint: (n: number) => count(n, 'fainter glint', 'fainter glints'),
  faintWhy: 'Shone back less, or not every time',
  faintLess: 'Show fewer',
};

export const FIND = {
  takeMe: 'Take me there',
  itsACamera: 'It’s a camera',
  whatToDo: 'What to do',
  itsFine: 'It’s fine',
  notACamera: 'Not a camera',
  lookCloser: 'Look closer',
  side: 'Look closer',
  sideHow: 'Close-up scan',
  /** found in a close-up only: there never was a direction */
  neverHad: 'I can lead you only to things from a room scan.',
  again: 'Check again',
  share: 'Share',
  wrong: 'Looks wrong',
  torchOn: 'Torch on',
  torchOff: 'Torch off',
  shines: 'Shines back',
  yes: 'Yes',
  faintly: 'Faintly',
  no: 'No',
  seenFrom: 'Seen from',
  sides: (n: number) => count(n, 'side', 'sides'),
  because: 'Marked because a point this small and bright, seen only with the torch, can be a lens. Glass and metal can do it too.',
  unsureText: 'It could be a screw or a bit of glass. A closer look usually settles it.',
  fineText: 'Nothing in it caught the light. Covering it is still fine if it bothers you.',
  /** something did shine back */
  otherShine: 'What shone back didn’t look like a lens. Covering it is still fine if it bothers you.',
  fineWhy: {
    notCamera: { title: 'Not a camera', sub: 'It’s just the object', toast: 'Marked as fine' },
    mine: { title: 'It’s mine', sub: 'I’ll skip it for this stay', toast: 'Yours' },
    declared: { title: 'A camera I was told about', sub: 'It isn’t hidden', toast: 'Declared camera' },
  },
  flagged: 'Flagged for another look',
  nextFind: (label: string) => `Next: ${label}`,
  noPhoto: 'There’s no photo of this one.',
  photoFailed: 'I can’t open this photo.',
  gone: 'This one isn’t here any more.',
  /** a close-up that could not be judged (too few views) */
  couldNotTell: 'I couldn’t check that properly. Try again, a little closer.',
  /** it shone back in one look and not in another */
  sometimes: 'Sometimes',
  looked: 'Looked at',
  times: (n: number) => count(n, 'time', 'times'),
  /** the way it was facing is no longer known (the app was restarted) */
  noDirection: 'I’ve lost which way it was. Scan the room again to be led to it.',
};

/** The AI on the phone only rewrites the standard text. Nothing is said when there is none, or when it is off. */
export const AI = {
  wrote: 'Written by the AI on this phone',
  writing: 'The AI on this phone is putting this into plain words',
  /** `why`: "Phone is warm" and the rest of BUDGET_TEXT in lib/explain/engine.ts */
  resting: (why: string) => `${why}, so the AI is resting`,
  stopped: 'The AI was stopped before it was done',
  failed: 'The AI couldn’t write this one',
};

export const WAY = {
  left: 'On your left',
  right: 'On your right',
  ahead: 'Straight ahead',
  behind: 'Behind you',
  here: 'Right here',
  sayLeft: 'It’s on your left.',
  sayRight: 'It’s on your right.',
  sayBehind: 'It’s behind you.',
  walk: 'There. Walk towards it.',
  sayHere: 'Right here.',
};

export const SAFE = {
  title: 'Are you safe right now?',
  text: 'If not, go first. Everything is saved.',
  /** when it could not be saved */
  textOnly: 'If not, go first.',
  yes: 'I’m safe',
  leaving: 'I’m leaving',
  go: {
    title: 'Go where there are people', text: 'Leave your things if you need to.',
    waits: 'The steps, photos and report wait for you here.', out: 'I’m out',
  },
};

export const STEPS = {
  title: 'What to do now',
  sub: (n: number) => `Step ${n} of 5`,
  list: [
    { title: 'Photograph it', text: 'Up close, then with the whole room behind it.' },
    { title: 'Don’t touch or unplug it', text: 'It’s evidence, just as it is.' },
    { title: 'Call the police', text: 'Ask them for a report number.' },
    { title: 'Tell who you booked with', text: 'After the police. Send them the report.' },
    { title: 'Sleep somewhere else', text: 'Pick another place, not another room here.' },
  ],
  allDone: 'All five are done',
  openReport: 'Open report',
  finish: 'Finish',
};

export const CALL = {
  button: (number: string) => `Call ${number}`,
  title: (number: string) => `Call ${number}?`,
  sub: (country: string) => `Emergency number in ${country}`,
  /** the country isn't in our list */
  subUnknown: 'Most mobile phones connect this number to local emergency services',
  country: 'Country',
  otherCountry: 'Another country',
  helpline: 'Women’s helpline',
  notNow: 'Not now',
  noDialler: 'This phone can’t open a dialler. The number is above.',
};

export type Country = { code: string; name: string; number: string; helpline?: string };
/**
 * India first (docs/ROUND3.md, decision 10), then the design's sample countries. Before a release each needs a source and
 * a date (handoff docs/13-release.md). `number` is the one for the police in an emergency.
 */
export const COUNTRIES: readonly Country[] = [
  { code: 'IN', name: 'India', number: '112', helpline: '1091' },
  { code: 'PT', name: 'Portugal', number: '112' },
  { code: 'GB', name: 'United Kingdom', number: '999' },
  { code: 'US', name: 'United States', number: '911' },
  { code: 'JP', name: 'Japan', number: '110' },
  { code: 'AU', name: 'Australia', number: '000' },
];
/** Mobile networks treat 112 as an emergency number everywhere (GSM standard). */
export const ANY_COUNTRY_NUMBER = '112';

/**
 * The country to show first, from the network the phone is on, then its SIM. Never from GPS. Null = a country that isn't in
 * the list: show ANY_COUNTRY_NUMBER with CALL.subUnknown, not another country's name.
 */
export function guessCountry(network: string, sim: string): Country | null {
  const code = (network || sim).trim().toUpperCase();
  if (!code) return COUNTRIES[0];
  return COUNTRIES.find((c) => c.code === code) ?? null;
}

export const SHOW = {
  title: 'Message to show',
  open: 'Show message',
  hint: 'Hold it up to someone at reception, or to the police.',
  language: 'Language',
};
/** Reference wording. A native speaker must check each language before a release (handoff docs/03-screens.md, 68). */
export const MESSAGES: readonly { language: string; tag: string; text: string }[] = [
  { language: 'English', tag: 'en', text: 'I’ve found a hidden camera in my room. Please call the police.' },
  { language: 'Português', tag: 'pt', text: 'Encontrei uma câmara escondida no meu quarto. Por favor, chame a polícia.' },
  { language: 'हिन्दी', tag: 'hi', text: 'मुझे अपने कमरे में छिपा हुआ कैमरा मिला है। कृपया पुलिस को बुलाइए।' },
  { language: 'Español', tag: 'es', text: 'He encontrado una cámara oculta en mi habitación. Por favor, llame a la policía.' },
  { language: 'Français', tag: 'fr', text: 'J’ai trouvé une caméra cachée dans ma chambre. Appelez la police, s’il vous plaît.' },
];

export const TELL = {
  title: 'Who to tell',
  list: [
    { title: 'Airbnb', text: 'Its rules ban hidden cameras, and any camera indoors.' },
    { title: 'Another website or app', text: 'Send the report in your booking messages, so there’s a record.' },
    { title: 'The hotel itself', text: 'Ask for the manager, and put it in writing too.' },
  ],
};

export const CORRECT = {
  title: 'Not a camera after all?',
  text: 'The report will say so, and why.',
  close: 'Close it',
  keep: 'Keep it open',
};

export const REPORT = {
  title: 'Report',
  hideUnit: 'Hide my room number',
  send: 'Send or save',
  making: 'Making the PDF',
  ready: 'Report ready. Choose where to send it',
  failed: 'That didn’t work. Nothing was sent',
  gone: 'What this report is about isn’t here any more.',
  fingerprints: 'Fingerprints of the original photos (SHA-256)',
  possible: 'Possible hidden camera',
  unsure: 'Something that shone back',
  notACamera: 'Not a camera',
  notHidden: 'Not a hidden camera',
  checked: 'What was checked',
  found: 'Found',
  where: 'Where',
  why: 'Why',
  whyLikely: 'One small, bright point, only with the torch on',
  whyUnsure: 'It shone back in the torch light. That can also be glass or a screw.',
  whyFine: 'The guest marked it.',
  checkedFrom: 'Checked from',
  closeUpOnly: 'Close up only',
  sinceThen: 'Since then',
  confirmedBy: (when: string) => `Confirmed by the guest, ${when}.`,
  notConfirmed: 'Not confirmed by the guest',
  notTouched: 'The guest says it wasn’t touched.',
  policeRef: 'Police report number',
  summary: 'Summary',
  firstReport: 'First report',
  closed: 'Closed',
  byGuest: (when: string) => `${when}, by the guest`,
  reason: 'Reason',
  reasons: {
    notCamera: 'Looked again. It wasn’t a camera.',
    mine: 'It belongs to the guest.',
    declared: 'The guest had been told about it.',
  } satisfies Record<CloseWhy, string>,
  whatChanged: 'What changed',
  replaces: 'This page replaces the first report.',
  sendToo: 'If you sent the first report, send this one too.',
  from: (words: string, spots: number) => `${words}, from ${count(spots, 'spot', 'spots')}`,
  notScanned: 'Not scanned',
  timeZone: 'Time zone',
  photoKinds: { torchOn: 'Torch on', torchOff: 'Torch off', closeUp: 'Close up', wide: 'From further back' } satisfies Record<PhotoKind, string>,
  photosNote: 'The fingerprints are of the photos as the app saved them.',
  notProof: 'A mark is a reason to look, not proof.',
  notAPromise: 'Nothing found is a good sign, not a promise.',
};

/**
 * Strings that are not in the handoff word for word, and why. `new` = the design has no words for this situation: the
 * design's owner should read them.
 */
export const REWORDED: Record<string, string> = {
  'There’s a camera in this practice room': 'ROUND3 decision 9',
  'Tap one to try it. Your own choice stays as it is.': 'new: the tour changes no settings',
  'Turn with your phone, or drag': 'new: practice room',
  'Drag to turn': 'new: the same, on a phone without a gyroscope',
  'The practice room. Swipe up or down to turn': 'new: for TalkBack',
  'Something shone back. Turn to it again': 'new: practice room',
  'Practice room. Nothing was saved': 'new: the same, on its result',
  'It was in the alarm clock. In your own room I can’t tell what it is, only where it shone.': 'new: objects are not recognised',
  'In the alarm clock.': 'the distance is left out (ROUND3 decision 1)',
  'It checks the room from each one, and tells you where to go.': 'nothing shows the way to a spot (decision 3)',
  'Turn slowly, all the way round.': 'was "I’m reading every surface": coverage is of directions (decision 4)',
  'Three spots, one at a time': 'was "about a minute", which was never measured',
  'Try a room or the name of a place.': 'places have no city',
  'Face the room, then tap': 'the part to check is centred on where they face when they tap (decision 3)',
  'Something shines back. I’m staying quiet, in case it can hear.': 'objects are not recognised',
  'Something shines back.': 'objects are not recognised',
  'Lost my place. Point back at where you started': 'the general form given in docs/03-screens.md, 39',
  'Shone back less, or not every time': 'new: a real room gives more glints than anyone can look at',
  'Show fewer': 'new: folds them again',
  'I can lead you only to things from a room scan.': 'new: why "Take me there" is greyed out',
  'Close-up scan': 'new: says what "Look closer" does',
  'The orange arrow points back to what shone': 'new: nothing explained the arrow (asked on the first test, 2026-12-27)',
  'Marked because a point this small and bright, seen only with the torch, can be a lens. Glass and metal can do it too.': 'was "is usually a lens": our own scans do not show that',
  'It could be a screw or a bit of glass. A closer look usually settles it.': 'was "A second look from the side": the button is called Look closer now',
  'Nearly there. Follow the green arrow.': 'was "Keep turning": after a full circle that does not say where to',
  'Phone is warm': 'was "so I’ve slowed down", which the scan does not do',
  'Your photos may not be saved.': 'was "Enough for this room, not for the next", which can’t be known',
  'Most mobile phones connect this number to local emergency services': 'new: a country that is not in the list',
  'The fingerprints are of the photos as the app saved them.': 'was "Locked copy": the PDF is not locked',
  'The guest says it wasn’t touched.': 'was "Not touched": only known when the user ticked that step',
  'Sometimes': 'new: it shone back in one look and not in another',
  'Looked at': 'new: "Seen from" can’t count sides after a second look (decision 5)',
  'Written by the AI on this phone': 'new: decision 8',
  'The AI on this phone is putting this into plain words': 'new: the same',
  'The AI was stopped before it was done': 'new: the same',
  'The AI couldn’t write this one': 'new: the same',
  'If not, go first.': 'new: without "Everything is saved" when it could not be saved',
  'All five are done': 'new: "Step 5 of 5" would be wrong then',
  'That didn’t work. Nothing was sent': 'new',
  'What this report is about isn’t here any more.': 'new',
  'Fingerprints of the original photos (SHA-256)': 'new: the same words as in the PDF',
  'The guest marked it.': 'new',
  'It shone back in the torch light. That can also be glass or a screw.': 'new: report of a "Not sure"',
  'Something that shone back': 'docs/01-product.md, what a find is',
  'Not a hidden camera': 'new: closed as "It’s mine" or "A camera I was told about"',
  'It belongs to the guest.': 'new: the same',
  'The guest had been told about it.': 'new: the same',
  'Not confirmed by the guest': 'new',
  'Police report number': 'new',
  'Summary': 'new: the on-device AI text (decision 8)',
  'Time zone': 'docs/15-open-decisions.md asks for it',
  'Close up only': 'new',
  'Close up': 'new: under a photo in the report',
  'From further back': 'new: the same',
  'That wasn’t saved': 'new',
  'A photo couldn’t be kept': 'new: too many photos were waiting for space',
  'The torch barely showed': 'new: then "Nothing found" would be wrong',
  'A lens is easy to miss like that. Scan again when it’s darker.': 'new: the same',
  'It’s bright in here. Darker is better.': 'was "Very bright. Close the curtains if you can": a lamp is enough for it, also at night',
  'What shone back didn’t look like a lens. Covering it is still fine if it bothers you.': 'new: "Nothing in it caught the light" would be wrong',
  'Finds quiet': 'new: "Say finds out loud" in the camera options',
  'Finds in headphones': 'new: the same',
  'Finds out loud': 'new: the same',
  'I can’t open this one. It’s still on this phone.': 'new: a damaged record',
  'Saved by a newer version of GlintGuard. Update the app to open it.': 'new',
  'I can’t open your places right now. Nothing was deleted.': 'new',
  'This phone has no torch, so it can’t look for lenses.': 'new',
  'This phone can’t tell which way it is turning, so it can’t scan a whole room.': 'new',
  'That part didn’t work. Tap to try it again': 'new',
  'The camera stopped. Tap to carry on': 'new',
  'Paused. The phone is too warm': 'new',
  'Carrying on. Turn slowly from here.': 'new',
  'One moment. Checking what you turned past': 'new: a sweep is analysed after its last direction',
  'Saving this scan': 'new: leaving waits for that too',
  'One moment': 'new: the same, after Discard',
  'The torch barely shows here. Darker is better.': 'new: the torch makes too little difference to see a glint',
  'Starting the camera': 'new',
  'The camera stopped. Starting it again': 'new',
  'The camera stopped': 'new',
  'Another app may be using it.': 'new',
  'Restart camera': 'new',
  'Now move slowly to the right. Pause at each buzz.': 'new: a close-up needs small steps (decision 7)',
  'Checking what shone back': 'new',
  'I need a steadier look. Try again, and move slowly': 'new',
  'Stopped before the end, so nothing was checked': 'new',
  'That check didn’t work. Try it again': 'new',
  'The torch barely shows. Move a little closer': 'new',
  'What the camera saw': 'new: for TalkBack',
  'A little higher': 'new: left and right alone don’t lead to a smoke alarm',
  'A little lower': 'new: the same',
  'It’s a little higher.': 'new: the same',
  'It’s a little lower.': 'new: the same',
  'Finding which way it is': 'new',
  'This phone can’t tell which way it is turning, so it can’t lead you there.': 'new',
  'Look closer, and I can tell you more.': 'new: only "Not sure" finds, which is what a room scan gives (decision 2)',
  'Look closer': 'ROUND3 decision 2',
  'Not stood at': 'docs/08-behaviour.md; "Not seen: Nothing" can’t be known',
  'Turned past': 'ROUND3 decision 4',
  'All the way round': 'the same',
  'I couldn’t check that properly. Try again, a little closer.': 'new',
  'I’ve lost which way it was. Scan the room again to be led to it.': 'new',
  'It’s on your right.': 'the other side of "It’s on your left."',
  'It’s behind you.': 'the same',
  'Behind you': 'docs/08-behaviour.md, arrow',
  'Green is where you turned past': 'was "Green is well checked": coverage is of directions (decision 4)',
  'Picture of the room': 'new: for TalkBack',
  'Opening the room': 'new',
  'I can’t open the picture of this room.': 'new: the flat map is shown instead',
  'Directions only. It doesn’t show how far.': 'new: the flat map, which docs/07-rendering.md leaves undesigned',
  'Where you started': 'new: the same',
  'The mark at the top is where you started.': 'new: the same',
  'No directions to show for this room.': 'new: the same',
  'Another country': 'new',
  'A place': 'new: its name can’t be read',
  'This place isn’t here any more.': 'new: deleted or moved while it was open',
  'This room isn’t here any more.': 'new: the same',
  'This one isn’t here any more.': 'new: the same, for a find',
  'There’s no photo of this one.': 'new',
  'I can’t open this photo.': 'new',
  'Room number': 'new: the design has no field for it, only for the next one ("New room number")',
  'Kind of room': 'new: decides which spots to stand at',
  'Floor': 'new: rooms are grouped by floor (screen 15), but the design has nowhere to set it',
  'Women’s helpline': 'ROUND3 decision 10',
  'This phone can’t open a dialler. The number is above.': 'new',
  'Room': 'also a word of the design (screens 25 and 50)',
  'Where people sit or stand most': 'docs/08-behaviour.md, suggested spot',
  'A camera would be pointed here': 'new: the reason for that spot',
  'Last one. Stand where people sit or stand most.': 'new: the same',
};
