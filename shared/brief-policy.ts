/**
 * The one length rule for a brief that asks for an assisted breakdown (#836).
 * The dashboard, the New scene sheet, their keyboard shortcuts and the server
 * all read it here. Free authoring (rows by hand, parsed sizes, an empty
 * scene) has no word minimum.
 */
export const MIN_BRIEF_WORDS = 12;

export function countWords(text: string): number {
  return (text.trim().match(/\S+/g) ?? []).length;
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
