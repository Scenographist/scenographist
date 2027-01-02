import { useEffect, useState } from "react";
import type { Change, Score } from "@shared/playback/score";
import { setChange, type EditResult } from "@shared/playback/authoring";
import { rateLabel } from "@shared/playback/frame-rate";
import { framesToTicks, MAX_TICK, TICKS_PER_SECOND, ticksToFrames } from "@shared/playback/ticks";

const PRESETS = [1, 3, 5];
const inSeconds = (ticks: number) => String(Number((ticks / TICKS_PER_SECOND).toFixed(3)));

/** A change this control can describe: a ramp, or a jump at once (a fade of 0 s). A delayed or stepped jump keeps to its points. */
export const isFade = (change: Change) => change.curve === "linear" || (change.points.length === 1 && change.points[0].at === 0);

/** How long a light takes to reach its last level, in seconds. It is kept as whole frames, like the point fields, and says what was kept. */
export function FadeTime({ score, cueId, change, light, commit }: { score: Score; cueId: string; change: Change; light: string; commit: (r: EditResult, label: string) => boolean }) {
  const rate = score.frameRate, at = change.points[change.points.length - 1].at, shown = inSeconds(at);
  const [text, setText] = useState(shown);
  const [refused, setRefused] = useState("");
  useEffect(() => { setText(shown); setRefused(""); }, [shown]);
  const frames = ticksToFrames(at, rate), between = framesToTicks(frames, rate) !== at;
  const frameOf = (s: number) => Math.round((s * rate.num) / rate.den);
  const set = (s: number) => {
    setText(shown); // what is stored, until an edit is taken
    const frame = frameOf(s), before = change.points.length > 1 ? change.points[change.points.length - 2].at : -1;
    if (!(s >= 0)) return setRefused("Not changed: a fade time is a number of seconds, 0 or more.");
    if ((frame * rate.den * TICKS_PER_SECOND) / rate.num >= MAX_TICK) return setRefused("Not changed: that is longer than a score can hold.");
    const next = framesToTicks(frame, rate);
    if (next <= before) return setRefused(`Not changed: this fade has an earlier point at ${inSeconds(before)} s, and its end must come after that.`);
    setRefused("");
    if (next === at) return; // the same frame: no edit
    // Also at 0 it stays a ramp, which then changes at once: as a jump, a later frame edit would delay it instead of fading.
    const taken = setChange(score, cueId, { ...change, curve: "linear", points: [...change.points.slice(0, -1), { ...change.points[change.points.length - 1], at: next }] });
    if (!taken.ok) return setRefused(`Not changed: ${taken.error}`);
    commit(taken, "fade time");
  };
  const typed = () => { if (text !== shown) set(text.trim() ? Number(text) : NaN); };
  return (
    <fieldset className="space-y-2 border p-2"><legend>Fade time · {light}</legend>
      <div className="flex flex-wrap items-center gap-2">
        {PRESETS.map((s) => <button key={s} type="button" className="min-h-11 rounded border px-3 aria-pressed:border-primary" aria-pressed={at === framesToTicks(frameOf(s), rate)} onClick={() => set(s)}>{s} {s === 1 ? "second" : "seconds"}</button>)}
        <label>Seconds<input type="number" min={0} step="any" aria-label="Fade time (seconds)" className="ml-1 h-11 w-24 rounded border px-2" value={text} onChange={(e) => setText(e.target.value)}
          onBlur={typed} onKeyDown={(e) => { if (e.key === "Enter") typed(); }} /></label>
      </div>
      {/* Here and not in the panel's own message, which is out of sight above. */}
      {refused && <p role="alert" className="text-xs text-destructive" data-testid="fade-time-refused">{refused}</p>}
      <p role="status" className="text-xs text-muted-foreground" data-testid="fade-time-kept">
        {at === 0 ? "No fade: the light changes at once." : `${shown} s: ${between ? `between frames ${frames} and ${frames + 1}` : `${frames} ${frames === 1 ? "frame" : "frames"}`} at ${rateLabel(rate)} frames per second.`} A time you choose is rounded to a whole frame.{at > score.durationTicks && ` The score is ${inSeconds(score.durationTicks)} s long, so it ends before this fade does.`}
      </p>
    </fieldset>
  );
}
