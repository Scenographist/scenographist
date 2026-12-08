/**
 * A local precheck run before any priced breakdown call. Only length blocks:
 * the place, element and scale checks are keyword hints and cannot recognise
 * every venue or object, so they inform the checklist without refusing a brief.
 */
export const MIN_BRIEF_WORDS = 12;

export function countWords(text: string): number {
  return (text.trim().match(/\S+/g) ?? []).length;
}

export interface BriefCheck {
  key: "length" | "setting" | "element" | "scale";
  ok: boolean;
  label: string;
  hint: string;
  blocking: boolean;
}

const settingPattern =
  /\b(INT|EXT)\.|\b(stage|theatre|theater|opera|hall|house|room|studio|soundstage|venue|street|square|church|warehouse|pavilion|lobby|corridor|bar|lounge|terrace|gallery|alley|market|bay|interior|exterior)\b/i;
const elementPattern =
  /\b(stage|platform|truss|proscenium|wall|door|doorway|stair|steps|ramp|table|chair|light|lamp|lantern|column|arch|screen|flat|curtain|drape|lift|pit|balcony|window|car|tree|counter|bench|crate|stall|plinth|portal|sofa|bed|desk)s?\b/i;
const scalePattern =
  /\d|\b(chorus|crowd|performers|dancers|actors|cast|people|audience|seats|metres|meters|wide|tall|high|deep)\b/i;

export function checkBrief(text: string): BriefCheck[] {
  const n = countWords(text);
  const plural = (count: number) => `${count} word${count === 1 ? "" : "s"}`;
  return [
    {
      key: "length",
      ok: n >= MIN_BRIEF_WORDS,
      label: "Length",
      hint: n >= MIN_BRIEF_WORDS ? plural(n) : `${plural(n)}; at least ${MIN_BRIEF_WORDS} are needed to find elements reliably`,
      blocking: true,
    },
    {
      key: "setting",
      ok: settingPattern.test(text),
      label: "Where it takes place",
      hint: "a scene heading such as INT. OPERA HOUSE, NIGHT, or a named venue or room",
      blocking: false,
    },
    {
      key: "element",
      ok: elementPattern.test(text),
      label: "Something physical to place",
      hint: "at least one set piece, prop or light, such as stepped platforms or a ring truss",
      blocking: false,
    },
    {
      key: "scale",
      ok: scalePattern.test(text),
      label: "A sense of scale",
      hint: "a size in metres, or who uses the space (a chorus, a cast of eight), recommended",
      blocking: false,
    },
  ];
}

/** True when the brief may be sent to the priced breakdown call. */
export function briefReady(text: string): boolean {
  return checkBrief(text).every((c) => c.ok || !c.blocking);
}

/** The items of a server "Brief is missing: a, b" error, or null. */
export function missingItems(message: string | null | undefined): string[] | null {
  const match = /^Brief is missing:\s*([\s\S]+)$/.exec(message?.trim() ?? "");
  if (!match) return null;
  const items = match[1].split(/,\s*/).map((s) => s.trim()).filter(Boolean);
  return items.length ? items : null;
}
