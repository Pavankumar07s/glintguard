// When each word of a spoken line appears (handoff docs/05-motion.md, "Moments that need exact timing"). Pure.

/** Seconds: how long one word takes to come in, and how long the line stays after its last word. */
export const WORD_IN = 0.22;
export const LINE_STAYS = 1.5;

/** `at` in seconds from the start of the line; `end` = the last word has been said. */
export function wordTimes(text: string): { words: { text: string; at: number }[]; end: number } {
  let t = 0.1;
  const words = text.split(/\s+/).filter(Boolean).map((w) => {
    const word = { text: w, at: t };
    t += 0.1 + Array.from(w).length * 0.046 + (/[.,?।]$/.test(w) ? 0.22 : 0);
    return word;
  });
  return { words, end: t };
}
