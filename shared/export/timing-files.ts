/**
 * Cue timing and sound sources for a receiver (#543). Built from the frozen
 * scene a package writes from, never the live one.
 *
 * - timing/timing.json: the saved score and sound layout exactly as stored,
 *   plus each source's world position.
 * - timing/cue-sheet.csv and timing/sound-sources.csv: the same, to read.
 *
 * Recordings are named by ID and SHA-256 and are not copied. Nothing here
 * plays a cue in the receiving application.
 */
import type { Scene } from "../scene";
import { csv, id, sourceText, type Cell, type PackSource } from "../lens/experience/packs";
import { cueSheet } from "../playback/authoring";
import { scoreOf, type Score } from "../playback/score";
import { ticksToFrames, TICKS_PER_SECOND } from "../playback/ticks";
import { placeEmitters, soundLayoutOf, stemsOf, type PlacedEmitter, type SoundLayout } from "../sound/layout";

export const TIMING_FORMAT = "scenographist.package-timing/v1" as const;
export const TIMING_WRITER = "timing" as const;
export const TIMING_PATHS = { data: "timing/timing.json", cues: "timing/cue-sheet.csv", sound: "timing/sound-sources.csv" } as const;
const SAMPLE_RATE = 48_000;

/** What can be written: a score with cues, a layout with sources. Empty and unreadable values are null. */
export function timingOf(scene: Pick<Scene, "settings">): { score: Score | null; layout: SoundLayout | null } {
  const score = scoreOf(scene), sound = soundLayoutOf(scene);
  return {
    score: score.status === "ok" && score.score.cues.length ? score.score : null,
    layout: sound.state === "present" && sound.layout.emitters.length ? sound.layout : null,
  };
}
export const hasTiming = (scene: Pick<Scene, "settings">) => { const t = timingOf(scene); return !!(t.score || t.layout); };

export function timingPaths(scene: Pick<Scene, "settings">): string[] {
  const { score, layout } = timingOf(scene);
  return [...(score || layout ? [TIMING_PATHS.data] : []), ...(score ? [TIMING_PATHS.cues] : []), ...(layout ? [TIMING_PATHS.sound] : [])];
}

/** The 48 kHz sample a tick starts, or null when it falls between two. */
const sampleAt = (tick: number) => { const n = tick / (TICKS_PER_SECOND / SAMPLE_RATE); return Number.isInteger(n) ? n : null; };
const worldOf = (p: PlacedEmitter) => (p.state === "placed" ? p.position : null);

export const CUE_HEADER = ["Order", "Cue ID", "Cue", "Stop ID", "Trigger", "Timecode", "Frame", "Frames per second", "Time (s)", "Ticks (705600000 per second)", "Sample at 48 kHz", "Changes", "Source"];
export const SOUND_HEADER = ["Source ID", "Sound source", "Kind", "World X (m)", "World Y (m, up)", "World Z (m)", "Position", "Follows object ID", "Gain (dB)", "Muted", "Full level within (m)", "Constant beyond (m)", "Rolloff", "Recording ID", "Recording version", "Recording SHA-256", "Source"];

function cueRows(score: Score, source: PackSource): Cell[][] {
  const cues = new Map(score.cues.map((c) => [c.id, c])), { num, den } = score.frameRate;
  return cueSheet(score).map((r, i) => {
    const stop = cues.get(r.id)!.stopId;
    return [i + 1, id(r.id), r.label || null, stop ? id(stop) : null, r.trigger, r.timecode, ticksToFrames(r.ticks, score.frameRate), den === 1 ? num : `${num}/${den}`,
      r.ticks / TICKS_PER_SECOND, r.ticks, sampleAt(r.ticks), r.changes || null, sourceText(source)];
  });
}
function soundRows(scene: Pick<Scene, "objects">, layout: SoundLayout, source: PackSource): Cell[][] {
  const placed = placeEmitters(layout, scene.objects);
  return layout.emitters.flatMap((e, i) => {
    const at = worldOf(placed[i]), point = e.kind === "ambient" ? null : e;
    // One row for each recording: a scatter source has several.
    return stemsOf(e).map((stem) => [id(e.id), e.name, e.kind, at?.x ?? null, at?.y ?? null, at?.z ?? null,
      placed[i].state === "placed" ? "known" : placed[i].state === "ambient" ? "everywhere" : "unknown: the object it follows is not in this package",
      point?.anchorObjectId ? id(point.anchorObjectId) : null, e.gainDb, e.muted ? "yes" : "no",
      point?.distance.refDistanceM ?? null, point?.distance.maxDistanceM ?? null, point?.distance.rolloff ?? null,
      id(stem.assetId), stem.version, stem.sha256, sourceText(source)]);
  });
}

export interface TimingSource extends PackSource { sceneId: string; takeId: string | null }
export function writeTimingFile(path: string, scene: Scene, source: TimingSource): string {
  const { score, layout } = timingOf(scene);
  if (path === TIMING_PATHS.cues && score) return csv(CUE_HEADER, cueRows(score, source));
  if (path === TIMING_PATHS.sound && layout) return csv(SOUND_HEADER, soundRows(scene, layout, source));
  if (path === TIMING_PATHS.data && (score || layout))
    return JSON.stringify({
      format: TIMING_FORMAT,
      source: { sceneId: source.sceneId, takeId: source.takeId, sceneRevision: source.revision },
      ticksPerSecond: TICKS_PER_SECOND,
      frame: { units: "m", upAxis: "Y", handedness: "right" },
      score, sound: layout,
      worldPositions: layout ? placeEmitters(layout, scene.objects).map((p) => ({ emitterId: p.emitterId, state: p.state, position: worldOf(p) })) : [],
      notIncluded: ["recordings", "measured room acoustics", "playback in the receiving application"],
    }, null, 2) + "\n";
  throw new Error(`The timing writer does not write ${path}`);
}
