/**
 * #386: saving a rehearsal score through the scene ops API.
 *
 * A draft is bound to the scene, the revision it was loaded at, and the take
 * it came from. A save is one revision-checked `set scene setting` batch.
 * - **Refused revision:** the draft is rebased cue by cue onto the stored
 *   score. Edits to different cues merge. Two different edits to the same cue
 *   are refused, and the local draft is kept.
 * - **Lost acknowledgement:** reload; if the stored score already equals the
 *   draft, it counts as the same operation, so nothing is written twice.
 */
import type { SceneBatch } from "../scene";
import { canonicalJson, type Resolution } from "./targets";
import { PLAYBACK_SETTINGS_KEY, type Cue, type Score } from "./score";

export interface ScoreSource { sceneId: string; revision: number; takeId: string | null }
export interface ScoreDraft { source: ScoreSource; base: Score | null; score: Score }

export type BatchResult = { ok: true; batch: SceneBatch } | { ok: false; error: string };
/** The single revision-checked batch that stores `score` on the live scene the draft came from. */
export function scoreBatch(draft: ScoreDraft, liveSceneId: string): BatchResult {
  if (draft.source.takeId) return { ok: false, error: `Take ${draft.source.takeId} is frozen; its score cannot change. Edit the live scene instead.` };
  if (draft.source.sceneId !== liveSceneId) return { ok: false, error: "This score belongs to a different scene; reload the rehearsal panel" };
  return { ok: true, batch: { baseRevision: draft.source.revision, ops: [{ type: "set scene setting", key: PLAYBACK_SETTINGS_KEY, value: draft.score }] } };
}

const same = (a: unknown, b: unknown) => canonicalJson(a ?? null) === canonicalJson(b ?? null);

export type Merge = { ok: true; score: Score } | { ok: false; error: string; conflicts: string[] };
/** Three-way merge by stable ID: cues, tracks and the score's own fields. */
export function mergeScores(base: Score | null, mine: Score, theirs: Score | null): Merge {
  if (!theirs || same(base, theirs)) return { ok: true, score: mine };
  if (!base) return same(mine, theirs) ? { ok: true, score: mine } : { ok: false, error: "Another tab saved a score first. Your version is kept here as a draft; reload to see theirs, then reapply your change.", conflicts: ["score"] };
  const conflicts: string[] = [];
  const pick = <T>(label: string, b: T | undefined, m: T | undefined, t: T | undefined): T | undefined => {
    if (same(m, b)) return t;
    if (same(t, b) || same(m, t)) return m;
    conflicts.push(label);
    return m;
  };
  const byId = <T extends { id: string }>(kind: string, b: T[], m: T[], t: T[]) => {
    const mb = new Map(b.map((x) => [x.id, x])), mm = new Map(m.map((x) => [x.id, x])), mt = new Map(t.map((x) => [x.id, x]));
    const ids = [...t.map((x) => x.id), ...m.map((x) => x.id).filter((id) => !mt.has(id))];
    return ids.flatMap((id) => { const v = pick(`${kind} ${id}`, mb.get(id), mm.get(id), mt.get(id)); return v ? [v] : []; });
  };
  const merged: Score = {
    ...mine,
    frameRate: pick("frame rate", base.frameRate, mine.frameRate, theirs.frameRate)!,
    durationTicks: pick("duration", base.durationTicks, mine.durationTicks, theirs.durationTicks)!,
    loop: pick("loop", base.loop, mine.loop, theirs.loop) ?? null,
    tracks: byId("track", base.tracks, mine.tracks, theirs.tracks),
    cues: byId<Cue>("cue", base.cues, mine.cues, theirs.cues),
  };
  if (conflicts.length) return { ok: false, conflicts, error: `${conflicts.join(", ")} also changed in another tab. Your version is kept here as a draft; reload to see theirs, then reapply your change.` };
  return { ok: true, score: merged };
}

export interface ScoreIo {
  /** POST the batch; resolves to the new revision, or 409 when the base revision is stale. Throws when the response is lost. */
  save(batch: SceneBatch): Promise<{ status: 200; revision: number } | { status: 409 }>;
  /** The stored score and revision now. */
  load(): Promise<{ revision: number; score: Score | null }>;
}
export type SaveOutcome =
  | { ok: true; revision: number; score: Score; how: "saved" | "merged" | "already-saved" }
  | { ok: false; error: string; draft: ScoreDraft };

/** Save, then recover from a stale revision or a lost acknowledgement without duplicating or discarding work. */
export async function saveScore(io: ScoreIo, draft: ScoreDraft, liveSceneId: string): Promise<SaveOutcome> {
  const first = scoreBatch(draft, liveSceneId);
  if (!first.ok) return { ok: false, error: first.error, draft };
  try {
    const r = await io.save(first.batch);
    if (r.status === 200) return { ok: true, revision: r.revision, score: draft.score, how: "saved" };
  } catch { /* lost response: find out below whether it landed */ }
  const stored = await io.load();
  if (same(stored.score, draft.score)) return { ok: true, revision: stored.revision, score: draft.score, how: "already-saved" };
  const merged = mergeScores(draft.base, draft.score, stored.score);
  if (!merged.ok) return { ok: false, error: merged.error, draft };
  const rebased: ScoreDraft = { source: { ...draft.source, revision: stored.revision }, base: stored.score, score: merged.score };
  const again = scoreBatch(rebased, liveSceneId);
  if (!again.ok) return { ok: false, error: again.error, draft };
  const r = await io.save(again.batch);
  if (r.status === 200) return { ok: true, revision: r.revision, score: merged.score, how: "merged" };
  return { ok: false, error: "The scene changed again while saving. Your version is kept here as a draft; save again.", draft: rebased };
}

/** Cues that cannot play in this take (missing light, stop or media), disabled rather than guessed. */
export function disableDangling(score: Score, resolution: Resolution): { playable: Score; disabled: { cueId: string; reason: string }[] } {
  const badTracks = new Map(resolution.dangling.filter((d) => d.owner === "track").map((d) => [d.ownerId, d.target]));
  const badCues = new Map(resolution.dangling.filter((d) => d.owner === "cue").map((d) => [d.ownerId, d.target]));
  const disabled: { cueId: string; reason: string }[] = [];
  const cues = score.cues.filter((c) => {
    const t = badCues.get(c.id) ?? c.changes.map((ch) => badTracks.get(ch.trackId)).find(Boolean);
    if (t) disabled.push({ cueId: c.id, reason: `Missing ${t.kind} ${t.id} in this take` });
    return !t;
  });
  return { playable: { ...score, tracks: score.tracks.filter((t) => !badTracks.has(t.id)), cues }, disabled };
}
