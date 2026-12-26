/**
 * #543: what a plan says about cues and sound. Packages list both in timing/,
 * without the recordings. One made before that, or an engine package with no
 * target, carries neither, and says so when the scene has either. A stored value this build
 * cannot read is named too: "cannot be read" must never look like "has none".
 */
import type { Scene } from "../scene";
import { placeEmitters } from "../sound/layout";
import { scoreOf } from "../playback/score";
import { soundLayoutOf } from "../sound/layout";

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** `carried`: this package writes timing/ (shared/export/timing-files.ts). */
export function timedOmissions(scene: Pick<Scene, "settings"> & Partial<Pick<Scene, "objects">>, carried = false): string[] {
  const score = scoreOf(scene), sound = soundLayoutOf(scene), left: string[] = [], out: string[] = [];
  if (score.status === "ok" && score.score.cues.length) left.push(count(score.score.cues.length, "cue"));
  if (sound.state === "present" && sound.layout.emitters.length) left.push(count(sound.layout.emitters.length, "sound source"));
  if (carried) {
    if (left.length) out.push(`${left.join(" and ")} from this scene ${left.length === 1 && left[0].startsWith("1 ") ? "is" : "are"} listed in timing/ for someone to set up again. The other files do not play them.`);
    if (sound.state === "present" && sound.layout.emitters.length) {
      out.push("Sound recordings are not in this package. timing/sound-sources.csv names each one by ID and SHA-256.");
      const lost = placeEmitters(sound.layout, scene.objects ?? []).filter((p) => p.state === "anchor_missing").length;
      if (lost) out.push(`${count(lost, "sound source")} ${lost === 1 ? "follows an object" : "follow objects"} not in this package, so ${lost === 1 ? "its position is" : "their positions are"} left blank.`);
    }
  } else if (left.length)
    out.push(`${left.join(" and ")} from this scene ${left.length === 1 && left[0].startsWith("1 ") ? "is" : "are"} not in this package. Send cue timing and sound separately.`);
  if (score.status === "unsupported" || score.status === "invalid")
    out.push("This scene's cues cannot be read here and are not in this package.");
  if (sound.state === "invalid") out.push("This scene's sound layout cannot be read here and is not in this package.");
  return out;
}
