/**
 * Timebase port (#392 ← T1 #380, Session 09).
 *
 * T1 is open as PR #397 (`shared/playback/ticks.ts`), not merged. These
 * functions follow its published API (705,600,000 ticks per second, rational
 * frame rates, BigInt conversion with explicit rounding) so the shot recipe
 * can be tested now. They define nothing new. Once #397 merges, re-export
 * from `shared/playback/ticks` and delete this body; `timebase.test` pins the
 * values that must agree.
 */
export const TIMEBASE_SOURCE = 'local port of #397 shared/playback/ticks.ts (unmerged)' as const;
export const TICKS_PER_SECOND = 705_600_000;
export interface FrameRate { num: number; den: number }
export type Rounding = 'floor' | 'ceil' | 'nearest';

function divide(n: bigint, d: bigint, rounding: Rounding) {
  const q = n / d, r = n % d;
  if (r === 0n || rounding === 'floor') return q;
  if (rounding === 'ceil') return q + 1n;
  return r * 2n >= d ? q + 1n : q;
}
export function frameRateProblem(rate: FrameRate): string | null {
  for (const [name, v] of [['numerator', rate.num], ['denominator', rate.den]] as const)
    if (!Number.isSafeInteger(v) || v <= 0 || v > 1_000_000) return `Frame rate ${name} must be a whole number from 1 to 1,000,000`;
  if (rate.num / rate.den > 1000) return 'Frame rate must be at most 1000 frames per second';
  return null;
}
const assertRate = (rate: FrameRate) => { const p = frameRateProblem(rate); if (p) throw new RangeError(p); };
export function framesToTicks(frame: number, rate: FrameRate, rounding: Rounding = 'nearest'): number {
  assertRate(rate);
  if (!Number.isSafeInteger(frame) || frame < 0) throw new RangeError('Frame must be a whole number from 0');
  return Number(divide(BigInt(frame) * BigInt(rate.den) * BigInt(TICKS_PER_SECOND), BigInt(rate.num), rounding));
}
export function ticksToFrames(tick: number, rate: FrameRate, rounding: Rounding = 'floor'): number {
  assertRate(rate);
  return Number(divide(BigInt(tick) * BigInt(rate.num), BigInt(rate.den) * BigInt(TICKS_PER_SECOND), rounding));
}
export function exactRate(rate: FrameRate): boolean { assertRate(rate); return (BigInt(rate.den) * BigInt(TICKS_PER_SECOND)) % BigInt(rate.num) === 0n; }
export const msToTicks = (ms: number) => { if (!Number.isFinite(ms) || ms < 0) throw new RangeError('Elapsed time must be finite and non-negative'); return Math.round(ms * (TICKS_PER_SECOND / 1000)); };
export const seconds = (s: number) => msToTicks(s * 1000);
