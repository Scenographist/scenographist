/**
 * Timebase (#392 ← T1 #380, Session 09). T1 landed on main in #397; the
 * shot recipe uses `shared/playback/ticks` directly. Earlier this file was a
 * local port of #397's published API; `timebase` tests still pin the values
 * the shot recipe relies on, so a change to T1's tick model shows up here.
 */
export const TIMEBASE_SOURCE = 'shared/playback/ticks.ts (T1, #397 merged)' as const;
export { TICKS_PER_SECOND, exactRate, frameRateProblem, framesToTicks, msToTicks, seconds, ticksToFrames, type FrameRate, type Rounding } from '../../shared/playback/ticks';
