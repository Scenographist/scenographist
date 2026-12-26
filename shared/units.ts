// Display-unit conversion. Stored values are always metres; this only
// formats them. client/src/lib/units.ts calls it.
export type DisplayUnits = "metric" | "imperial";
export const METRES_PER_INCH = 0.0254;
export const METRES_PER_FOOT = 0.3048;
/** Shared by browser readouts and server drawings; legacy scene preference. */
export function displayUnitsFor(scene: { settings: Record<string, unknown> }): DisplayUnits {
  return (scene.settings['lens-arch'] as { units?: unknown } | undefined)?.units === 'imperial' ? 'imperial' : 'metric';
}
const decimal = (value: number, digits: number) => {
  const rounded = Number(value.toFixed(digits));
  // Do not turn very small nonzero quantities into zero or print negative zero.
  return rounded === 0 && value !== 0 ? Number(value.toPrecision(4)).toString() : (Object.is(rounded, -0) ? 0 : rounded).toFixed(digits);
};
/**
 * Feet and inches to the nearest 1/8 inch, e.g. 1 m → 3' 3 3/8".
 */
export function feetInches(metres: number, denominator = 8) {
  if (!Number.isFinite(metres)) return '—';
  if (!Number.isSafeInteger(denominator) || denominator < 1 || denominator > 1024) throw new RangeError('Invalid inch precision');
  const eighths = Math.round((Math.abs(metres) / METRES_PER_INCH) * denominator);
  if (!Number.isSafeInteger(eighths)) return `${metres / METRES_PER_FOOT} ft`;
  if (!eighths && metres !== 0) return `${decimal(metres / METRES_PER_INCH, 4)} in`;
  const sign = metres < 0 && eighths > 0 ? "-" : "";
  const feet = Math.floor(eighths / (12 * denominator));
  const rest = eighths - feet * 12 * denominator;
  const inches = Math.floor(rest / denominator);
  let num = rest - inches * denominator,
    den = denominator;
  const gcd = (a: number, b: number): number => b ? gcd(b, a % b) : a;
  if (num) { const g = gcd(num, den); num /= g; den /= g; }
  return `${sign}${feet}' ${inches}${num ? ` ${num}/${den}` : ""}"`;
}
export function formatLengthIn(value: number, units: DisplayUnits = "metric", digits = 1) {
  if (!Number.isFinite(value)) return '—';
  return units === "imperial" ? feetInches(value) : value !== 0 && Math.abs(value) < 0.1 ? `${decimal(value * 1000, 2)} mm` : `${decimal(value, digits)} m`;
}
/** Canonical quantities: metres, square metres and cubic metres, respectively. */
export function formatArea(value: number, units: DisplayUnits = "metric") {
  return Number.isFinite(value) ? units === 'imperial' ? `${decimal(value / METRES_PER_FOOT ** 2, 2)} ft²` : `${decimal(value, 2)} m²` : '—';
}
export function formatVolume(value: number, units: DisplayUnits = 'metric') {
  return Number.isFinite(value) ? units === 'imperial' ? `${decimal(value / METRES_PER_FOOT ** 3, 2)} ft³` : `${decimal(value, 2)} m³` : '—';
}
export const millimetres = (metres: number) => Math.round(metres * 10000) / 10;
export function formatWorkshopLength(value: number, units: DisplayUnits = 'metric') {
  if (!Number.isFinite(value)) return '—';
  const mm = millimetres(value);
  if (!Number.isFinite(mm)) return formatLengthIn(value, units, 3);
  return units === 'imperial' ? feetInches(value, 64) : `${mm === 0 && value !== 0 ? decimal(value * 1000, 4) : mm} mm`;
}
/** Half a picometre: a difference this small is arithmetic residue, not an edit. */
export const LENGTH_NOISE_M = 5e-13;
/** A signed coordinate whose distance from zero is only arithmetic residue
 * reads as zero. Never use it for a size: a stored size is not zero. */
export const settleLength = (metres: number) => Math.abs(metres) < LENGTH_NOISE_M ? 0 : metres;
/** The number to show in a field: the nearest 1e-9 step when the value is only
 * `noise` away from it, otherwise 15 significant digits. So
 * 2.9999999999999996 reads 3, and 1/3 keeps its digits. Display only. */
export function readableNumber(value: number, noise = LENGTH_NOISE_M) {
  const near = Number(value.toFixed(9));
  return near !== 0 && Math.abs(near - value) <= noise ? near : Number(value.toPrecision(15));
}
/** Editable values retain decimal precision. Display fractions are never
 * parsed back implicitly. At very large magnitudes use explicit metres. */
export function lengthInput(value: number, units: DisplayUnits = 'metric') {
  if (units === 'metric') return String(readableNumber(value));
  // Settle whole and decimal inches first, so 3 ft never reads as 2' 12".
  const total = Math.abs(value) / METRES_PER_INCH, near = Number(total.toFixed(9));
  const settled = near !== 0 && Math.abs(near - total) <= LENGTH_NOISE_M / METRES_PER_INCH;
  const feet = Math.floor(settled ? near / 12 : Math.abs(value) / METRES_PER_FOOT);
  if (!Number.isSafeInteger(feet)) return `${value} m`;
  const inches = settled ? Number((near - feet * 12).toFixed(9)) : (Math.abs(value) - feet * METRES_PER_FOOT) / METRES_PER_INCH;
  return `${value < 0 ? '-' : ''}${feet}' ${Number(inches.toPrecision(15))}"`;
}
/** Decimal/scientific or fractional lengths, including 5' 6 1/2", -2 ft,
 * and 1 m 25 cm. A leading sign applies to the entire quantity. Bare numbers
 * mean metres in metric fields and feet in imperial fields. No expressions. */
export function parseLength(input: string, units: DisplayUnits = 'metric'): number | null {
  if (input.length > 200) return null;
  let text = input.trim().toLowerCase().replace(/[′’]/g, "'").replace(/[″“”]/g, '"').replace(/−/g, '-');
  const fractions: Record<string, string> = { '½':'1/2', '¼':'1/4', '¾':'3/4', '⅛':'1/8', '⅜':'3/8', '⅝':'5/8', '⅞':'7/8' };
  text = text.replace(/[½¼¾⅛⅜⅝⅞]/g, c => ` ${fractions[c]}`).trim();
  const sign = text.startsWith('-') ? -1 : 1;
  text = text.replace(/^[+-]\s*/, '').replace(/('\s*)-(?=\s*\d)/g, '$1');
  if (!text) return null;
  const number = '(?:\\d+\\s+\\d+\\/\\d+|\\d+\\/\\d+|(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:e[+-]?\\d+)?)';
  const term = new RegExp(`^(${number})\\s*(mm|cm|metres?|meters?|m|feet|foot|ft|inches|inch|in|'|")?`);
  const factors: Record<string, number> = { mm:.001, cm:.01, m:1, metre:1, metres:1, meter:1, meters:1, feet:METRES_PER_FOOT, foot:METRES_PER_FOOT, ft:METRES_PER_FOOT, "'":METRES_PER_FOOT, inches:METRES_PER_INCH, inch:METRES_PER_INCH, in:METRES_PER_INCH, '"':METRES_PER_INCH };
  let total = 0, count = 0;
  while (text) {
    const match = term.exec(text);
    if (!match || (!match[2] && (count || text.slice(match[0].length).trim()))) return null;
    const parts = match[1].split(/\s+/), fraction = parts.at(-1)!;
    const [n, d] = fraction.split('/').map(Number);
    const value = fraction.includes('/') ? (parts.length === 2 ? Number(parts[0]) : 0) + n / d : Number(fraction);
    if (fraction.includes('/') && (!d || (parts.length === 2 && n >= d))) return null;
    total += value * (match[2] ? factors[match[2]] : units === 'metric' ? 1 : METRES_PER_FOOT);
    count++; text = text.slice(match[0].length).trim();
  }
  return Number.isFinite(total) ? (total === 0 ? 0 : sign * total) : null;
}
