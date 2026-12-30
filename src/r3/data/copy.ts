// Every sentence of the main path: first run, scan, result, a find, "it is a camera", report, places.
// Taken from the handoff (docs/14-wording.md, reference/wording.json). Names, counts and times are parameters. Sentences
// that had to differ, or that the design did not have, are listed with the reason in REWORDED at the end; a test checks
// that everything else is in the handoff word for word, and that no banned word or sample name is in here.
// Pure: no React Native, so Node runs it directly.
import type { CloseWhy, HandThing, LaterKey, PhotoKind, PlaceType, RoomKind, SpotKey, UserVerdict, Verdict } from './types';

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
  lens: { title: 'A lens can shine back', text: 'If it points at you. GlintGuard looks for that shine.' },
  spots: { title: 'Turn once, all the way round', text: 'If something is in the way, it can ask you to look from one more place.' },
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
  turn: 'Practice. Turn all the way round',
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
  newScanSub: 'Turn once, all the way round',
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

/** Standing inside the room picture, and the way it is looked at (docs/ROOMVIEW.md, 3.6). */
export const INSIDE = {
  /** the switch and its button, for TalkBack: they are icons */
  view: 'How to see the room',
  fromInside: 'See the room from inside',
  fromAbove: 'See the room from above',
  lookAround: 'Look around by moving the phone',
  stop: 'Stop looking around',
  centre: 'Centre',
  move: 'Move the phone to look around.',
  holdUp: 'Hold the phone lower.',
  paused: 'Paused. Tap to go on.',
  swipe: 'Swipe to look, pinch to come closer.',
  limit: 'This is as close as the picture goes.',
  seePhoto: 'See the photo',
  /** a part that nobody turned past. Never that there is nothing in it */
  dark: 'I didn’t look here.',
  failed: 'This is the small picture. The sharp one didn’t open.',
  old: 'This picture is from before sharp pictures, or the sharp one didn’t work. Scan again for a sharper one.',
  // why there is no floor to look down on yet, after a turn with the phone tilted down (roomLook.ts, floorLine)
  floorComing: 'Adding the floor. A minute or two, keep GlintGuard open.',
  /** the same, once some of it is made */
  floorShare: (percent: number) => `Adding the floor, ${percent}% done. Keep GlintGuard open.`,
  floorWaits: 'The floor is added when the phone is free.',
  floorUnfit: 'The floor photos didn’t fit together. Scan again with the floor turn.',
  floorFailed: 'I couldn’t add the floor. Scan again with the floor turn.',
  // the strip of directions
  direction: 'Direction',
  next: 'Next mark',
  before: 'Mark before',
  // for TalkBack
  stood: 'from where you stood',
  facing: (mark: string) => `Facing ${mark}`,
  marks: (n: number) => count(n, 'mark', 'marks'),
  ahead: 'ahead',
  left: 'to the left',
  right: 'to the right',
  behind: 'behind you',
  zoomIn: 'Zoom in',
  zoomOut: 'Zoom out',
  turnLeft: 'Turn left',
  turnRight: 'Turn right',
  lookInside: 'Look from inside',
  lookAbove: 'Look from above',
  start: 'Start view',
};

/** Words for a room, a place or a find in lists. verdict.ts decides which one. */
export const STATUS = {
  notScanned: 'Not scanned yet',
  /** something was looked at another way (Dark, by hand), and there is no room scan */
  noRoomScan: 'No room scan yet',
  nothing: 'Nothing found',
  nothingLeft: 'Nothing to look at',
  /** the strongest are settled, and these were never looked at */
  fainterLeft: (n: number) => `${n} fainter left`,
  confirmed: 'Camera confirmed',
  toLookAt: (n: number) => `${n} to look at`,
  notSure: (n: number) => `${n} not sure`,
  started: 'Only just started',
  spots: (done: number, total: number) => (done === total ? count(done, 'spot', 'spots') : `${done} of ${total} spots`),
  /** a scan that waits to be carried on at another place */
  goOn: (done: number) => `${count(done, 'spot', 'spots')} done, not finished`,
  /** the first turn was left before it was all round */
  turned: (degrees: number) => `${degrees}° turned past`,
  pausedByCall: 'Paused by a call',
  paused: 'Paused',
  roomsLeft: (n: number) => count(n, 'room left', 'rooms left'),
  /** in lists, beside "Nothing found" and "Nothing to look at" */
  nothingNote: 'A scan that finds nothing doesn’t mean there is no camera. It can’t look behind or inside things.',
  /** instead of "Nothing found": without a torch that shows, nothing was really looked for */
  torchWeak: 'The torch barely showed',
};

export const FIND_WORDS: Record<Verdict, string> = { likely: 'Likely a camera', unsure: 'Not sure', fine: 'No lens seen' };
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
/** The fixed lists of scans from before 28 December 2026. They can still be opened and carried on; a new scan has no list. */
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
/** Another place to stand. It has a number and no name: we don't know what is there. */
export const ROUND = {
  /** the pill, on the way there */
  more: 'One more place',
  hidden: 'Behind something',
  far: 'Further away',
  own: 'Another place',
  /** the next place was shown before the result was in, and the result says something else */
  changed: 'I looked again.',
  /** the same, and there is no result at all: that turn has to be done over, where they stood */
  failed: 'That turn didn’t work. Go back to where you stood, then tap to try again.',
  /** what may be in the way, by the kind of room. Only "may": objects are not recognised */
  hides: {
    bedroom: 'The bed or a wardrobe may be in the way.', bathroom: 'The shower or a door may be in the way.',
    changing: 'A curtain or a door may be in the way.', living: 'A sofa or a shelf may be in the way.',
    kitchen: 'A worktop or a door may be in the way.', other: 'Something is in the way.',
  } satisfies Record<RoomKind, string>,
  tooFar: 'The torch is too weak for that part from here.',
  steps: (n: number) => (n === 1 ? 'Turn to the arrow and take about one step.' : `Turn to the arrow and take about ${n} steps.`),
  toArrow: 'Turn to the arrow and go that way.',
  /** the direction is from the first place, and they have left it */
  back: 'Go back to where you started.',
  /** the phone was put away for too long, so there is no arrow */
  noArrow: 'Go to a part you couldn’t see from where you started.',
  goOwn: 'Go to where you want to look from next.',
  /** said when they are there */
  sides: 'Good. Turn slowly to both sides.',
  /** a place that was added by hand: nobody knows which part of it matters */
  round: TURN,
  added: 'Added. That comes next.',
};
const LATER_KEYS: readonly LaterKey[] = ['place2', 'place3', 'place4', 'place5', 'place6', 'place7', 'place8', 'place9'];
export const LATER: readonly SpotCopy[] = LATER_KEYS.map((key, i) => (
  { key, name: `Place ${i + 2}`, why: '', go: '', at: ROUND.sides, short: `place ${i + 2}` }));
export const SPOT_BY_KEY = Object.fromEntries(
  [...Object.values(SPOTS).flat(), EXTRA_SPOT, ...LATER].map((s) => [s.key, s]),
) as Record<SpotKey, SpotCopy>;


export const CAMERA = {
  ready: 'Press to scan the room',
  modes: { label: 'What to look for', room: 'Room', object: 'Object', dark: 'Infrared', wifi: 'Wi-Fi' },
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
  addPlace: 'Another place',
  finishNow: 'Finish now',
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
  /** a known find, and something shone back that can't be said to be it */
  elsewhere: {
    beside: 'Something shone back, but not inside the corners. It may be another thing, so nothing has changed here. Hold this one in the middle and check again.',
    several: 'More than one thing shone back there, so I can’t tell which is this one. Go closer, until only this one is inside the corners.',
  },
  /** a find that glowed in the dark, and has no shine */
  glowStays: 'Nothing shone back from close up, but it did glow in the dark. A remote, a charger or a motion sensor does that too.',
};

/** 78 to 80, and the check with a remote, which the design has no screen for. */
export const DARK = {
  ready: 'Lights off, then press',
  hold: { title: 'Point it at the room', text: 'Lights off. Turn slowly and watch the screen: what gives off infrared gets a ring.' },
  /** the back camera didn't see the remote, the front one did */
  turn: { title: 'Turn the phone round', text: 'The back camera didn’t see the remote, the front one did. Lights off, screen facing the room.' },
  noTouch: 'Vibration is off in the settings, so it can’t buzz. You see what glowed when you stop.',
  sweeping: { title: 'Sweep slowly', text: 'What glows gets a ring, and it buzzes. Keep the camera uncovered.' },
  /** the pill during the sweep: something glows in the picture now; and later, how many were kept */
  glowsHere: 'Something glows here',
  kept: (n: number) => `${n} marked. Keep turning`,
  lightsOff: 'Too bright. Turn off lights and screens',
  tapStop: 'Tap anywhere to stop',
  saving: 'One moment',
  nothing: {
    title: 'Nothing glowed', sub: 'No glow in what the camera saw.',
    text: 'I can’t tell a covered camera from a dark room. Some night cameras use a light no phone can see, and many don’t use one at all. The torch scan looks for those.',
  },
  glowed: {
    title: 'Something glowed', sub: 'Not sure',
    text: 'A remote, a charger or a motion sensor glows too. Put the lights on and look at what it is.',
  },
  tooBright: { title: 'Too bright to tell', sub: 'Nothing was checked', text: 'A glow drowns in other light. Turn every light off, then sweep again.' },
  tooShort: { title: 'That was too short', sub: 'Nothing was checked', text: 'Sweep slowly for a few seconds, then stop.' },
  still: { title: 'Too little of the room', sub: 'Nothing was checked', text: 'Hold the phone upright and turn slowly from one side of the room to the other. Keep the camera uncovered.' },
  stopped: { title: 'Stopped before the end', sub: 'Nothing was checked', text: 'The camera has to stay on for this.' },
  scan: 'Scan the room',
  again: 'Sweep again',
  /** the remote check */
  tryPill: 'One quick test first',
  tryBack: { title: 'Point a remote at it', text: 'Some cameras can’t see infrared. Hold a TV remote in front of the camera on the back, then press.' },
  tryFront: { title: 'Now try the front camera', text: 'Hold the TV remote in front of the screen, near the top, then press.' },
  wait: 'Don’t press the remote yet',
  press: 'Now hold any button on the remote',
  ask: { title: 'Is that the remote?', sub: 'The ring is round what lit up', yes: 'Yes', no: 'No, something else' },
  unseen: { title: 'I didn’t see it light up', text: 'Some remotes don’t use infrared, or need a new battery. Try another one, or the other camera.' },
  useFront: 'Try the front camera',
  works: 'It works. This camera sees infrared',
  none: { title: 'It may not work here', text: 'Neither camera of this phone saw the remote. Scan the room with the torch instead, or try another remote.' },
  /** the tests that were never tried on a real camera */
  more: 'More infrared tests',
  moreSub: 'Not tried on a real camera yet',
  retest: 'Try the remote again',
};
export const defaultGlowName = (n: number) => (n === 1 ? 'Glow' : `Glow ${n}`);

/** 81 to 83. A name is a hint, never a find. */
export const WIFI = {
  ready: 'Press to check the Wi-Fi',
  asking: 'Asking devices to answer',
  sweeping: 'Trying every address here',
  reading: 'Reading what they say',
  answered: (n: number) => (n === 0 ? 'No device answered' : count(n, 'device answered', 'devices answered')),
  named: 'Named like a camera',
  /** it answered as cameras do, whatever it is called */
  acts: 'Answers like a camera',
  look: 'Look for it',
  spoken: (name: string, why: string) => `${name}. ${why}. A hint, not a find.`,
  many: 'Many cameras never show up here, so scan the room too.',
  hidden: 'Guest Wi-Fi often hides devices from each other, so this list says little.',
  off: 'Wi-Fi check is off',
  offText: 'Android hasn’t allowed it',
  turnOn: 'Turn on',
  without: 'You can still scan the room without it.',
  noNetwork: 'You’re not on Wi-Fi',
  noNetworkText: 'Join the Wi-Fi of the place first, if you’re allowed to use it',
  openWifi: 'Open Wi-Fi',
  failed: 'That check didn’t work. Try it again',
  stop: 'Stop',
};

/** 76 and 77. */
export const HAND = {
  title: 'Check by hand',
  done: (n: number) => `${n} of 6 done`,
  noGyro: 'No 3D scan on this phone, so one by one.',
  text: 'Tap one, point the phone at it, and I’ll check it for glass.',
  /** the camera is refused: look yourself */
  eyeSub: 'The camera is off, so use your eyes',
  /** chosen: no camera, so no blinking light */
  eyeChosen: 'With your eyes, without the light',
  useEyes: 'Look without the light',
  useLight: 'Check with the camera',
  eyeText: 'Tap one when you’ve looked at it. Don’t open or unplug anything.',
  tickDone: 'done',
  tickEye: 'looked at',
  useCamera: 'Turn the camera on',
  frame: (thing: string) => `${thing}. Fill the frame`,
  /** what is worth a second look. Not where to hide one: the look of a lens, and nothing more */
  things: {
    alarm: { name: 'Smoke alarm', look: 'A small dark dot that looks like glass.' },
    clock: { name: 'Clock', look: 'A round dot in the face that isn’t part of the time.' },
    plug: { name: 'Chargers', look: 'A dark dot on the front that isn’t a light.' },
    vent: { name: 'Air vent', look: 'Something between the slats that shines.' },
    picture: { name: 'Pictures', look: 'A dot in the frame or the picture that shines.' },
    shelf: { name: 'Shelf items', look: 'A thing that faces the bed for no reason.' },
  } satisfies Record<HandThing, { name: string; look: string }>,
};

/** The two tests that were never tried on a real camera. Their logic and results are those of lib/darkTrigger and lib/twolight. */
export const TESTS = {
  experimental: 'Experimental',
  warning: 'This test has never been tried on a real camera. Whatever it says, it can’t tell you that there is one, or that there is none.',
  start: 'Start',
  again: 'Run it again',
  notKept: 'No answer, so nothing was kept',
  /** said when it stays quiet about what came out */
  doneQuiet: 'Done. The result is on the screen.',
  lightsBack: 'You can turn the lights on.',
  lights: {
    title: 'Lights-off test',
    text: 'Many night cameras switch infrared on when a room goes dark, and off when light hits them. The phone puts its own light on and off, and watches for that.',
    steps: ['Lean the phone on something, pointing at the spot. Leave the room lights on.', 'Press Start, then turn the room lights off and stay clear of the phone.', 'Wait about a minute.'],
    aim: 'Point it at the spot',
    light: 'Its own light',
    torch: 'Torch, back camera',
    screen: 'White screen, front camera',
    torchHow: 'Put the phone about a metre from the spot.',
    screenHow: 'Put the screen 30 to 50 cm from the spot, facing it.',
    arming: 'Getting ready. Hold still',
    waitDark: 'Turn the room lights off now',
    darkNow: 'It’s dark. Stay clear of the phone',
    lit: 'The phone’s light is on',
    unlit: 'The phone’s light is off',
    already: 'The room is already dark. For the whole test, start with the lights on.',
    stopped: 'The test was stopped',
    ring: 'Where it glowed',
  },
  two: {
    title: 'Two-light test',
    text: 'The screen lights the thing twice, from the top and from the bottom. A lens shines back only to the light beside the camera. Glass and metal shine in both.',
    steps: ['Turn the room lights off. The screen is a weak light.', 'Hold the screen about 30 cm from the thing, facing it.', 'Hold still for about ten seconds, with your fingers off the screen.'],
    aim: 'Press Start, then turn the screen to it',
    working: 'Comparing the two lights',
    /** opened from a find: that was the other camera */
    otherCamera: 'This uses the front camera, so it can’t tell which shine was the one you marked.',
    top: 'Lit from the top',
    bottom: 'Lit from the bottom',
    dark: 'Screen dark',
    picture: 'What the front camera saw',
    glows: 'Something stayed bright with the screen dark: a small light, a screen, or a shine from somewhere else. The infrared check can look at it.',
    glowsLabel: 'Glows on its own',
    notReady: 'The camera is still starting. Try again',
    notStarted: 'The test couldn’t start. Try again',
  },
};

/** In "What was checked": the other checks, each with what it can't say. */
export const CHECKED = {
  names: { dark: 'Infrared', wifi: 'Wi-Fi', lightsOff: 'Lights-off test, experimental', twoLight: 'Two-light test, experimental' },
  noGlow: 'Nothing glowed. Many cameras have no light that a phone can see.',
  glowed: 'Something glowed. It isn’t known what.',
  wifi: (answered: number, hints: number) =>
    `${answered === 0 ? 'No device answered' : count(answered, 'device answered', 'devices answered')}${hints > 0 ? `, ${hints} named or answering like a camera` : ''}. Many cameras never show up there.`,
  closeUp: (things: string) => `Close up: ${things}.`,
  byEye: (things: string) => `Looked at by eye: ${things}.`,
  lightsOff: {
    reacted: 'Something seemed to react to the phone’s light. Never tried on a real camera.',
    possible: 'Something may have reacted to the phone’s light. Never tried on a real camera.',
    steady: 'Something kept glowing, whatever the light did.',
    none: 'No glow was seen. Many cameras have none.',
  },
  twoLight: {
    lens: 'Something shone like glass that faces the camera. Never tried on a real camera.',
    unclear: 'Something shone, but not clearly one way or the other.',
    shiny: 'Only shiny surfaces.',
    glows: 'Something glows on its own.',
    not_seen: 'Nothing shone back. A lens that faces away can be missed.',
  },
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
  /** only the direction from the scan is known. Never "there": from another place it can be 30 degrees beside that */
  about: 'About here',
  sayAbout: 'It’s about here. Look around slowly.',
  compare: 'Compare what you see with the photo',
  /** the place was recognised in the picture of the camera; WAY.walk is said with it */
  seen: 'In the green ring',
  /** it was, a moment ago: a dashed circle that grows */
  held: 'It was just here',
  sayHeld: 'It was just here. Go slowly.',
  /** the direction is lost, but the room has a picture to know it by */
  look: 'Turn slowly',
  sayLook: 'Turn slowly all the way round, until I know the room again.',
  notKnown: 'I don’t know the room again yet',
  notKnownText: 'Stand where you scanned from and turn slowly. More light can help.',
  photo: (label: string) => `Photo of ${label}`,
  larger: 'Makes it larger',
  smaller: 'Makes it small again',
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
  /** the pill, over the strip with what was turned past */
  round: 'Turn all the way round',
  sides: 'Turn to both sides',
  tapPause: 'Tap to pause',
  tapCarryOn: 'Tap to carry on',
  tapThere: 'Face the room, then tap',
  tapArrow: 'Face the arrow, then tap',
  tapStop: 'Tap to stop',
  pause: 'Pause',
  carryOn: 'Carry on',
  there: 'I’m there',
  stop: 'Stop',
  turn: TURN,
  nearly: 'Nearly there. Follow the green arrow.',
  /** the turn looked finished, but a part of it could not be read. From the same place, without walking */
  missed: 'I missed a part. Stay where you are, and follow the green arrow.',
  follow: 'Follow the green arrow',
  /** "I'm there" was tapped before the last turn is analysed. The next one begins by itself */
  almost: 'Nearly ready. I’ll start by myself',
  /** the last turn is still being analysed, and more is needed from here */
  stay: 'Stay where you are',
  /** both stand over the result that follows, so they praise nothing: it may be "Nothing found" */
  roundDone: 'All the way round. The result comes next.',
  spotDone: 'That’s every spot. The result comes next.',
  hold: 'Hold still',
  /** shown when it stays quiet about a find */
  foundQuiet: 'Something shines back. I’m staying quiet, in case it can hear.',
  /** said when finds may be heard */
  foundAloud: 'Something shines back.',
  /** after the one stop of a round. What it is comes with the result, so nothing more is said of it */
  shines: 'Something shines here. Turn on slowly.',
  shinesQuiet: 'Something shines here. I’m staying quiet, in case it can hear. Turn on slowly.',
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

/** The lap after the turn, with the phone tilted down. It is for the room's picture only, so no word of it is about looking for anything */
export const FLOOR = {
  offer: 'Now tilt the phone down and turn once more, a bit faster.',
  tilt: 'Tilt the phone down',
  higher: 'A little higher',
  /** under the tilt guide: whole degrees still to go */
  down: (degrees: number) => `Tilt down ${degrees}°`,
  up: (degrees: number) => `Tilt up ${degrees}°`,
  angle: 'Perfect angle',
  /** under it, and said once */
  go: 'Now turn all the way round',
  /** under the ring, and when they press it: it is no button */
  auto: 'No need to press. Just keep turning.',
  about: 'About 15 to 30 seconds for one turn',
  faster: 'You can turn faster',
  half: 'Half way.',
  skip: 'Skip the floor',
  skipShort: 'Skip',
  sure: 'Tap again to skip the floor',
  sureShort: 'Sure?',
  done: 'Done. You can lower the phone.',
  skipped: 'Skipped. You can lower the phone.',
  enough: 'That’s enough. You can lower the phone.',
  none: 'No floor this time',
  noneHeat: 'No floor this time: the phone is too warm',
  noneMemory: 'No floor this time: the phone is short of memory',
  noneTurn: 'No floor this time: the turn was not all the way round',
  nonePicture: 'No floor this time: there is no sharp picture',
  noneDepth: 'No floor this time: the 3D room can’t be made now',
  noneCut: 'No floor this time: something came in between',
};

export const LEAVE = {
  title: 'Leave this scan?',
  label: 'Leave this scan',
  text: (done: number, open: number) =>
    done === 0 ? 'You haven’t turned all the way round yet.'
      : `You’ve looked from ${count(done, 'spot', 'spots')}${open === 0 ? '' : `, and ${open} more ${open === 1 ? 'is' : 'are'} open`}.`,
  keep: 'Keep going',
  later: 'Save for later',
  discard: 'Discard',
  /** instead of Discard, when one spot of an earlier scan is being finished */
  asBefore: 'Leave it as it was',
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
  /** Under "Nothing found": what that does not mean, what nobody looked at, and what comes next. Nothing that sounds like "all is well" */
  nothingText: 'That doesn’t mean there is no camera. I can miss tiny ones, ones that face away and ones behind dark glass. I can’t look behind or inside things, so look around by hand too.',
  torchWeak: 'A lens is easy to miss like that. Scan again when it’s darker.',
  /** the depth model is on the phone, and gave this room no distances (Scan.flat) */
  flat: {
    hot: 'Your phone was too warm to measure the room.',
    memory: 'Your phone was short of memory, so the room wasn’t measured.',
    failed: 'I couldn’t measure the room this time.',
    slow: 'Your phone was too slow to measure the room.',
  },
  /** instead of flat.hot, while the app still means to do it (depthStatus().later) */
  later: 'Your phone is warm. The room’s shape comes when it has cooled, if you keep the app open.',
  /** the real floor from the floor lap (depthStatus().floor and .pending) */
  floor: {
    coming: 'The real floor is being added. That takes a minute or two. Keep GlintGuard open.',
    /** its photos are kept, and it goes on by itself */
    waits: 'The real floor is added when the phone is free.',
    ready: 'The real floor is in your room now.',
    unfit: 'The floor photos didn’t fit together, so the floor stays plain.',
    failed: 'I couldn’t make the real floor this time, so it stays plain.',
    /** it is there from above only */
    above: 'You can see the real floor from above. From inside I couldn’t add it.',
  },
  /** some directions were turned past without a distance, so nobody was sent to what may be hidden there */
  unmeasured: (degrees: number) => `I couldn’t measure ${degrees}° of this room, so something may be hidden there.`,
  /** instead of nothingText: the first turn, or a later place, was left halfway */
  partOpen: 'One part was never turned past, so I can’t say anything about it.',
  stoodAt: 'Stood at',
  notStoodAt: 'Not stood at',
  /** they left before all of it was turned past */
  notFinished: 'Not finished',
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
  faintAll: (n: number) => `Show all ${n}`,
  faintLess: 'Show fewer',
};

/** 023. Two scans can hardly ever be matched, and a glint marked once may have been there before: never "new". */
export const HISTORY = {
  /** the row: "One more, yesterday" */
  more: (n: number, when: string) => (n === 1 ? `One more, ${when}` : `${n} more, the last ${when}`),
  noMatch: 'I couldn’t match these two scans',
  noMatchText: 'I lost my sense of direction in between, so I can’t say what has changed.',
  onlyNow: 'Only marked this time',
  onlyNowOne: (label: string) => `${label} wasn’t marked in the scan before. It may have been there all the same.`,
  onlyNowMany: (n: number) => `${n} things weren’t marked in the scan before. They may have been there all the same.`,
  onlyBefore: 'Not marked this time',
  onlyBeforeOne: (label: string) => `${label} was marked in the scan before. That doesn’t mean it’s gone.`,
  onlyBeforeMany: (n: number) => `${n} things were marked in the scan before. That doesn’t mean they’re gone.`,
  both: (n: number) => `${count(n, 'thing', 'things')} marked both times`,
  bothText: 'In the same direction, from the same spot.',
  unclear: (n: number) => `${count(n, 'thing', 'things')} I can’t compare.`,
};

/** The wave bar of 052. */
export const REPLAY = {
  title: 'Replay the scan',
  pause: 'Pause',
  /** what the slider says: "Beside the bed, 0:12" */
  at: (spot: string, time: string) => `${spot}, ${time}`,
};

/** 060. Directions that nobody turned past; what is behind something we can't know. */
export const GAP = {
  notSeen: 'Not seen yet',
  skipped: 'You skipped this spot. It’s worth a look.',
  /** a part that the first place could not see, and nobody went to */
  unseen: {
    hidden: 'I couldn’t see this part from where you stood. Something was in the way. It’s worth a look.',
    far: 'This part was too far for the torch from where you stood. It’s worth a look.',
    own: 'You added this place, and nobody looked from there. It’s worth a look.',
  },
  partOf: (degrees: number) => `You left before this part was done. ${degrees}° is still open.`,
  part: (degrees: number) => `You left before it was all round. ${degrees}° is still open.`,
  /** the open part alone can't be scanned: another place to stand, or the phone lost which way it started */
  over: 'This spot starts over.',
  old: 'That scan is over a day old, so this starts a new one.',
  now: 'Scan it now',
  leave: 'Leave it',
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
  fineText: 'Nothing in it caught the light. A lens that faces away doesn’t either. Covering it is still fine if it bothers you.',
  /** something did shine back */
  otherShine: 'What shone back didn’t look like a lens, but I can be wrong. Covering it is still fine if it bothers you.',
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
  /** in the dark sweep; nothing to do with the torch */
  glowed: 'Glowed in the dark',
  glowText: 'It gave off light in the dark. A remote, a charger or a motion sensor does that too. Put the lights on and look at what it is.',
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
 * India first (docs/ROUND3.md, decision 10), then the design's sample countries. `number` is the one for the police in an
 * emergency. Each was read on the official page beside it on 29 December 2026: look again before a release (handoff
 * docs/13-release.md). A country without such a page stays out of the list; then ANY_COUNTRY_NUMBER is shown.
 */
export const COUNTRIES: readonly Country[] = [
  // 112 and 181 (National Women Helpline): National Commission for Women, https://www.ncw.gov.in/other-useful-helplines/
  // The number that stood here before is not in that list.
  { code: 'IN', name: 'India', number: '112', helpline: '181' },
  // https://www.gov.pt/linhas-uteis (112, the one emergency number in Europe, day and night)
  { code: 'PT', name: 'Portugal', number: '112' },
  // https://www.gov.uk/guidance/999-and-112-the-uks-national-emergency-numbers
  { code: 'GB', name: 'United Kingdom', number: '999' },
  // https://www.usa.gov/report-crime
  { code: 'US', name: 'United States', number: '911' },
  // Tokyo Metropolitan Police, https://www.keishicho.metro.tokyo.lg.jp/multilingual/english/ (110: a crime or an accident)
  { code: 'JP', name: 'Japan', number: '110' },
  // Government of South Australia, https://www.sa.gov.au/topics/emergencies-and-safety/emergency-phone-numbers (police, fire, ambulance)
  { code: 'AU', name: 'Australia', number: '000' },
];
/**
 * Mobile networks treat 112 as an emergency number (GSM standard). European Commission, read on 29 December 2026:
 * https://digital-strategy.ec.europa.eu/en/policies/112
 */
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
/**
 * Reference wording, changed on 29 December 2026 from "I’ve found" to "I think there is": a mark is no proof.
 * TO BE CHECKED BY A NATIVE SPEAKER before a release, each language but English (handoff docs/03-screens.md, 68).
 */
export const MESSAGES: readonly { language: string; tag: string; text: string }[] = [
  { language: 'English', tag: 'en', text: 'I think there is a hidden camera in my room. Please call the police.' },
  { language: 'Português', tag: 'pt', text: 'Acho que há uma câmara escondida no meu quarto. Por favor, chame a polícia.' },
  { language: 'हिन्दी', tag: 'hi', text: 'मुझे लगता है कि मेरे कमरे में छिपा हुआ कैमरा है। कृपया पुलिस को बुलाइए।' },
  { language: 'Español', tag: 'es', text: 'Creo que hay una cámara oculta en mi habitación. Por favor, llame a la policía.' },
  { language: 'Français', tag: 'fr', text: 'Je crois qu’il y a une caméra cachée dans ma chambre. Appelez la police, s’il vous plaît.' },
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
  /** the app says "Likely", and nobody has confirmed it */
  possible: 'Possible hidden camera, not confirmed',
  byTheGuest: 'Possible hidden camera, reported by the guest',
  unsure: 'Something that shone back, not confirmed',
  /** a room or a find that the guest confirmed, in a file that others read: what the guest says, not what is known */
  marked: 'Marked as a camera by the guest',
  /** on top of every report: what it is, and what it is not */
  about: 'Made with a phone app, which can be wrong: glass, metal and screws can shine like a lens. This report accuses nobody.',
  /** before it is sent, once for each report. A hint, never a barrier */
  who: {
    title: 'Who should get it?',
    text: 'The police, the place, or the site where you booked. Think before you post a name in public: if this is wrong, it can harm someone, and you may have to answer for it. Look at the photos first. Is a person in them?',
    notNow: 'Not now',
  },
  notACamera: 'Not a camera',
  notHidden: 'Not a hidden camera',
  checked: 'What was checked',
  found: 'Found',
  where: 'Where',
  why: 'Why',
  whyLikely: 'One small, bright point, only with the torch on. Glass, metal or a screw can do that too.',
  whyUnsure: 'It shone back in the torch light. That can also be glass or a screw.',
  whyFine: 'The guest marked it.',
  glowed: 'Something that glowed in the dark, not confirmed',
  whyGlowed: 'It gave off light in the dark. A remote, a charger or a sensor can do that too.',
  darkOnly: 'A sweep in the dark',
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
  photoKinds: { torchOn: 'Torch on', torchOff: 'Torch off', closeUp: 'Close up', wide: 'From further back', dark: 'In the dark' } satisfies Record<PhotoKind, string>,
  /** from a close-up that was made after it was marked: nobody has checked that it shows the same thing */
  laterKind: (kind: string) => `${kind}, later close-up`,
  later: 'Later close-up',
  laterElsewhere: 'Later close-up, something else may have shone back',
  whySeveral: 'More than one thing shone back there from close up. It is not clear if this was one of them.',
  photosNote: 'The fingerprints are of the photos as the app saved them.',
  notProof: 'A mark is a reason to look, not proof.',
  notAPromise: '“Nothing found” does not show that there is no camera.',
  keep: 'This is a note, not a certificate. Keep the phone and the original photos.',
  /** the time with its zone, as everywhere in a report */
  madeWith: (app: string, when: string) => `Made with ${app}, ${when}.`,
  /** only when the scan was made by another version, or on another phone (a copy that was put back) */
  scannedWith: 'Scanned with',
  app: (version: string, phone: string) => `GlintGuard ${version} on ${phone}`,
};

/**
 * Strings that are not in the handoff word for word, and why. `new` = the design has no words for this situation: the
 * design's owner should read them.
 */
export const REWORDED: Record<string, string> = {
  'Now tilt the phone down and turn once more, a bit faster.': 'new: the floor lap (docs/ROOMVIEW.md 5.11), a test behind a switch',
  'Tilt the phone down': 'new: the floor lap (docs/ROOMVIEW.md 5.11), a test behind a switch',
  'Perfect angle': 'new: the tilt guide of the floor lap (docs/ROOMVIEW.md 5.11)',
  'Now turn all the way round': 'new: the floor lap can’t be skipped by accident (docs/ROOMVIEW.md 5.11)',
  'No need to press. Just keep turning.': 'new: the floor lap can’t be skipped by accident (docs/ROOMVIEW.md 5.11)',
  'Tap again to skip the floor': 'new: the floor lap can’t be skipped by accident (docs/ROOMVIEW.md 5.11)',
  'Sure?': 'new: the floor lap can’t be skipped by accident (docs/ROOMVIEW.md 5.11)',
  'No floor this time: something came in between': 'new: the floor lap can’t be skipped by accident (docs/ROOMVIEW.md 5.11)',
  'About 15 to 30 seconds for one turn': 'new: the floor lap (docs/ROOMVIEW.md 5.11), a test behind a switch',
  'You can turn faster': 'new: the floor lap (docs/ROOMVIEW.md 5.11), a test behind a switch',
  'Half way.': 'new: the floor lap (docs/ROOMVIEW.md 5.11), a test behind a switch',
  'Skip the floor': 'new: the floor lap (docs/ROOMVIEW.md 5.11), a test behind a switch',
  'Done. You can lower the phone.': 'new: the floor lap (docs/ROOMVIEW.md 5.11), a test behind a switch',
  'Skipped. You can lower the phone.': 'new: the floor lap (docs/ROOMVIEW.md 5.11), a test behind a switch',
  'That’s enough. You can lower the phone.': 'new: the floor lap (docs/ROOMVIEW.md 5.11), a test behind a switch',
  'No floor this time': 'new: the floor lap (docs/ROOMVIEW.md 5.11), a test behind a switch',
  'No floor this time: the phone is too warm': 'new: the floor lap (docs/ROOMVIEW.md 5.11), a test behind a switch',
  'No floor this time: the phone is short of memory': 'new: the floor lap (docs/ROOMVIEW.md 5.11), a test behind a switch',
  'No floor this time: the turn was not all the way round': 'new: the floor lap (docs/ROOMVIEW.md 5.11), a test behind a switch',
  'No floor this time: there is no sharp picture': 'new: the floor lap (docs/ROOMVIEW.md 5.11), a test behind a switch',
  'No floor this time: the 3D room can’t be made now': 'new: the floor lap (docs/ROOMVIEW.md 5.11), a test behind a switch',
  'No lens seen': 'was "Looks fine": that nothing shone back does not say that a thing is fine',
  'There’s a camera in this practice room': 'ROUND3 decision 9',
  'Tap one to try it. Your own choice stays as it is.': 'new: the tour changes no settings',
  'Turn with your phone, or drag': 'new: practice room',
  'Drag to turn': 'new: the same, on a phone without a gyroscope',
  'The practice room. Swipe up or down to turn': 'new: for TalkBack',
  'Something shone back. Turn to it again': 'new: practice room',
  'Practice room. Nothing was saved': 'new: the same, on its result',
  'It was in the alarm clock. In your own room I can’t tell what it is, only where it shone.': 'new: objects are not recognised',
  'In the alarm clock.': 'the distance is left out (ROUND3 decision 1)',
  'Turn once, all the way round': 'was "Stand in three spots": a scan has as many rounds as the room needs (docs/ROOM3D.md)',
  'If something is in the way, it can ask you to look from one more place.': 'the same',
  'Practice. Turn all the way round': 'was "Practice, spot 1 of 1": the same',
  'Turn slowly, all the way round.': 'was "I’m reading every surface": coverage is of directions (decision 4)',
  'Something shines here. Turn on slowly.': 'new: a round is stopped once at most, and nothing is called a find before it is checked',
  'Something shines here. I’m staying quiet, in case it can hear. Turn on slowly.': 'new: the same',
  'Turn all the way round': 'new: was "Spot 1 of 3" (docs/ROOM3D.md)',
  'I looked again.': 'new: the next place is shown before the result is in (docs/ROOM3D.md)',
  'That turn didn’t work. Go back to where you stood, then tap to try again.': 'new: the same',
  'Nearly ready. I’ll start by myself': 'new: the same',
  'Stay where you are': 'new: the same',
  'Turn to both sides': 'new: the same, at a later place',
  'One more place': 'new: the same',
  'Behind something': 'new: the same. Objects are not recognised, so not "Behind the bed"',
  'Further away': 'new: the same',
  'Another place': 'new: the same',
  'The bed or a wardrobe may be in the way.': 'new: the same',
  'The shower or a door may be in the way.': 'new: the same',
  'A curtain or a door may be in the way.': 'new: the same',
  'A sofa or a shelf may be in the way.': 'new: the same',
  'A worktop or a door may be in the way.': 'new: the same',
  'Something is in the way.': 'new: the same',
  'The torch is too weak for that part from here.': 'new: the same',
  'Turn to the arrow and go that way.': 'new: the same',
  'Go back to where you started.': 'new: the same',
  'Go to a part you couldn’t see from where you started.': 'new: the same',
  'Go to where you want to look from next.': 'new: the same',
  'Good. Turn slowly to both sides.': 'new: the same',
  'Added. That comes next.': 'new: the same',
  'Finish now': 'new: the same',
  'Face the arrow, then tap': 'new: the same',
  'I missed a part. Stay where you are, and follow the green arrow.': 'new: the same',
  'Follow the green arrow': 'new: the same',
  'All the way round. The result comes next.': 'new: the same',
  'That’s every spot. The result comes next.': '"Well done" over "Nothing found" read like good news',
  'Not finished': 'new: the same',
  'I couldn’t see this part from where you stood. Something was in the way. It’s worth a look.': 'new: the same',
  'This part was too far for the torch from where you stood. It’s worth a look.': 'new: the same',
  'You added this place, and nobody looked from there. It’s worth a look.': 'new: the same',
  'Try a room or the name of a place.': 'places have no city',
  'Face the room, then tap': 'the part to check is centred on where they face when they tap (decision 3)',
  'Something shines back. I’m staying quiet, in case it can hear.': 'objects are not recognised',
  'Something shines back.': 'objects are not recognised',
  'Lost my place. Point back at where you started': 'the general form given in docs/03-screens.md, 39',
  'Shone back less, or not every time': 'new: a real room gives more glints than anyone can look at',
  'Show fewer': 'new: folds them again',
  'I can lead you only to things from a room scan.': 'new: why "Take me there" is greyed out',
  'Close-up scan': 'new: says what "Look closer" does',
  'Something shone back, but not inside the corners. It may be another thing, so nothing has changed here. Hold this one in the middle and check again.': 'new: a close-up of a webcam took the shine of a can beside it for the find',
  'More than one thing shone back there, so I can’t tell which is this one. Go closer, until only this one is inside the corners.': 'new: the same',
  'Later close-up': 'new: a further photo of a find, made after it was marked',
  'Later close-up, something else may have shone back': 'new: the same',
  'More than one thing shone back there from close up. It is not clear if this was one of them.': 'new: the report said that this one shone back',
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
  'Possible hidden camera, not confirmed': 'was "Possible hidden camera": the title says it as long as the guest has not confirmed it',
  'Possible hidden camera, reported by the guest': 'the same, once the guest has',
  'Marked as a camera by the guest': 'for "Camera confirmed" and "Confirmed camera" in the files that others read: it is what the guest says',
  'Something that glowed in the dark, not confirmed': 'the same',
  'Made with a phone app, which can be wrong: glass, metal and screws can shine like a lens. This report accuses nobody.': 'new: on top of every report',
  'With your eyes, without the light': 'new: for who can’t stand a blinking light',
  'Look without the light': 'new: the same',
  'Check with the camera': 'new: the same',
  'Who should get it?': 'new: before a report is sent',
  'The police, the place, or the site where you booked. Think before you post a name in public: if this is wrong, it can harm someone, and you may have to answer for it. Look at the photos first. Is a person in them?': 'new: the same',
  'One small, bright point, only with the torch on. Glass, metal or a screw can do that too.': 'the second sentence is new: a mark is no proof',
  '“Nothing found” does not show that there is no camera.': 'was "Nothing found is a good sign, not a promise."',
  'This is a note, not a certificate. Keep the phone and the original photos.': 'new: the same',
  'Scanned with': 'new: which app and which phone',
  'A lens can shine back': 'was "Every lens shines back": one that faces away does not',
  'If it points at you. GlintGuard looks for that shine.': 'the same',
  'Join the Wi-Fi of the place first, if you’re allowed to use it': 'the second half is new',
  'It shone back in the torch light. That can also be glass or a screw.': 'new: report of a "Not sure"',
  'Something that shone back, not confirmed': 'docs/01-product.md, what a find is',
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
  'That doesn’t mean there is no camera. I can miss tiny ones, ones that face away and ones behind dark glass. I can’t look behind or inside things, so look around by hand too.':
    'was "A good sign, though no scan is a promise.": nobody may think that a room is checked for good',
  'A scan that finds nothing doesn’t mean there is no camera. It can’t look behind or inside things.': 'new: the same, in lists',
  'Nothing in it caught the light. A lens that faces away doesn’t either. Covering it is still fine if it bothers you.': 'the same',
  'What shone back didn’t look like a lens, but I can be wrong. Covering it is still fine if it bothers you.': 'new: "Nothing in it caught the light" would be wrong',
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
  'About here': 'new: the direction from the scan can be 30 degrees wrong once the person has moved, so it never says "there"',
  'It’s about here. Look around slowly.': 'new: the same, said',
  'Compare what you see with the photo': 'new: the same, with the photo of the find beside it',
  'In the green ring': 'new: the camera recognised the place',
  'It was just here': 'new: it was recognised a moment ago',
  'It was just here. Go slowly.': 'new: the same, said',
  'Turn slowly': 'new: the direction is lost, and the room is looked for by its picture',
  'Turn slowly all the way round, until I know the room again.': 'new: the same, said',
  'I don’t know the room again yet': 'new: the same, after a while',
  'Stand where you scanned from and turn slowly. More light can help.': 'new: the same',
  'Makes it larger': 'new: for TalkBack, on the photo',
  'Makes it small again': 'new: the same',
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
  'How to see the room': 'new: the room picture from inside (docs/ROOMVIEW.md, 3.6)',
  'See the room from inside': 'new: the same',
  'See the room from above': 'new: the same',
  'Look around by moving the phone': 'new: the same',
  'Stop looking around': 'new: the same',
  'Centre': 'new: the same',
  'Move the phone to look around.': 'new: the same',
  'Hold the phone lower.': 'new: the same',
  'Paused. Tap to go on.': 'new: the same',
  'Swipe to look, pinch to come closer.': 'new: the same',
  'This is as close as the picture goes.': 'new: the same',
  'See the photo': 'new: the same',
  'I didn’t look here.': 'new: the same',
  'This is the small picture. The sharp one didn’t open.': 'new: the same',
  'This picture is from before sharp pictures, or the sharp one didn’t work. Scan again for a sharper one.': 'new: the same',
  'Direction': 'new: the same',
  'Next mark': 'new: the same',
  'Mark before': 'new: the same',
  'from where you stood': 'new: the same',
  'to the left': 'new: the same',
  'to the right': 'new: the same',
  'behind you': 'new: the same',
  'Zoom in': 'new: the same',
  'Zoom out': 'new: the same',
  'Turn left': 'new: the same',
  'Turn right': 'new: the same',
  'Look from inside': 'new: the same',
  'Look from above': 'new: the same',
  'Start view': 'new: the same',
  'Another country': 'new',
  'A place': 'new: its name can’t be read',
  'This place isn’t here any more.': 'new: deleted or moved while it was open',
  'This room isn’t here any more.': 'new: the same',
  'This one isn’t here any more.': 'new: the same, for a find',
  'There’s no photo of this one.': 'new',
  'I can’t open this photo.': 'new',
  'Room number': 'new: the design has no field for it, only for the next one ("New room number")',
  'Kind of room': 'new: gives words for what may be in the way',
  'Floor': 'new: rooms are grouped by floor (screen 15), but the design has nowhere to set it',
  'Women’s helpline': 'ROUND3 decision 10',
  'This phone can’t open a dialler. The number is above.': 'new',
  'Room': 'also a word of the design (screens 25 and 50)',
  'Where people sit or stand most': 'docs/08-behaviour.md, suggested spot',
  'A camera would be pointed here': 'new: the reason for that spot',
  'Last one. Stand where people sit or stand most.': 'new: the same',
  'Point it at the room': 'new: Dark, and its check with a remote (docs/11-detection.md asks for that; it has no screen)',
  'Infrared': 'was "Dark": Pavan wants it called what it looks for (30 Dec). The back camera comes first now, so the person sees the screen',
  'Lights off. Turn slowly and watch the screen: what gives off infrared gets a ring.': 'new: the same',
  'The back camera didn’t see the remote, the front one did. Lights off, screen facing the room.': 'new: the same',
  'Vibration is off in the settings, so it can’t buzz. You see what glowed when you stop.': 'new: the same',
  'Too bright. Turn off lights and screens': 'new: a bright screen in the picture is the usual reason (seen on 30 Dec)',
  'Tap anywhere to stop': 'new: the same',
  'What glows gets a ring, and it buzzes. Keep the camera uncovered.': 'was "It buzzes if something glows. You don’t need to see the screen.": Pavan wants the live picture with marks on it (28 Dec)',
  'Something glows here': 'new: the same',
  'No room scan yet': 'new: a room that was only looked at in the dark or by hand',
  'No glow in what the camera saw.': 'was "No infrared from this side of the room.": that is more than was measured',
  'I can’t tell a covered camera from a dark room. Some night cameras use a light no phone can see, and many don’t use one at all. The torch scan looks for those.': 'the first sentence is new; was "catches those", which nobody can promise',
  'Too little of the room': 'new: Dark, the phone was hardly turned, or was lying down',
  'Hold the phone upright and turn slowly from one side of the room to the other. Keep the camera uncovered.': 'new: the same',
  'Something glowed': 'new: the same',
  'A remote, a charger or a motion sensor glows too. Put the lights on and look at what it is.': 'new: the same',
  'Too bright to tell': 'new: the same',
  'Nothing was checked': 'new: the same',
  'A glow drowns in other light. Turn every light off, then sweep again.': 'new: the same',
  'That was too short': 'new: the same',
  'Sweep slowly for a few seconds, then stop.': 'new: the same',
  'Stopped before the end': 'new: the same',
  'The camera has to stay on for this.': 'new: the same',
  'One quick test first': 'new: the same',
  'Point a remote at it': 'new: the same',
  'Some cameras can’t see infrared. Hold a TV remote in front of the camera on the back, then press.': 'new: the same',
  'Now try the front camera': 'new: the same',
  'Hold the TV remote in front of the screen, near the top, then press.': 'new: the same',
  'Don’t press the remote yet': 'new: the same',
  'Now hold any button on the remote': 'new: the same',
  'Is that the remote?': 'new: the same',
  'The ring is round what lit up': 'new: the same',
  'No, something else': 'new: the same',
  'I didn’t see it light up': 'new: the same',
  'Some remotes don’t use infrared, or need a new battery. Try another one, or the other camera.': 'new: the same',
  'Try the front camera': 'new: the same',
  'It works. This camera sees infrared': 'new: the same',
  'It may not work here': 'new: the same',
  'Neither camera of this phone saw the remote. Scan the room with the torch instead, or try another remote.': 'new: the same',
  'More infrared tests': 'new: the same',
  'Not tried on a real camera yet': 'new: the same',
  'Try the remote again': 'new: the same',
  'Press to check the Wi-Fi': 'new: Wi-Fi',
  'Asking devices to answer': 'new: the same',
  'Trying every address here': 'new: the same',
  'Reading what they say': 'new: the same',
  'Answers like a camera': 'new: the same',
  'Guest Wi-Fi often hides devices from each other, so this list says little.': 'new: the same',
  'You’re not on Wi-Fi': 'new: the same',
  'Join the Wi-Fi of the place first': 'new: the same',
  'Open Wi-Fi': 'new: the same',
  'The camera is off, so use your eyes': 'new: Check by hand without the camera (docs/15-open-decisions.md)',
  'Tap one when you’ve looked at it. Don’t open or unplug anything.': 'new: the same',
  'looked at': 'new: the same',
  'Turn the camera on': 'new: the same',
  'A small dark dot that looks like glass.': 'new: the same',
  'A round dot in the face that isn’t part of the time.': 'new: the same',
  'A dark dot on the front that isn’t a light.': 'new: the same',
  'Something between the slats that shines.': 'new: the same',
  'A dot in the frame or the picture that shines.': 'new: the same',
  'A thing that faces the bed for no reason.': 'new: the same',
  'Experimental': 'new: the experimental tests',
  'This test has never been tried on a real camera. Whatever it says, it can’t tell you that there is one, or that there is none.': 'new: the same',
  'Run it again': 'new: the same',
  'No answer, so nothing was kept': 'new: the same',
  'Done. The result is on the screen.': 'new: the same',
  'You can turn the lights on.': 'new: the same',
  'Lights-off test': 'new: the same',
  'Many night cameras switch infrared on when a room goes dark, and off when light hits them. The phone puts its own light on and off, and watches for that.': 'new: the same',
  'Lean the phone on something, pointing at the spot. Leave the room lights on.': 'new: the same',
  'Press Start, then turn the room lights off and stay clear of the phone.': 'new: the same',
  'Wait about a minute.': 'new: the same',
  'Point it at the spot': 'new: the same',
  'Its own light': 'new: the same',
  'Torch, back camera': 'new: the same',
  'White screen, front camera': 'new: the same',
  'Put the phone about a metre from the spot.': 'new: the same',
  'Put the screen 30 to 50 cm from the spot, facing it.': 'new: the same',
  'Getting ready. Hold still': 'new: the same',
  'Turn the room lights off now': 'new: the same',
  'It’s dark. Stay clear of the phone': 'new: the same',
  'The phone’s light is on': 'new: the same',
  'The phone’s light is off': 'new: the same',
  'The room is already dark. For the whole test, start with the lights on.': 'new: the same',
  'The test was stopped': 'new: the same',
  'Where it glowed': 'new: the same',
  'Two-light test': 'new: the same',
  'The screen lights the thing twice, from the top and from the bottom. A lens shines back only to the light beside the camera. Glass and metal shine in both.': 'new: the same',
  'Turn the room lights off. The screen is a weak light.': 'new: the same',
  'Hold the screen about 30 cm from the thing, facing it.': 'new: the same',
  'Hold still for about ten seconds, with your fingers off the screen.': 'new: the same',
  'Press Start, then turn the screen to it': 'new: the same',
  'Comparing the two lights': 'new: the same',
  'This uses the front camera, so it can’t tell which shine was the one you marked.': 'new: the same',
  'Lit from the top': 'new: the same',
  'Lit from the bottom': 'new: the same',
  'Screen dark': 'new: the same',
  'What the front camera saw': 'new: the same',
  'Something stayed bright with the screen dark: a small light, a screen, or a shine from somewhere else. The infrared check can look at it.': 'new: the same',
  'Glows on its own': 'new: the same',
  'The camera is still starting. Try again': 'new: the same',
  'The test couldn’t start. Try again': 'new: the same',
  'In the dark': 'new: the other checks in "What was checked"',
  'Lights-off test, experimental': 'new: the same',
  'Two-light test, experimental': 'new: the same',
  'Nothing glowed. Many cameras have no light that a phone can see.': 'new: the same',
  'Something glowed. It isn’t known what.': 'new: the same',
  'Something seemed to react to the phone’s light. Never tried on a real camera.': 'new: the same',
  'Something may have reacted to the phone’s light. Never tried on a real camera.': 'new: the same',
  'Something kept glowing, whatever the light did.': 'new: the same',
  'No glow was seen. Many cameras have none.': 'new: the same',
  'Something shone like glass that faces the camera. Never tried on a real camera.': 'new: the same',
  'Something shone, but not clearly one way or the other.': 'new: the same',
  'Only shiny surfaces.': 'new: the same',
  'Something glows on its own.': 'new: the same',
  'Nothing shone back. A lens that faces away can be missed.': 'new: the same',
  'Leave it as it was': 'new: finishing one spot of an earlier scan must not offer to discard that scan',
  'I couldn’t match these two scans': 'docs/09-data.md, suggested there',
  'I lost my sense of direction in between, so I can’t say what has changed.': 'new: the same',
  'Only marked this time': 'was "New since yesterday", which nobody can know',
  'Not marked this time': 'new: the same',
  'In the same direction, from the same spot.': 'new: the same',
  'You skipped this spot. It’s worth a look.': 'was "I couldn’t see past it": we know directions, not what is behind something',
  'This spot starts over.': 'new: the same',
  'That scan is over a day old, so this starts a new one.': 'new: the same',
  'Glowed in the dark': 'new: a find of the dark sweep',
  'It gave off light in the dark. A remote, a charger or a motion sensor does that too. Put the lights on and look at what it is.': 'new: the same',
  'Something that glowed in the dark': 'new: a find of the dark sweep',
  'It gave off light in the dark. A remote, a charger or a sensor can do that too.': 'new: the same',
  'A sweep in the dark': 'new: the same',
  'Your phone is warm. The room’s shape comes when it has cooled, if you keep the app open.': 'new: docs/ROOM3D.md, a room that is measured later',
  'The real floor is being added. That takes a minute or two. Keep GlintGuard open.': 'new: docs/ROOMVIEW.md 5.12, the real floor of a room',
  'The real floor is added when the phone is free.': 'new: the same',
  'The real floor is in your room now.': 'new: the same',
  'The floor photos didn’t fit together, so the floor stays plain.': 'new: the same',
  'You can see the real floor from above. From inside I couldn’t add it.': 'new: the same',
  'Adding the floor. A minute or two, keep GlintGuard open.': 'new: the same, over the room picture',
  'The floor is added when the phone is free.': 'new: the same, over the room picture',
  'The floor photos didn’t fit together. Scan again with the floor turn.': 'new: the same, over the room picture',
  'I couldn’t add the floor. Scan again with the floor turn.': 'new: the same, over the room picture',
  'I couldn’t make the real floor this time, so it stays plain.': 'new: the same',
  'Your phone was too warm to measure the room.': 'new: docs/ROOM3D.md, a room without distances',
  'Your phone was short of memory, so the room wasn’t measured.': 'new: the same',
  'I couldn’t measure the room this time.': 'new: the same',
  'Your phone was too slow to measure the room.': 'new: the same',
  'One part was never turned past, so I can’t say anything about it.': 'new: a scan may end with a turn that was left halfway',
  'Nothing shone back from close up, but it did glow in the dark. A remote, a charger or a motion sensor does that too.': 'new: a find of the dark sweep',
};
