/**
 * Where walking the scene starts (#1228): kept with the scene and frozen with
 * its takes. A setting and not an object, so it is never drawn as a box in an
 * export, a plan, a bill of quantities or a sightline.
 */
import { z } from "zod";
import { registerSceneSetting, type Scene } from "../../scene";

export const PLAY_START_KEY = "play-start";
const metres = z.number().finite().min(-10000).max(10000);
export const playStartSchema = z.object({
  version: z.literal(1),
  /** The feet, in metres. */
  x: metres, y: metres, z: metres,
  /** Degrees to the left of looking along −Z. */
  yaw: z.number().finite().min(-360).max(360),
}).strict();
export type PlayStart = z.infer<typeof playStartSchema>;
// Null is a start point that was taken away: a setting cannot be removed.
registerSceneSetting(PLAY_START_KEY, playStartSchema.nullable());

export function playStartOf(scene: Pick<Scene, "settings">): PlayStart | null {
  const read = playStartSchema.safeParse(scene.settings[PLAY_START_KEY]);
  return read.success ? read.data : null;
}
/** To the millimetre and the tenth of a degree, as somebody standing there would not notice. */
export function playStartAt(at: { x: number; y: number; z: number; yaw: number }): PlayStart {
  const mm = (v: number) => Math.round(v * 1000) / 1000 || 0, turn = ((at.yaw % 360) + 360) % 360;
  return { version: 1, x: mm(at.x), y: mm(at.y), z: mm(at.z), yaw: (Math.round(turn * 10) / 10) % 360 };
}
