/**
 * Rules for review links that only the owner can decide (#1267, #1315). Null
 * means undecided, and then links work as they did before: no end unless the
 * person sets one, and no limit on comments.
 */
export const reviewPolicy: {
  /** Hours a link works when its maker did not choose. */
  defaultHours: number | null;
  /** The longest a link may work. With one set, "no end" is no longer offered. */
  longestHours: number | null;
  commentsPerLink: number | null;
  commentsPerLinkPerDay: number | null;
} = { defaultHours: null, longestHours: null, commentsPerLink: null, commentsPerLinkPerDay: null };

/** Hours for a new link, null for no end, or "too-long". `chosen`: undefined when nothing was chosen, null for no end. */
export function linkHours(chosen: number | null | undefined, policy = reviewPolicy): number | null | "too-long" {
  const { defaultHours, longestHours } = policy;
  const hours = chosen === undefined ? defaultHours ?? longestHours : chosen;
  if (longestHours === null) return hours;
  // A default above the longest is a mistake in the settings: the shorter one counts.
  if (chosen === undefined) return Math.min(hours!, longestHours);
  return hours === null || hours > longestHours ? "too-long" : hours;
}
