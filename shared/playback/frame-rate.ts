/**
 * Changing a score's frame rate (#380). There are two things somebody can mean,
 * so the caller always says which: keep the times, or keep the frame numbers.
 * Neither ever moves a cue without saying so.
 */
import { cueTick, orderedCues, type EditResult } from "./authoring";
import { scoreSchema, type Cue, type Score } from "./score";
import { frameRateProblem, framesToTicks, rescaleTick, ticksToFrames, type FrameRate } from "./ticks";

export const FRAME_RATES: { label: string; rate: FrameRate }[] = [
  { label: "23.976", rate: { num: 24000, den: 1001 } }, { label: "24", rate: { num: 24, den: 1 } }, { label: "25", rate: { num: 25, den: 1 } },
  { label: "29.97 (non-drop)", rate: { num: 30000, den: 1001 } }, { label: "30", rate: { num: 30, den: 1 } }, { label: "48", rate: { num: 48, den: 1 } },
  { label: "50", rate: { num: 50, den: 1 } }, { label: "59.94 (non-drop)", rate: { num: 60000, den: 1001 } }, { label: "60", rate: { num: 60, den: 1 } },
];
export const sameRate = (a: FrameRate, b: FrameRate) => a.num * b.den === b.num * a.den;
export const rateLabel = (rate: FrameRate) => FRAME_RATES.find((r) => sameRate(r.rate, rate))?.label ?? `${rate.num}/${rate.den}`;

/** `times`: a cue at 2 s stays at 2 s. `frames`: a cue on frame 50 stays on frame 50, so everything runs faster or slower. */
export type Keep = "times" | "frames";
export interface RateChange {
  result: EditResult;
  /** Every place that starts between two frames at the new rate: what it is, and the frame before it. */
  between: { what: string; frame: number }[];
  /** How many places could not land on an exact tick and moved to the nearest one, by at most half a tick. */
  rounded: number;
}

const cueName = (cue: Cue) => cue.label ?? cue.id;

export function changeFrameRate(score: Score, rate: FrameRate, keep: Keep): RateChange {
  const refuse = (error: string): RateChange => ({ result: { ok: false, error, score }, between: [], rounded: 0 });
  const problem = frameRateProblem(rate);
  if (problem) return refuse(problem);
  let rounded = 0;
  const move = (tick: number) => {
    if (keep === "times") return tick;
    const next = rescaleTick(tick, score.frameRate, rate);
    if (!next.exact) rounded++;
    return next.tick;
  };
  let next: Score;
  try {
    next = {
      ...score, frameRate: { ...rate }, durationTicks: move(score.durationTicks), loop: score.loop && { start: move(score.loop.start), end: move(score.loop.end) },
      cues: score.cues.map((cue) => ({
        ...cue,
        trigger: cue.trigger.type === "zone-entry" ? { ...cue.trigger, after: move(cue.trigger.after) } : { ...cue.trigger, at: move(cue.trigger.at) },
        changes: cue.changes.map((change) => ({ ...change, points: change.points.map((p) => ({ ...p, at: move(p.at) })) })),
      })),
    };
  } catch { return refuse("The score would be longer than can be played"); }
  const parsed = scoreSchema.safeParse(next);
  if (!parsed.success) return refuse(parsed.error.issues[0].message);

  const between: RateChange["between"] = [];
  const look = (what: string, tick: number) => {
    const frame = ticksToFrames(tick, rate);
    if (framesToTicks(frame, rate) !== tick) between.push({ what, frame });
  };
  for (const cue of orderedCues(parsed.data)) {
    look(cueName(cue), cueTick(cue));
    for (const change of cue.changes) change.points.forEach((p, i) => look(`${cueName(cue)}, point ${i + 1}`, p.at));
  }
  if (parsed.data.loop) { look("Loop start", parsed.data.loop.start); look("Loop end", parsed.data.loop.end); }
  look("The end of the score", parsed.data.durationTicks);
  return { result: { ok: true, score: parsed.data }, between, rounded };
}
