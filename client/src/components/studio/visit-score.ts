/** The stored score as Guided plays it: from the list as captions, or by walking (#543, #1224). */
import type { Scene } from "@shared/scene";
import { cueTick, orderedCues } from "@shared/playback/authoring";
import { disableDangling } from "@shared/playback/persist";
import { PLAYBACK_SETTINGS_KEY, readScore, type Cue, type Score } from "@shared/playback/score";
import { resolveTargets, snapshotTargets, type ZoneShape } from "@shared/playback/targets";
import { TICKS_PER_SECOND } from "@shared/playback/ticks";

/** 00:42. Whole seconds, so the line does not flicker. */
export const minutes = (ticks: number) => {
  const s = Math.floor(ticks / TICKS_PER_SECOND);
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
};

const ROOM = "it waits for a visitor to enter a room";
/** `advice` holds only where the scene can be walked: in Studio, not on a review link. */
export interface Visit { score: Score; cues: Cue[]; zones: readonly ZoneShape[]; skipped: { id: string; why: string; advice?: string }[] }
/** What can be played on this scene, and why the rest cannot. Only somebody `walking` can enter a room. */
export function readVisit(scene: Pick<Scene, "settings" | "objects">, walking = false): Visit | null {
  const read = readScore(scene.settings[PLAYBACK_SETTINGS_KEY]);
  if (read.status !== "ok") return null;
  const { targets, zones } = snapshotTargets(scene as Scene);
  const split = disableDangling(read.score, resolveTargets(read.score, { takeId: "live", digest: "", targets, assetDigests: {}, zones, source: "double" }));
  const skipped: Visit["skipped"] = split.disabled.map((d) => ({ id: d.cueId, why: "something it uses is missing" }));
  const cues = orderedCues(split.playable).filter((cue) => {
    const why = cue.trigger.type === "zone-entry" && !walking ? ROOM
      // The engine plays up to the end, not onto it.
      : cueTick(cue) >= split.playable.durationTicks ? "it comes at or after the end" : null;
    if (why) skipped.push({ id: cue.id, why, ...(why === ROOM && { advice: "walk the scene to play it" }) });
    return !why;
  });
  return { score: { ...split.playable, cues }, cues, zones, skipped };
}
