import { formatLengthIn, type DisplayUnits } from "@shared/units";
export type { DisplayUnits };
/** Lengths are stored in metres; the architecture lens can show feet and inches. */
export function formatLength(value: number, units: DisplayUnits = "metric") {
  return formatLengthIn(value, units, 1);
}
/** Workshop lengths: stored in metres, shown in whole millimetres (0.1 mm when fractional). */
export function formatMillimetres(metres: number) {
  const mm = Math.round(metres * 10000) / 10;
  return `${Number.isInteger(mm) ? mm.toFixed(0) : mm.toFixed(1)} mm`;
}
