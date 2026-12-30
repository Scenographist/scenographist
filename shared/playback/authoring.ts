/**
 * #386 T2: pure authoring operations on a T1 score. Every edit returns a new
 * score or a refusal that keeps the last valid one; nothing edits a frozen take.
 */
import { compareCues, paramProblem, scoreSchema, type Change, type Cue, type Score, type TrackParam, type Trigger } from "./score";
import { framesToTicks, ticksToFrames, snapToFrame, isTick, type FrameRate } from "./ticks";

export type EditResult = { ok: true; score: Score } | { ok: false; error: string; score: Score };

function validated(previous: Score, next: Score): EditResult {
  const parsed = scoreSchema.safeParse(next);
  if (parsed.success) return { ok: true, score: parsed.data };
  const issue = parsed.error.issues[0];
  return { ok: false, error: issue.message, score: previous };
}

/** Frames per second as counted by timecode: 24000/1001 counts 24 (non-drop). */
export function nominalFps(rate: FrameRate) { return Math.ceil(rate.num / rate.den); }

/** HH:MM:SS:FF at the score's rate (non-drop frame). */
export function formatTimecode(tick: number, rate: FrameRate): string {
  const fps = nominalFps(rate), frame = ticksToFrames(tick, rate, "floor");
  const f = frame % fps, total = Math.floor(frame / fps);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(Math.floor(total / 3600))}:${pad(Math.floor(total / 60) % 60)}:${pad(total % 60)}:${pad(f)}`;
}

/** The tick of a timecode, or why it isn't one at this rate. */
export function parseTimecode(text: string, rate: FrameRate): { ok: true; tick: number } | { ok: false; error: string } {
  const m = /^(\d{1,3}):([0-5]\d):([0-5]\d)[:;](\d{2})$/.exec(text.trim());
  const fps = nominalFps(rate);
  if (!m) return { ok: false, error: `Use HH:MM:SS:FF, for example 00:00:20:00` };
  const [h, min, s, f] = m.slice(1).map(Number);
  if (f >= fps) return { ok: false, error: `Frames run from 00 to ${String(fps - 1).padStart(2, "0")} at this frame rate` };
  try { return { ok: true, tick: framesToTicks(((h * 60 + min) * 60 + s) * fps + f, rate) }; }
  catch { return { ok: false, error: "That time is outside the playable range" }; }
}

export function snapTick(tick: number, rate: FrameRate, snapping: boolean) { return snapping ? snapToFrame(tick, rate) : tick; }

/** Undo and redo over whole-score states; a new edit clears redo. */
export class EditHistory {
  private past: { score: Score; label: string }[] = [];
  private future: { score: Score; label: string }[] = [];
  constructor(public present: Score) {}
  apply(next: Score, label: string) { this.past.push({ score: this.present, label }); this.future = []; this.present = next; }
  get undoLabel() { return this.past.at(-1)?.label ?? null; }
  get redoLabel() { return this.future.at(-1)?.label ?? null; }
  undo() { const last = this.past.pop(); if (!last) return false; this.future.push({ score: this.present, label: last.label }); this.present = last.score; return true; }
  redo() { const next = this.future.pop(); if (!next) return false; this.past.push({ score: this.present, label: next.label }); this.present = next.score; return true; }
}

function unusedId(score: Score, base: string, taken: string[] = []) {
  const ids = new Set([...taken, ...score.cues.map((c) => c.id), ...score.tracks.map((t) => t.id)]);
  for (let n = 1; ; n++) if (!ids.has(`${base}-${n}`)) return `${base}-${n}`;
}
const safe = (s: string) => s.replace(/[^A-Za-z0-9._:/-]/g, "-");

/** Add a light fade at a stop: a manual cue held at `at` that fades the light to `level` over `frames`.
 * `taken`: ids of cues that are in the stored score and not in this one. */
export function addStopFade(score: Score, opts: { stopId: string; stopLabel?: string; lightId: string; at: number; level: number; frames: number; taken?: string[] }): EditResult {
  const trackId = `trk-${safe(opts.lightId)}-intensity`;
  const tracks = score.tracks.some((t) => t.id === trackId) ? score.tracks : [...score.tracks, { id: trackId, target: { kind: "light" as const, id: opts.lightId }, param: "intensity" as const, base: 0 }];
  const cue: Cue = { id: unusedId(score, `cue-${safe(opts.stopId)}`, opts.taken), label: opts.stopLabel ? `Fade at ${opts.stopLabel}` : undefined, order: 0, stopId: opts.stopId,
    trigger: { type: "manual", at: opts.at },
    changes: [{ trackId, curve: "linear", points: [{ at: framesToTicks(Math.max(0, opts.frames), score.frameRate) || 0, value: opts.level }] }] };
  if (cue.changes[0].points[0].at === 0) cue.changes[0].curve = "step";
  if (!isTick(opts.at) || opts.at > score.durationTicks) return { ok: false, error: "The cue must be within the score", score };
  return validated(score, { ...score, tracks, cues: [...score.cues, cue] });
}

/** What a cue does to one object: come into sight, go, or move by so many metres and degrees from where the scene puts it. */
export type ObjectAction = { do: "appear" } | { do: "disappear" } | { do: "move"; x: number; y: number; z: number; turn: number };
/**
 * Add a cue at a stop that changes one object when a visitor walks into the
 * stop's zone. Something that appears is out of sight before its first cue.
 */
export function addObjectCue(score: Score, opts: { stopId: string; zoneId: string; objectId: string; label?: string; after: number; frames: number; action: ObjectAction }): EditResult {
  const { action } = opts, wanted: [TrackParam, number, number][] = action.do === "move"
    ? ([["move-x", 0, action.x], ["move-y", 0, action.y], ["move-z", 0, action.z], ["turn", 0, action.turn]] as [TrackParam, number, number][])
      .filter(([param, , value]) => value !== 0 || score.tracks.some((t) => t.target.id === opts.objectId && t.param === param))
    : [["visible", action.do === "appear" ? 0 : 1, action.do === "appear" ? 1 : 0]];
  if (!wanted.length) return { ok: false, error: "Say how far it moves or turns", score };
  if (!isTick(opts.after) || opts.after > score.durationTicks) return { ok: false, error: "The cue must be within the score", score };
  const at = action.do === "move" ? framesToTicks(Math.max(0, opts.frames), score.frameRate) : 0, tracks = [...score.tracks], changes: Change[] = [];
  for (const [param, base, value] of wanted) {
    let track = tracks.find((t) => t.target.kind === "object" && t.target.id === opts.objectId && t.param === param);
    if (!track) tracks.push(track = { id: unusedId({ ...score, tracks }, `trk-${safe(opts.objectId)}-${param}`), target: { kind: "object", id: opts.objectId }, param, base });
    changes.push({ trackId: track.id, curve: at ? "linear" : "step", points: [{ at, value }] });
  }
  const cue: Cue = { id: unusedId(score, `cue-${safe(opts.stopId)}`), label: opts.label, order: 0, stopId: opts.stopId, trigger: { type: "zone-entry", zoneId: opts.zoneId, after: opts.after, rearm: "once" }, changes };
  return validated(score, { ...score, tracks, cues: [...score.cues, cue] });
}

function mapCue(score: Score, cueId: string, f: (c: Cue) => Cue): Score {
  return { ...score, cues: score.cues.map((c) => (c.id === cueId ? f(c) : c)) };
}
export function setTrigger(score: Score, cueId: string, trigger: Trigger): EditResult {
  return validated(score, mapCue(score, cueId, (c) => ({ ...c, trigger })));
}
export function retime(score: Score, cueId: string, at: number): EditResult {
  if (!isTick(at) || at > score.durationTicks) return { ok: false, error: "The cue must be within the score", score };
  return validated(score, mapCue(score, cueId, (c) => (c.trigger.type === "zone-entry" ? { ...c, trigger: { ...c.trigger, after: at } } : { ...c, trigger: { ...c.trigger, at } })));
}
export function setChange(score: Score, cueId: string, change: Change): EditResult {
  const param = score.tracks.find((t) => t.id === change.trackId)?.param ?? "level";
  if (["intensity", "gain", "level"].includes(param)) {
    if (change.points.some((p) => !Number.isFinite(p.value) || p.value < 0 || p.value > 1)) return { ok: false, error: "Levels run from 0 to 1", score };
  } else for (const p of change.points) {
    const problem = paramProblem(param, p.value);
    if (problem) return { ok: false, error: problem, score };
  }
  return validated(score, mapCue(score, cueId, (c) => ({ ...c, changes: c.changes.map((x) => (x.trackId === change.trackId ? change : x)) })));
}
export function setLoop(score: Score, loop: Score["loop"]): EditResult {
  return validated(score, { ...score, loop });
}

/** The tick a cue fires at when nothing else intervenes (zone cues: their earliest tick). */
export function cueTick(cue: Cue) { return cue.trigger.type === "zone-entry" ? cue.trigger.after : cue.trigger.at; }
export function orderedCues(score: Score): Cue[] {
  return [...score.cues].sort((a, b) => compareCues({ tick: cueTick(a), cue: a }, { tick: cueTick(b), cue: b }));
}
/** The last cue at or before the playhead, for keeping the cue list in step with playback. */
export function cueAtPlayhead(score: Score, tick: number): string | null {
  return orderedCues(score).filter((c) => cueTick(c) <= tick).at(-1)?.id ?? null;
}

export interface CueSheetRow { id: string; label: string; trigger: string; timecode: string; ticks: number; changes: string }
export function triggerText(t: Trigger) {
  return t.type === "time" ? "Time" : t.type === "manual" ? "Manual (Go)" : `Zone entry: ${t.zoneId}${t.rearm === "every-entry" ? ", every entry" : ""}`;
}
/** A cue sheet with stable IDs, triggers and exact times. */
export function cueSheet(score: Score): CueSheetRow[] {
  return orderedCues(score).map((c) => ({ id: c.id, label: c.label ?? "", trigger: triggerText(c.trigger), timecode: formatTimecode(cueTick(c), score.frameRate), ticks: cueTick(c),
    changes: c.changes.map((ch) => `${ch.trackId} ${ch.curve} ${ch.points.map((p) => `${formatTimecode(p.at, score.frameRate)}→${p.value}`).join(" ")}`).join("; ") }));
}

/** A review comment's place: a frozen take, a cue in it and a playback tick. */
export interface PlaybackPin { takeId: string; cueId: string | null; tick: number }
export type PinReopen =
  | { ok: true; takeId: string; tick: number; cueId: string | null; notice: string | null }
  | { ok: false; error: string };
/** Reopen a pin in its own take only: a missing cue falls back to the pinned tick, never to another take. */
export function reopenPin(pin: PlaybackPin, take: { id: string; score: Score } | null): PinReopen {
  if (!take || take.id !== pin.takeId) return { ok: false, error: `Take ${pin.takeId} is not available, so this comment's position cannot be shown` };
  const tick = Math.min(pin.tick, take.score.durationTicks);
  if (pin.cueId && !take.score.cues.some((c) => c.id === pin.cueId))
    return { ok: true, takeId: take.id, tick, cueId: null, notice: `Cue ${pin.cueId} is not in this take; showing the pinned time instead` };
  return { ok: true, takeId: take.id, tick, cueId: pin.cueId, notice: null };
}
