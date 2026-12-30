import { useEffect, type MutableRefObject } from "react";
import type { Playback } from "@shared/playback/engine";
import { msToTicks } from "@shared/playback/ticks";

export interface Clock { now(): number; request(cb: () => void): number; cancel(id: number): void }
export const browserClock: Clock = { now: () => performance.now(), request: (cb) => requestAnimationFrame(cb), cancel: (id) => cancelAnimationFrame(id) };
const MAX_DISPLAY_GAP_MS = 1000;

/**
 * Moves one transport forward with one clock while it plays. A hidden page, a
 * page that is left and a gap in frames pause it, so it never jumps ahead.
 */
export function useTransportClock({ playback, playing, clock, onAdvance, onSuspend }: {
  playback: MutableRefObject<Pick<Playback, "playing" | "events" | "apply" | "advance">>; playing: boolean; clock: Clock;
  /** After each step, with how many events there were before it. */
  onAdvance: (previousEvents: number) => void;
  onSuspend: () => void;
}) {
  useEffect(() => {
    if (!playing) return;
    const start = clock.now();
    let last = start, consumed = 0, id = 0;
    const suspend = () => {
      if (!playback.current.playing) return;
      playback.current.apply({ kind: "pause" });
      clock.cancel(id);
      onSuspend();
    };
    const visibility = () => { if (document.visibilityState === "hidden") suspend(); };
    const frame = () => {
      if (!playback.current.playing) return;
      const now = clock.now();
      if (!Number.isFinite(now) || !Number.isFinite(last) || now < last || now - last > MAX_DISPLAY_GAP_MS || document.visibilityState === "hidden") {
        suspend();
        return;
      }
      // Convert the absolute elapsed position once. Subtracting two rounded
      // positions preserves sub-tick residue across irregular display frames.
      const elapsed = msToTicks(now - start);
      const previousEvents = playback.current.events.length;
      playback.current.advance(elapsed - consumed);
      consumed = elapsed;
      last = now;
      onAdvance(previousEvents);
      if (playback.current.playing) id = clock.request(frame);
    };
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", suspend);
    id = clock.request(frame);
    visibility();
    return () => {
      clock.cancel(id);
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", suspend);
    };
  }, [playing, clock]);
}
