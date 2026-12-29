/**
 * #380 T1: project time is an integer count of ticks. A tick is 1/705,600,000 s
 * (a "flick"), which divides one frame of every common rate exactly, including
 * the NTSC rates 24000/1001, 30000/1001 and 60000/1001. Venue wall-clock time
 * and time zones are not part of playback state (see venue.ts).
 */
export const TICKS_PER_SECOND = 705_600_000;
/** Largest tick a score may use: safe integers end after ~147 days of project time. */
export const MAX_TICK = Math.floor(Number.MAX_SAFE_INTEGER / 2);

export interface FrameRate {
  /** Frames per `den` seconds: 24000/1001 is num 24000, den 1001. */
  num: number;
  den: number;
}
export type Rounding = "floor" | "ceil" | "nearest";

export function isTick(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) <= MAX_TICK;
}

/** Null when the rate is a positive rational with safe integer parts, else why not. */
export function frameRateProblem(rate: FrameRate): string | null {
  for (const [name, v] of [["numerator", rate.num], ["denominator", rate.den]] as const)
    if (!Number.isSafeInteger(v) || v <= 0 || v > 1_000_000) return `Frame rate ${name} must be a whole number from 1 to 1,000,000`;
  if (rate.num / rate.den > 1000) return "Frame rate must be at most 1000 frames per second";
  return null;
}

function divide(numerator: bigint, denominator: bigint, rounding: Rounding): bigint {
  const ZERO = BigInt(0), ONE = BigInt(1), TWO = BigInt(2);
  const q = numerator / denominator, r = numerator % denominator;
  if (r === ZERO) return q;
  if (rounding === "floor") return q;
  if (rounding === "ceil") return q + ONE;
  // Nearest, halves away from zero (inputs here are never negative).
  return r * TWO >= denominator ? q + ONE : q;
}

function checked(value: bigint): number {
  if (value < BigInt(0) || value > BigInt(MAX_TICK)) throw new RangeError("Outside the playable tick range");
  return Number(value);
}

function assertRate(rate: FrameRate) {
  const problem = frameRateProblem(rate);
  if (problem) throw new RangeError(problem);
}

/** The tick a frame starts on. Rounding matters only for rates that don't divide a tick exactly. */
export function framesToTicks(frame: number, rate: FrameRate, rounding: Rounding = "nearest"): number {
  assertRate(rate);
  if (!Number.isSafeInteger(frame) || frame < 0) throw new RangeError("Frame must be a whole number from 0");
  return checked(divide(BigInt(frame) * BigInt(rate.den) * BigInt(TICKS_PER_SECOND), BigInt(rate.num), rounding));
}

/** The frame containing a tick ("floor"), or the nearest frame boundary. */
export function ticksToFrames(tick: number, rate: FrameRate, rounding: Rounding = "floor"): number {
  assertRate(rate);
  if (!isTick(tick)) throw new RangeError("Tick must be a whole number in the playable range");
  return Number(divide(BigInt(tick) * BigInt(rate.num), BigInt(rate.den) * BigInt(TICKS_PER_SECOND), rounding));
}

/** The tick at the same frame number, and the same part of a frame, at another rate. `exact` is false when it was rounded to the nearest tick. */
export function rescaleTick(tick: number, from: FrameRate, to: FrameRate): { tick: number; exact: boolean } {
  assertRate(from); assertRate(to);
  if (!isTick(tick)) throw new RangeError("Tick must be a whole number in the playable range");
  const n = BigInt(tick) * BigInt(from.num) * BigInt(to.den), d = BigInt(from.den) * BigInt(to.num);
  return { tick: checked(divide(n, d, "nearest")), exact: n % d === BigInt(0) };
}

/** True when every frame boundary of this rate falls on a whole tick. */
export function exactRate(rate: FrameRate): boolean {
  assertRate(rate);
  return (BigInt(rate.den) * BigInt(TICKS_PER_SECOND)) % BigInt(rate.num) === BigInt(0);
}

/** Snap a tick to the nearest frame boundary of the rate. */
export function snapToFrame(tick: number, rate: FrameRate): number {
  return framesToTicks(ticksToFrames(tick, rate, "nearest"), rate, "nearest");
}

/** Wall-clock milliseconds (from a display loop) to ticks; display rate never reaches cue times. */
export function msToTicks(ms: number): number {
  if (!Number.isFinite(ms) || ms < 0) throw new RangeError("Elapsed time must be a finite, non-negative number");
  return Math.round(ms * (TICKS_PER_SECOND / 1000));
}

export function seconds(s: number): number {
  return msToTicks(s * 1000);
}
