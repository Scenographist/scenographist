import { formatLengthIn, type DisplayUnits } from "@shared/units";
export type { DisplayUnits };
/** Lengths are stored in metres; the architecture lens can show feet and inches. */
export function formatLength(value: number, units: DisplayUnits = "metric") {
  return formatLengthIn(value, units, 1);
}
