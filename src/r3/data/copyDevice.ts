// The words of talking to the app (046 to 049), App lock, and what is seen outside the app: the note about a paused scan (101)
// and the widget (103). The same rules as in copy.ts: from the handoff word for word, or listed with the reason in
// REWORDED_DEVICE; tools/r3-device.test.mjs checks that. Pure: Node runs it directly.
import type { LaterKey, SpotKey } from './types';

const things = (n: number) => `${n} ${n === 1 ? 'thing' : 'things'}`;

export const TALK = {
  button: 'Talk to GlintGuard',
  /** the same button while it listens */
  done: 'Stop listening',
  /** the pill */
  listening: 'Listening',
  thinking: 'Thinking',
  answering: 'Answering',
  missed: 'Didn’t catch that',
  refused: 'Microphone is off',
  busy: 'The microphone is in use',
  /** no recogniser on this phone, or no English in it */
  unable: 'This phone can’t listen offline',
  sorry: 'Sorry, I didn’t catch that. Try again, or tap one.',
  tapOne: 'Tap a question instead.',
  /** the two that are always there: what the button says, and the question it stands for */
  ready: {
    check: { label: 'Check the smoke alarm', question: 'Can you check the smoke alarm too?' },
    why: { label: 'Why move?', question: 'Why do I have to move?' },
  },
  answers: {
    check: 'Yes. Turn slowly past it, so it’s in the picture, and I’ll look at it too.',
    checkLater: 'Yes. When you carry on, turn slowly past it, so it’s in the picture.',
    checkNext: 'Yes. From the next spot, turn slowly past it, so it’s in the picture.',
    checkOver: 'This turn is over. Add another place, and turn slowly past it there.',
    why: 'A lens only shines back when it points at you.',
    recording: 'I can’t tell from here.',
    recordingFound: 'I can’t tell from here. Stay out of its view if you can.',
    whereTurn: 'Stay where you are, and turn slowly.',
    whereArrow: 'Stay where you are. Follow the green arrow.',
    wherePaused: 'Stay where you are. Tap the button to carry on.',
    whereWait: 'Nowhere yet. I’m still checking what you turned past.',
    foundNone: 'Nothing has shone back so far. The scan isn’t finished.',
    /** the torch hardly changed the picture: finding nothing means nothing */
    foundWeak: 'Nothing has shone back, but the torch barely shows here, so that says little.',
    foundHold: 'Something shines back. Hold still, and I’ll look at it.',
    foundMark: 'Something shone back. I can’t tell yet what it is.',
    foundSome: (n: number) => `So far, ${things(n)} shone back. I can’t tell from here what ${n === 1 ? 'it is' : 'they are'}.`,
    far: 'I can’t measure how far away things are.',
    stop: 'Paused. Tap the button to carry on.',
  },
};

export const LOCK = {
  /** the switch in Settings */
  setting: 'App lock',
  title: 'GlintGuard is locked',
  text: 'Use your fingerprint, your face or the phone’s PIN.',
  unlock: 'Unlock',
  /** the title on Android's own page */
  prompt: 'Unlock GlintGuard',
  promptOn: 'Turn on App lock',
  promptOff: 'Turn off App lock',
  failed: 'That didn’t work. Try again',
  noScreenLock: 'Set a screen lock on this phone first',
  on: 'App lock is on',
  off: 'App lock is off',
  /** the phone's own screen lock was taken away, so nobody could unlock this any more */
  wentOff: 'App lock is off, because this phone has no screen lock',
};

const MORE = 'look from one more place';
const LATER_NOTICE = {
  place2: MORE, place3: MORE, place4: MORE, place5: MORE, place6: MORE, place7: MORE, place8: MORE, place9: MORE,
} satisfies Record<LaterKey, string>;

/** After "Next, " in the note. Anyone can read it on the lock screen, so it never says which place or room. */
export const NOTICE_SPOT: Record<SpotKey, string> = {
  middle: 'stand in the middle of the room', bed: 'stand beside the bed', desk: 'stand at the desk', shower: 'stand in the shower',
  toilet: 'stand by the toilet', bench: 'sit on the bench', people: 'stand where people sit or stand most', corner: 'go round the corner',
  ...LATER_NOTICE,
};

export const WIDGET = {
  rooms: (n: number) => `${n} ${n === 1 ? 'room' : 'rooms'}`,
  /** a widget can stay for months, so it gives the date and never says "tonight" */
  scanned: (rooms: string, date: string) => `${rooms}, last scan ${date}`,
  notScanned: (rooms: string) => `${rooms}, not scanned yet`,
};

/** Strings that are not in the handoff word for word, and why. */
export const REWORDED_DEVICE: Record<string, string> = {
  'Stop listening': 'new: a second tap ends the turn',
  'Thinking': 'in the prototype’s code',
  'Answering': 'the same',
  'The microphone is in use': 'new: a call, or another app',
  'This phone can’t listen offline': 'new: docs/08-behaviour.md, voice questions off and the ready-made ones stay',
  'Tap a question instead.': 'new: the same',
  'Yes. Turn slowly past it, so it’s in the picture, and I’ll look at it too.': 'was "I’ll look at it when you get there": the app doesn’t know where things are, and only looks at what is in the picture',
  'Yes. When you carry on, turn slowly past it, so it’s in the picture.': 'the same, while paused',
  'This turn is over. Add another place, and turn slowly past it there.': 'new: nobody knows yet whether there is a next place (docs/ROOM3D.md)',
  'look from one more place': 'new: a scan has no fixed list of spots any more (docs/ROOM3D.md)',
  'Yes. From the next spot, turn slowly past it, so it’s in the picture.': 'the same, on the way to the next spot',
  'I can’t tell from here.': 'without the rest when nothing shone back',
  'Stay where you are, and turn slowly.': 'new: "where should I go" (docs/08-behaviour.md)',
  'Stay where you are. Follow the green arrow.': 'new: the same',
  'Stay where you are. Tap the button to carry on.': 'new: the same',
  'Nowhere yet. I’m still checking what you turned past.': 'new: the same',
  'Nothing has shone back so far. The scan isn’t finished.': 'new: "what did you find"',
  'Nothing has shone back, but the torch barely shows here, so that says little.': 'new: the same',
  'Something shines back. Hold still, and I’ll look at it.': 'new: the same',
  'Something shone back. I can’t tell yet what it is.': 'new: the same',
  'I can’t measure how far away things are.': 'new: "how far" (ROUND3 decision 1)',
  'Paused. Tap the button to carry on.': 'new: "stop"',
  'GlintGuard is locked': 'new: the lock page is not designed (docs/15-open-decisions.md)',
  'Use your fingerprint, your face or the phone’s PIN.': 'new: the same',
  'Unlock': 'new: the same',
  'Unlock GlintGuard': 'new: the same',
  'Turn on App lock': 'new: the same',
  'Turn off App lock': 'new: the same',
  'That didn’t work. Try again': 'new: the same',
  'Set a screen lock on this phone first': 'new: the same',
  'App lock is on': 'new: the same',
  'App lock is off': 'new: the same',
  'App lock is off, because this phone has no screen lock': 'new: the same',
};
