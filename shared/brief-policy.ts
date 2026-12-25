/**
 * The one length rule for a brief that asks for an assisted breakdown (#836).
 * The dashboard, the New scene sheet, their keyboard shortcuts and the server
 * all read it here. Free authoring (rows by hand, parsed sizes, an empty
 * scene) has no word minimum.
 */
export const MIN_BRIEF_WORDS = 12;

/** Scripts written without spaces, and roughly how many characters make a word. A fixed
 * estimate, so the browser and the server always agree (Intl.Segmenter differs by version). */
const UNSPACED = [
  [new RegExp("[\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}]+", "gu"), 2],
  [new RegExp("[\\p{Script=Thai}\\p{Script=Lao}\\p{Script=Khmer}\\p{Script=Myanmar}]+", "gu"), 4],
] as const;

export function countWords(text: string): number {
  let rest = text, words = 0;
  for (const [script, perWord] of UNSPACED)
    rest = rest.replace(script, run => { words += Math.ceil(Array.from(run).length / perWord); return " "; });
  // What is left between two such runs counts only if it holds a letter or a digit, not "，".
  const spaced = rest === text ? /\S+/g : new RegExp("\\S*[\\p{L}\\p{N}]\\S*", "gu");
  return words + (rest.match(spaced) ?? []).length;
}

export const briefLongEnough = (text: string) => countWords(text) >= MIN_BRIEF_WORDS;

/** Why a brief is refused, or null when it is long enough. */
export function briefLengthRefusal(text: string): string | null {
  const words = countWords(text);
  return words >= MIN_BRIEF_WORDS ? null : `Too short to break down: ${words} word${words === 1 ? "" : "s"}, and at least ${MIN_BRIEF_WORDS} are needed.`;
}

/** The scene sizes the creation forms accept, in metres. The scene schema caps at the same maximum. */
export const MIN_SCENE_SIZE = 0.1;
export const MAX_SCENE_SIZE = 10000;
