/**
 * The one controller for being in a scene (#1223): walking as walk.ts does,
 * and looking, falling and jumping. Guided walk and the Games lens both use
 * it. No DOM: the keys, buttons and pointer are in walk-controller.ts.
 */
import type { Scene, SceneObject } from "../../scene";
import { partVisible } from "../../part-tree";
import { rotate, segmentHitsObject, type Vec3 } from "../geometry";
import { ceilingOver, groundUnder, solidsNear, stuckIn, walkStep, type Walker, type WalkSolid, type WalkStart } from "./walk";

export interface Player extends WalkStart {
  /** Degrees up from level. */
  pitch: number;
  /** Upward speed in metres a second. */
  rise: number;
  inAir: boolean;
}
/** `ahead` and `side` from −1 to 1; `turn` and `tilt` in degrees for this step, left and up. */
export interface PlayInput { ahead: number; side: number; turn: number; tilt: number; fast: boolean; jump: boolean }
export const STILL: PlayInput = { ahead: 0, side: 0, turn: 0, tilt: 0, fast: false, jump: false };
export const playerAt = (start: WalkStart): Player => ({ ...start, pitch: 0, rise: 0, inAir: false });

const MOST_TILT = 85, STEPS = 240, LEDGE = 0.02;
/**
 * Gravity and the speed off the ground that give a jump its height and reach.
 * The reach is a gap from edge to edge at full speed. The body still stands
 * on an edge with its middle one radius out, on both sides, so the middle
 * travels the gap less two radii.
 */
export function jumpOf(who: Walker): { gravity: number; speed: number } {
  if (!who.jump) return { gravity: 9.81, speed: 0 };
  const time = Math.max(0.2, (who.jump.distance - 2 * who.capsuleRadius) / who.fast);
  return { gravity: (8 * who.jump.height) / time ** 2, speed: (4 * who.jump.height) / time };
}

/** The player `dt` seconds later. Cut into short steps, so a slow device jumps as far as a quick one. */
export function playStep(p: Player, input: PlayInput, dt: number, solids: WalkSolid[], who: Walker, bounds: Scene["bounds"]): Player {
  const yaw = p.yaw + input.turn, pitch = Math.min(MOST_TILT, Math.max(-MOST_TILT, p.pitch + input.tilt)), turn = (yaw * Math.PI) / 180;
  const speed = (input.fast ? who.fast : who.speed) / Math.max(1, Math.hypot(input.ahead, input.side)), n = Math.max(1, Math.ceil(dt * STEPS - 1e-9)), h = dt / n;
  const move = { x: (-Math.sin(turn) * input.ahead + Math.cos(turn) * input.side) * speed * h, z: (-Math.cos(turn) * input.ahead - Math.sin(turn) * input.side) * speed * h };
  const close = solidsNear(p, speed * dt, solids, who), near = stuckIn(p, close, who).length ? solids : close, { gravity, speed: off } = jumpOf(who), flying = { ...who, stepHeight: LEDGE };
  let at: Vec3 = { x: p.x, y: p.y, z: p.z }, { rise, inAir } = p;
  if (input.jump && !inAir && who.jump) { inAir = true; rise = off; }
  for (let i = 0; i < n; i++) {
    if (!inAir) {
      if (!move.x && !move.z) break;
      const next = walkStep(at, move, near, who, bounds);
      // Down a step is walked; anything lower is a fall.
      if (at.y - next.y > who.stepHeight + 1e-6) { inAir = true; rise = 0; at = { ...next, y: at.y }; } else at = next;
      continue;
    }
    at = walkStep(at, move, near, flying, bounds, true);
    const y = at.y + rise * h - (gravity * h * h) / 2;
    rise -= gravity * h;
    if (y >= at.y) {
      const head = ceilingOver(at, near, who) - who.capsuleHeight;
      if (y > head) { at = { ...at, y: Math.max(at.y, head) }; rise = 0; } else at = { ...at, y };
      continue;
    }
    // Onto a ledge that the feet were level with, within 2 cm.
    const ground = groundUnder({ ...at, y: at.y + LEDGE }, near, who);
    if (y <= ground) { at = { ...at, y: ground }; inAir = false; rise = 0; } else at = { ...at, y };
  }
  return { ...at, yaw, pitch, rise, inAir };
}

/**
 * After things moved by themselves (a cue, #1224): somebody goes up and down
 * with the floor as far as a step, and falls when it is gone.
 */
export function settled(p: Player, solids: WalkSolid[], who: Walker): Player {
  if (p.inAir) return p;
  const ground = groundUnder({ ...p, y: p.y + who.stepHeight }, solidsNear(p, 0, solids, who), who);
  return p.y - ground > who.stepHeight + 1e-6 ? { ...p, inAir: true, rise: 0 } : ground === p.y ? p : { ...p, y: ground };
}

/** How far somebody can reach something to use it. */
export const REACH = 2.5;
const NOT_THERE = new Set(["world", "volume"]);
/** The nearest visible object straight ahead of the eyes, within reach. A door counts before the wall it is in. */
export function aimedAt(p: Pick<Player, "x" | "y" | "z" | "yaw" | "pitch">, eyeHeight: number, objects: SceneObject[]): { object: SceneObject; distance: number } | null {
  const eye = { x: p.x, y: p.y + eyeHeight, z: p.z }, way = rotate({ x: 0, y: 0, z: -REACH }, { x: p.pitch, y: p.yaw, z: 0 });
  const end = { x: eye.x + way.x, y: eye.y + way.y, z: eye.z + way.z }, byId = new Map(objects.map((o) => [o.id, o]));
  let best: { object: SceneObject; distance: number } | null = null, rank = Infinity;
  for (const object of objects) {
    if (NOT_THERE.has(object.kind) || !partVisible(objects, object, byId)) continue;
    const t = segmentHitsObject(eye, end, object);
    // Zero is something the eyes are inside of.
    if (t === null || t === 0) continue;
    const distance = t * REACH, order = distance - (object.kind === "opening" ? 0.5 : 0);
    if (order < rank) { rank = order; best = { object, distance }; }
  }
  return best;
}
