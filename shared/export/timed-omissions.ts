/**
 * #543: no handoff package writes the playback score or the sound layout, so
 * every plan says so when the scene has either. A stored value this build
 * cannot read is named too: "cannot be read" must never look like "has none".
 */
import type { Scene } from "../scene";
import { scoreOf } from "../playback/score";
import { soundLayoutOf } from "../sound/layout";

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

export function timedOmissions(scene: Pick<Scene, "settings">): string[] {
  const score = scoreOf(scene), sound = soundLayoutOf(scene), left: string[] = [], out: string[] = [];
  if (score.status === "ok" && score.score.cues.length) left.push(count(score.score.cues.length, "cue"));
  if (sound.state === "present" && sound.layout.emitters.length) left.push(count(sound.layout.emitters.length, "sound source"));
  if (left.length)
    out.push(`${left.join(" and ")} from this scene ${left.length === 1 && left[0].startsWith("1 ") ? "is" : "are"} not in this package. Send cue timing and sound separately.`);
  if (score.status === "unsupported" || score.status === "invalid")
    out.push("This scene's cues cannot be read here and are not in this package.");
  if (sound.state === "invalid") out.push("This scene's sound layout cannot be read here and is not in this package.");
  return out;
}
