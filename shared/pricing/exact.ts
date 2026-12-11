/**
 * Exact money arithmetic for the rate catalog (#361). Values are rationals of
 * BigInts, so a published provider rate such as $0.351 per million tokens and
 * the retail rule cost ÷ 0.75 never pass through binary floating point. Only
 * the final, customer-visible amount is rounded, once, at a declared scale.
 * There was no exact decimal or rational support in the repository to reuse.
 */
export interface Exact {
  readonly n: bigint;
  readonly d: bigint; // always > 0, and gcd(n, d) = 1
}

/** 10^k without bigint literals or ** (the shared tsconfig targets below ES2020). */
function pow10(k: number): bigint {
  let out = BigInt(1);
  const ten = BigInt(10);
  for (let i = 0; i < k; i += 1) out *= ten;
  return out;
}

const abs = (x: bigint) => (x < BigInt(0) ? -x : x);
function gcd(a: bigint, b: bigint): bigint {
  a = abs(a);
  b = abs(b);
  while (b) [a, b] = [b, a % b];
  return a || BigInt(1);
}

export function exact(n: bigint, d: bigint = BigInt(1)): Exact {
  if (d === BigInt(0)) throw new RangeError("Division by zero");
  if (d < BigInt(0)) {
    n = -n;
    d = -d;
  }
  const g = gcd(n, d);
  return Object.freeze({ n: n / g, d: d / g });
}

export const ZERO = exact(BigInt(0));

const DECIMAL = /^(-)?(\d+)(?:\.(\d+))?$/;

/** Parses a plain decimal string ("0.351", "12", "-0.5"). No exponents, no floats. */
export function parseDecimal(text: string): Exact {
  const m = DECIMAL.exec(text.trim());
  if (!m) throw new RangeError(`Not a decimal amount: ${JSON.stringify(text)}`);
  const frac = m[3] ?? "";
  const n = BigInt(m[2] + frac) * (m[1] ? -BigInt(1) : BigInt(1));
  return exact(n, pow10(frac.length));
}

/** Whole numbers only: usage quantities are counted, never measured as floats. */
export function fromInteger(value: number | bigint): Exact {
  if (typeof value === "number" && !Number.isSafeInteger(value))
    throw new RangeError(`Not a safe integer quantity: ${value}`);
  return exact(BigInt(value));
}

export const add = (a: Exact, b: Exact) => exact(a.n * b.d + b.n * a.d, a.d * b.d);
export const sub = (a: Exact, b: Exact) => exact(a.n * b.d - b.n * a.d, a.d * b.d);
export const mul = (a: Exact, b: Exact) => exact(a.n * b.n, a.d * b.d);
export const div = (a: Exact, b: Exact) => exact(a.n * b.d, a.d * b.n);
export const sum = (values: readonly Exact[]) => values.reduce(add, ZERO);
export const cmp = (a: Exact, b: Exact) => {
  const l = a.n * b.d, r = b.n * a.d;
  return l < r ? -1 : l > r ? 1 : 0;
};
export const eq = (a: Exact, b: Exact) => a.n === b.n && a.d === b.d;
export const isNegative = (a: Exact) => a.n < BigInt(0);
export const isZero = (a: Exact) => a.n === BigInt(0);

export type Rounding = "half-up" | "up" | "down";

/** Rounds to `scale` decimal places (away from zero for half-up and up). */
export function round(a: Exact, scale: number, mode: Rounding = "half-up"): Exact {
  const unit = pow10(scale);
  const scaled = a.n * unit;
  const q = scaled / a.d, r = abs(scaled % a.d);
  const sign = a.n < BigInt(0) ? -BigInt(1) : BigInt(1);
  let units = q;
  if (r !== BigInt(0)) {
    if (mode === "up" || (mode === "half-up" && BigInt(2) * r >= a.d)) units = q + sign;
  }
  return exact(units, unit);
}

/**
 * Plain decimal text. Exact when the value terminates within `maxScale`
 * places; otherwise throws, so a repeating fraction is never shown truncated.
 */
export function toDecimal(a: Exact, maxScale = 18): string {
  for (let scale = 0; scale <= maxScale; scale += 1) {
    const unit = pow10(scale);
    if ((a.n * unit) % a.d === BigInt(0)) return fixed(exact((a.n * unit) / a.d, BigInt(1)), scale);
  }
  throw new RangeError(`Not a terminating decimal within ${maxScale} places: ${a.n}/${a.d}`);
}

/** Decimal text at exactly `scale` places, after rounding with `mode`. */
export function toFixed(a: Exact, scale: number, mode: Rounding = "half-up"): string {
  const r = round(a, scale, mode);
  const unit = pow10(scale);
  return fixed(exact((r.n * unit) / r.d), scale);
}

function fixed(units: Exact, scale: number): string {
  const negative = units.n < BigInt(0);
  const digits = abs(units.n).toString().padStart(scale + 1, "0");
  const whole = digits.slice(0, digits.length - scale), frac = digits.slice(digits.length - scale);
  return `${negative ? "-" : ""}${whole}${scale ? `.${frac}` : ""}`;
}

/**
 * Lossless text for storage and transport: a plain decimal when the value
 * terminates within 24 places, otherwise "n/d". Retail is cost × 4 ⁄ 3, so a
 * cost that is not a multiple of 3 in its last place repeats (e.g. 8/15).
 */
export function toExactString(a: Exact): string {
  try {
    return toDecimal(a, 24);
  } catch {
    return `${a.n}/${a.d}`;
  }
}

/** Reads toExactString's output back. */
export function parseExact(text: string): Exact {
  const m = /^(-?\d+)\/(\d+)$/.exec(text.trim());
  return m ? exact(BigInt(m[1]), BigInt(m[2])) : parseDecimal(text);
}
