// What a person has to know before the light blinks and before the Wi-Fi is asked, and the pages Privacy and Terms. All of it is
// new, none is from the handoff. Each sentence says what the code does today: when the code changes, change the sentence, and
// raise the version, so that it is shown again. tools/r3-legal.test.mjs holds both together. Pure: Node runs it directly.

type Point = { title: string; text: string };

/** Where people can write to: an e-mail address. Empty = not decided, and then no row and no sentence speaks of it. */
export const CONTACT: string = '';

/**
 * Before the first scan with the light, once, and again when `version` goes up (settings.safetyRead). To read again: Help.
 *
 * The rate comes from GlintCamera.kt: 30 pictures a second, 4 with the torch on and 4 with it off (`runLength`), so 8 pictures
 * or 0.27 s for one blink: 3.75 a second. The same in a room scan and in a close-up. Whoever changes `runLength` or the frame
 * rate has to change "4 times" here, and the version.
 */
export const SAFETY = {
  version: 1,
  title: 'Before your first scan',
  points: [
    { title: 'The torch blinks', text: 'About 4 times a second, for up to 3 minutes a turn. Flashing light can cause seizures, also in people who never had one. If that could be you or anyone near you, don’t scan. Don’t look into the torch.' },
    { title: 'I can miss cameras', text: 'Finding nothing doesn’t mean there is no camera.' },
    { title: 'Many marks are harmless', text: 'Glass, metal and screws shine too. You take the last look.' },
    { title: 'Nobody undressed in view', text: 'Scan only where you’re allowed to be.' },
    { title: 'Clear the floor', text: 'Look up from the screen before you walk.' },
  ] satisfies Point[],
  yes: 'I understand',
  noLight: 'Look without the light',
};

/** Help, "Before you scan": the same again, for every kind of scan, and what to do. */
export const LIGHT = {
  title: 'Before you scan',
  more: [
    { title: 'Which scans blink', text: 'A room scan and a close-up, about 4 times a second. One turn round the room takes up to 3 minutes, and it may ask for 3 more. A close-up takes up to 25 seconds.' },
    { title: 'What doesn’t blink', text: '“Take me there” and the torch button use a steady light. The infrared check and the Wi-Fi check use none.' },
    { title: 'The two experimental tests', text: 'The lights-off test puts a light on and off slowly, for several seconds each. The two-light test flashes a white screen about 2 times a second.' },
    { title: 'If you feel strange', text: 'Cover one eye completely with your hand, turn away from the light and stop the scan. Don’t just close your eyes. If someone has a seizure, call for medical help.' },
    { title: 'Without the light', text: '“Check a room by hand” has a list for your eyes. It needs no camera and no light.' },
  ] satisfies Point[],
  /** in the two tests themselves */
  lightsOff: 'A bright light goes on and off slowly, for several seconds each.',
  twoLight: 'The screen flashes white about 2 times a second. Don’t use this if flashing light can harm you or anyone near you.',
};

/** Before the first Wi-Fi check, once, before anything is sent (settings.wifiRead). What it says is what NetScanner.kt does. */
export const WIFI_ASK = {
  version: 1,
  title: 'Ask the devices on this Wi-Fi?',
  text: 'I ask every device on this network what it is. I try no passwords and open no video. Use it only on your own Wi-Fi, or where you’re allowed to. The owner may see that this phone asked.',
  yes: 'Check the Wi-Fi',
  no: 'Not now',
};

export const LEGAL = {
  privacy: 'Privacy',
  terms: 'Terms and limits',
  licences: 'Open source licences',
  contact: 'Write to us',
  changed: 'Last changed: 29 December 2026',
};

/** Settings, Privacy: the whole page. Its short version is PRIVACY in copySettings.ts. */
export const PRIVACY_PAGE: readonly Point[] = [
  { title: 'In short', text: 'Your scans stay on your phone. There is no account, and we have no server. We get no photos, no room names and no results from the app.' },
  { title: 'Who we are', text: 'GlintGuard is made by Team Xor7, a student team in India.' },
  { title: 'What stays on your phone', text: 'Photos and pictures of rooms, marks and results, the names of places and rooms, notes, dates, and which reports you made. They are encrypted, with a key that this phone keeps. They are left out of Android’s cloud backup and of the move to a new phone. To keep a copy, make a backup file yourself.' },
  { title: 'Your settings', text: 'They are kept in the app too, without this extra encryption. One of them can be a country, if you choose it for the emergency number. The app suggests one from the mobile network or the SIM. It doesn’t use your location.' },
  { title: 'The camera and the torch', text: 'To look for lenses, and to take the photos of what was marked.' },
  { title: 'The microphone', text: 'Only after you tap it. This phone turns what you say into text, and GlintGuard doesn’t keep the recording.' },
  { title: 'Notifications', text: 'Only to help you finish a paused scan.' },
  { title: 'Fingerprint, face or PIN', text: 'Only if you switch on App lock. Android does the check. The app never gets your fingerprint or your face.' },
  { title: 'Installing apps', text: 'Only for a new version of GlintGuard itself.' },
  { title: 'When it goes online: new versions', text: 'Once a day it asks GitHub if there is one, and downloads it on Wi-Fi. You can switch that off in Updates.' },
  { title: 'When it goes online: the AI and the 3D room', text: 'Each is one download from Hugging Face, only if you ask for it. After that they work on your phone.' },
  { title: 'What those sites see', text: 'Your internet address, the name of this app and the time, as with any download. They use it under their own rules. Nothing about your scans is sent to them.' },
  { title: 'The Wi-Fi check', text: 'When you start it, it asks the devices on the same Wi-Fi what they are. It tries no passwords and opens no video. What they answer is shown to you. Kept are only how many answered, how many looked like cameras, and whether the network seems to hide devices from each other. The owner of the network may see that this phone asked.' },
  { title: 'Speaking aloud', text: 'Some sentences are recorded in the app. Others are read by the voice of your phone. Depending on the phone, the maker of that voice may use the internet for it. Finds are not said aloud unless you switch that on.' },
  { title: 'What you send yourself', text: 'A report, a photo, a backup or an export goes to the app or the person you choose, and then we have no control over it. A backup is locked with your password. Reports, photos and exports are not locked. For sending, an open copy is made on this phone. Copies older than an hour are cleared the next time one is made.' },
  { title: 'Other people', text: 'A photo of a room can show other people or their things. Photograph people only if they agree, and look at each photo before you send it.' },
  { title: 'How long', text: 'Until you delete it: a photo, a room, a place, or every scan in Your data. “Keep scans for” also removes old scans in which nothing was found. If you remove the app, Android deletes what it kept. Files you saved or sent somewhere else stay there.' },
  { title: 'The developer switch', text: '“Save scans on this phone” is off. If you switch it on, raw test pictures are kept on this phone without encryption.' },
];

/** Settings, Terms and limits. */
export const TERMS_PAGE: readonly Point[] = [
  { title: 'What it does', text: 'GlintGuard helps you look for hidden camera lenses. The torch blinks while you turn or move the phone, and the app marks what shines back like a lens. It can also look for infrared light, and ask the devices on a Wi-Fi what they are. You take the last look, and you decide.' },
  { title: 'It can miss cameras', text: '“Nothing found” doesn’t mean that there is no camera. It can miss lenses that are tiny, face away from you, are covered, or sit behind dark glass. It doesn’t find microphones. The Wi-Fi check can’t see a camera that is on another network, or on none.' },
  { title: 'It marks harmless things', text: 'Glass, metal and screws shine too. A mark is a reason to look, not proof.' },
  { title: 'Our tests are small', text: 'In 4 test scans it found 4 of 5 lenses, up close, in one room, with one phone. We haven’t measured tiny hidden cameras or whole rooms. If something feels wrong, trust that over the app.' },
  { title: 'The AI', text: 'It only puts measurements into words, and it can word things badly. It never decides what gets marked.' },
  { title: 'The blinking light', text: 'The torch blinks about 4 times a second. Flashing light can cause seizures in some people, also if they never had one. Don’t scan if you, or someone near, may react to it. Stop at once if anyone feels unwell.' },
  { title: 'While you walk', text: 'Clear the floor before you turn in the dark, and look where you walk, not at the screen. Don’t look into the torch, and don’t point it at anyone’s eyes.' },
  { title: 'In danger', text: 'Leave first. GlintGuard is not an emergency service: it doesn’t call for you, and it tells nobody where you are.' },
  { title: 'Where you may use it', text: 'Only in places where you’re allowed to be, by the rules of the place. Use the Wi-Fi check only on your own network, or where you’re allowed to.' },
  { title: 'Other people', text: 'Never film or photograph anyone without their consent. Scan a bathroom or a changing room only when nobody in the picture is undressed. Don’t use the app to hide, test or run hidden cameras.' },
  { title: 'Other people’s things', text: 'Don’t open them, damage them or take them away.' },
  { title: 'Reports', text: 'A report shows what the app marked and what you entered. It accuses nobody. We don’t see it and don’t check it. It is a note, not a certificate. Keep the phone and the original photos. Send it to those who can help: the police, the place, or the site where you booked. If you publish an accusation and it is wrong, you may have to answer for it.' },
  { title: 'Price', text: 'The app is free, and there is nothing to buy in it.' },
  { title: 'What we promise, and what we don’t', text: 'We work carefully, but we are a small team and give the app away as it is. We can’t promise that it finds a camera, that a mark is right, or that it works on every phone. None of this takes away rights that the law gives you.' },
  { title: 'Parts made by others', text: 'Fonts, AI models and other parts keep their own licences. They are listed in Open source licences.' },
  { title: 'Age', text: 'GlintGuard is made for adults. If you are under 18, use it together with a parent or guardian.' },
  { title: 'Not made by a phone maker', text: 'GlintGuard is an independent student project. It is not made or endorsed by iQOO, vivo, Samsung or Google.' },
];

/** Settings, Open source licences. The list itself is made by tools/licences.mjs, and is in the language of its makers. */
export const LICENCES = {
  count: (n: number) => `${n} parts made by others`,
  back: 'All parts',
  groups: {
    fonts: 'Fonts',
    models: 'AI models, only if you download them',
    app: 'The app itself',
    android: 'Android parts',
    reactNative: 'Inside React Native',
    pictures: 'Inside Fresco and zstd-kmp',
    opencv: 'Inside OpenCV',
    litert: 'What runs the AI and the 3D room',
    named: 'Named by LiteRT and LiteRT-LM in their notices',
  },
};
