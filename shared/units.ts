// Display-unit conversion. Stored values are always metres; this only
// formats them. client/src/lib/units.ts calls it.
export type DisplayUnits = "metric" | "imperial";
const METRES_PER_INCH = 0.0254;
/**
 * Feet and inches to the nearest 1/8 inch, e.g. 1 m → 3' 3 3/8".
 */
export function feetInches(metres: number, denominator = 8) {
  const sign = metres < 0 ? "-" : "";
  const eighths = Math.round((Math.abs(metres) / METRES_PER_INCH) * denominator);
  const feet = Math.floor(eighths / (12 * denominator));
  const rest = eighths - feet * 12 * denominator;
  const inches = Math.floor(rest / denominator);
  let num = rest - inches * denominator,
    den = denominator;
  while (num && num % 2 === 0 && den % 2 === 0) {
    num /= 2;
    den /= 2;
  }
  return `${sign}${feet}' ${inches}${num ? ` ${num}/${den}` : ""}"`;
}
export function formatLengthIn(value: number, units: DisplayUnits = "metric", digits = 1) {
  return units === "imperial" ? feetInches(value) : `${value.toFixed(digits)} m`;
}
/** Areas are always reported in square metres; imperial adds square feet. */
export function formatArea(value: number, units: DisplayUnits = "metric") {
  const m2 = `${value.toFixed(2)} m²`;
  return units === "imperial" ? `${m2} (${(value / (METRES_PER_INCH * 12) ** 2).toFixed(1)} ft²)` : m2;
}
