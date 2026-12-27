// What the user asked, out of a short list (handoff docs/08-behaviour.md, "Voice"). No open chat, and never a guess: what isn't
// clearly one of these is null, and the answer is "didn't catch that". Pure: Node runs it (tools/r3-device.test.mjs).

export type Intent = 'check' | 'why' | 'recording' | 'where' | 'found' | 'far' | 'stop';

/** Lower case, no accents, no punctuation: "Don’t check that!" is "dont check that". */
export const plain = (text: string): string =>
  text.normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase().replace(/['’‘]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

const POLITE = '(?:(?:hey|hi|ok|okay|please|now|just|glintguard|glint|guard) )*';
/** Only as the whole sentence: "stop" inside a longer one is something else. */
const STOP = new RegExp(`^${POLITE}(?:stop|pause)(?: (?:it|now|here|please|scanning|the scan|this scan|the scanning))*$`);
const ASKS = /\b(?:is|are|am|can|could|does|do|did|has|have|will)\b/;
/** About this app or the person, not about a camera. "Are you recording me?" must not get an answer that is about something else. */
const ABOUT_APP = /\b(?:you|your|this app|the app|this phone|the phone|my phone|glintguard) (?:\w+ )?(?:record|film|watch|listen|spy|see)|\b(?:is|are) (?:this app|the app|this phone|the phone|my phone|glintguard)\b/;
const RECORD = /\b(?:record(?:s|ed|ing)?|film(?:s|ed|ing)?|watch(?:es|ed|ing)?|spy(?:ing)?|spied|see(?:s|ing)? me|hear(?:s|ing)? me)\b/;
const NOT = /\b(?:dont|do not|not|never|didnt|doesnt|isnt|no need)\b/;

const RULES: readonly (readonly [Intent, (s: string) => boolean])[] = [
  ['stop', (s) => STOP.test(s)],
  ['recording', (s) => RECORD.test(s) && ASKS.test(s) && !ABOUT_APP.test(s)],
  ['why', (s) => /\bwhy\b.*\b(?:move|moving|walk|go|stand|turn|turning|three|spots?|somewhere|places)\b/.test(s)],
  ['far', (s) => /\bhow (?:far|close|near|many (?:met(?:er|re)s?|feet|foot|steps))\b|\b(?:whats|what is) the distance\b/.test(s)],
  // "Where is it?" asks for the camera, and there is no place to give
  ['where', (s) => /\bwhere\b.*\b(?:go|stand|walk|move|next|now|to|should i|do i|look|point|turn)\b|\bwhich way\b|\b(?:whats|what is) next\b|\bwhat (?:now|next)\b|\bwhat (?:do|should) i do\b/.test(s)],
  ['found', (s) => /\bwhat\b.*\b(?:find|found|see|saw|seen|spotted|marked)\b|\b(?:did|have|has|do|can) (?:you|it) (?:find|found|see|seen|spot|spotted)\b|\b(?:found|find|see|seen|spotted) anything\b|\banything (?:yet|so far|there|here)\b|\b(?:is|are) there (?:a|an|any)\b.*\bcameras?\b/.test(s)],
  ['check', (s) => /\b(?:check|scan|inspect|examine|test|look at) (?:out )?(?:the|this|that|these|those|my|a|an|it|under|behind|inside)\b/.test(s)
    && !/^(?:why|what|how|when|where|who|which)\b/.test(s) && !/\b(?:did|have) (?:you|i)\b/.test(s)
    && !/\b(?:check|scan) (?:the|this|that|my) (?:\w+ )?(?:room|place|house|hotel|wifi|wi fi|phone|time|weather|battery)\b/.test(s)],
];

export function intentOf(text: string): Intent | null {
  const s = plain(text);
  if (!s) return null;
  for (const [intent, is] of RULES) {
    if (!is(s)) continue;
    // "Don't stop", "don't check that": the opposite of what the rule takes it for
    return NOT.test(s) && intent !== 'why' ? null : intent;
  }
  return null;
}

/**
 * The recogniser gives what it heard, and other ways it may have been meant. The first one counts; the others only help when the
 * first is none of ours and they all agree. `text`: the words to show as what the user said.
 */
export function heard(text: string, others: readonly string[] = []): { intent: Intent | null; text: string } {
  const first = intentOf(text);
  if (first) return { intent: first, text };
  const more = others.map((t) => ({ intent: intentOf(t), text: t })).filter((x) => x.intent !== null);
  return more.length > 0 && more.every((x) => x.intent === more[0].intent) ? more[0] : { intent: null, text };
}

/** Recognisers leave out the capital and the question mark. */
export const spokenWords = (text: string): string => {
  const s = text.trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
};
