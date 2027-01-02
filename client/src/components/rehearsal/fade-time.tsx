import { useEffect, useState } from "react";
import type { Change, Score } from "@shared/playback/score";
import { setChange, type EditResult } from "@shared/playback/authoring";
import { rateLabel } from "@shared/playback/frame-rate";
import { framesToTicks, TICKS_PER_SECOND, ticksToFrames } from "@shared/playback/ticks";

const PRESETS = [1, 3, 5];
const inSeconds = (ticks: number) => String(Number((ticks / TICKS_PER_SECOND).toFixed(3)));

/** A change this control can describe: a ramp, or a jump at once (a fade of 0 s). A delayed or stepped jump keeps to its points. */
export const isFade = (change: Change) => change.curve === "linear" || (change.points.length === 1 && change.points[0].at === 0);

/** How long a light takes to reach its last level, in seconds. It is kept as whole frames, like the point fields, and says what was kept. */
export function FadeTime({ score, cueId, change, light, commit }: { score: Score; cueId: string; change: Change; light: string; commit: (r: EditResult, label: string, focus?: HTMLElement | null) => boolean }) {
  const rate = score.frameRate, at = change.points[change.points.length - 1].at, shown = inSeconds(at);
  const [text, setText] = useState(shown);
  useEffect(() => setText(shown), [shown]);
  const frames = ticksToFrames(at, rate), between = framesToTicks(frames, rate) !== at;
  const frameOf = (s: number) => Math.round((s * rate.num) / rate.den);
  const set = (s: number, el: HTMLElement) => {
    setText(shown); // what is stored, until an edit is taken
    const most = score.durationTicks / TICKS_PER_SECOND;
    if (!(s >= 0 && s <= most)) { commit({ ok: false, error: `A fade time is a number of seconds from 0 to ${inSeconds(score.durationTicks)}, the length of the score`, score }, "fade time", el); return; }
    const next = framesToTicks(frameOf(s), rate);
    if (next === at) return; // the same frame: no edit
    commit(setChange(score, cueId, { ...change, curve: next ? "linear" : "step", points: [...change.points.slice(0, -1), { ...change.points[change.points.length - 1], at: next }] }), "fade time", el);
  };
  const typed = (el: HTMLInputElement) => { if (text !== shown) set(text.trim() ? Number(text) : NaN, el); };
  return (
    <fieldset className="space-y-2 border p-2"><legend>Fade time · {light}</legend>
      <div className="flex flex-wrap items-center gap-2">
        {PRESETS.map((s) => <button key={s} type="button" className="min-h-11 rounded border px-3 aria-pressed:border-primary" aria-pressed={at === framesToTicks(frameOf(s), rate)} onClick={(e) => set(s, e.currentTarget)}>{s} {s === 1 ? "second" : "seconds"}</button>)}
        <label>Seconds<input type="number" min={0} step="any" aria-label="Fade time (seconds)" className="ml-1 h-11 w-24 rounded border px-2" value={text} onChange={(e) => setText(e.target.value)}
          onBlur={(e) => typed(e.currentTarget)} onKeyDown={(e) => { if (e.key === "Enter") typed(e.currentTarget); }} /></label>
      </div>
      <p role="status" className="text-xs text-muted-foreground" data-testid="fade-time-kept">
        {at === 0 ? "No fade: the light changes at once." : `${shown} s: ${between ? `between frames ${frames} and ${frames + 1}` : `${frames} ${frames === 1 ? "frame" : "frames"}`} at ${rateLabel(rate)} frames per second.`} A time you choose is rounded to a whole frame.
      </p>
    </fieldset>
  );
}
