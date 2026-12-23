import { applyOps, SceneValidationError, type Scene, type SceneObject, type SceneOp } from "../../scene";
import type { FixtureParams, LightingPositionParams } from "./schema";
import { rotate } from "../geometry";
import { fixtureOnBar } from "./sightlines";

/**
 * How a lighting bar and the fixtures hung on it stay together (#847).
 *
 * All transforms are world coordinates, so nothing follows a bar by itself:
 * - `position`, `rotation.y` and `size.width` of the bar are authoritative.
 *   `params.height` and `params.length` repeat them and follow.
 * - A hung fixture keeps its distance along the bar (`offset`, measured from
 *   the bar's left end), its drop and its turn relative to the bar. Its patch
 *   and its focus point, which is a place on the stage, do not change.
 * - An edit that cannot carry every fixture is refused whole.
 *
 * The follow-on changes are ordinary operations in the same batch, so the log,
 * undo and other clients see exactly what happened and old logs replay as they were.
 */
const near = (a: number, b: number, tolerance = 1e-6) => Math.abs(a - b) <= tolerance;
const samePoint = (a: SceneObject["position"], b: SceneObject["position"]) =>
  near(a.x, b.x) && near(a.y, b.y) && near(a.z, b.z);
const barParams = (bar: SceneObject) => bar.params as LightingPositionParams;
const hungOn = (scene: Pick<Scene, "objects">, barId: string) =>
  scene.objects.filter((o) => o.kind === "fixture" && (o.params as FixtureParams).positionId === barId);

/** The default hang, from the bar's centre line to the fixture's centre. */
export const HANG_DROP = 0.25;
/** Whether the bar holds the fixture where the fixture says it hangs. */
export function isSeated(bar: SceneObject, fixture: SceneObject) {
  const at = fixtureOnBar(bar, (fixture.params as FixtureParams).offset);
  const drop = bar.position.y - fixture.position.y;
  return near(at.x, fixture.position.x, 0.01) && near(at.z, fixture.position.z, 0.01) && drop >= -0.05 && drop <= 1;
}
/** Turn an orientation about the world's vertical axis (Euler order X, then Y, then Z). */
function turned(r: SceneObject["rotation"], yaw: number): SceneObject["rotation"] {
  if (near(r.x, 0) && near(r.z, 0)) return { ...r, y: ((((r.y + yaw + 180) % 360) + 360) % 360) - 180 };
  const axis = (v: SceneObject["position"]) => rotate(rotate(v, r), { x: 0, y: yaw, z: 0 });
  const x = axis({ x: 1, y: 0, z: 0 }), y = axis({ x: 0, y: 1, z: 0 }), z = axis({ x: 0, y: 0, z: 1 });
  const deg = 180 / Math.PI, flat = Math.hypot(x.x, x.y);
  // Pointing straight along Z's pole, X and Z turn about one axis: keep it in X.
  if (flat < 1e-9) return { x: Math.atan2(-z.y, y.y) * deg, y: Math.atan2(-x.z, flat) * deg, z: 0 };
  return { x: Math.atan2(y.z, z.z) * deg, y: Math.atan2(-x.z, flat) * deg, z: Math.atan2(x.y, x.x) * deg };
}
const refuse = (code: "object-locked" | "invalid-operation", message: string, ...objectIds: string[]): never => {
  throw new SceneValidationError([{ code, message, objectIds }]);
};

/** What still has to change for every bar this batch moved. Throws when a bar cannot take its fixtures along. */
function followOps(before: Scene, after: Scene, ops: SceneOp[]): SceneOp[] {
  const placed = new Set(ops.flatMap((op) => (op.type === "move" ? [op.id] : [])));
  const turnedIds = new Set(ops.flatMap((op) => (op.type === "rotate" ? [op.id] : [])));
  const was = new Map(before.objects.map((o) => [o.id, o]));
  const out: SceneOp[] = [];
  for (const bar of after.objects) {
    const old = was.get(bar.id);
    if (bar.kind !== "lighting_position" || old?.kind !== "lighting_position") continue;
    const moved = !samePoint(old.position, bar.position), yawed = !near(old.rotation.y, bar.rotation.y);
    const tilted = !near(old.rotation.x, bar.rotation.x) || !near(old.rotation.z, bar.rotation.z);
    const widened = !near(old.size.width, bar.size.width);
    if (!moved && !yawed && !tilted && !widened) continue;

    const params = { ...barParams(bar) }, oldLength = barParams(old).length;
    // A value the batch sets itself is kept: undo puts back exactly what was there.
    if (!near(old.position.y, bar.position.y) && params.height === barParams(old).height) params.height = bar.position.y;
    if (widened && params.length === oldLength) params.length = bar.size.width;
    if (params.height <= 0) refuse("invalid-operation", `${bar.name} was not moved: a lighting position must be above the floor`, bar.id);
    if (!near(params.height, barParams(bar).height) || !near(params.length, barParams(bar).length))
      out.push({ type: "set params", id: bar.id, params });

    const hung = hungOn(after, bar.id).filter((f) => {
      const p = was.get(f.id);
      return p?.kind === "fixture" && (p.params as FixtureParams).positionId === bar.id;
    });
    if (tilted && hung.length && (!near(bar.rotation.x, 0) || !near(bar.rotation.z, 0)))
      refuse("invalid-operation", `${bar.name} was not tilted: it can only turn on the plan while fixtures hang on it`, bar.id);
    const shape = { ...bar, params };
    for (const f of hung) {
      const offset = (f.params as FixtureParams).offset;
      if (params.length < oldLength && offset > params.length + 1e-6)
        refuse("invalid-operation", `${bar.name} was not shortened: ${f.name} hangs ${offset.toFixed(2)} m along it`, bar.id, f.id);
      if (placed.has(f.id)) continue;
      // A bar returning to fixtures an older edit left behind picks them up where they are.
      if (!isSeated(old, f) && isSeated(shape, f)) continue;
      let position = {
        x: f.position.x + bar.position.x - old.position.x,
        y: f.position.y + bar.position.y - old.position.y,
        z: f.position.z + bar.position.z - old.position.z,
      };
      if (yawed || !near(params.length, oldLength)) {
        const from = { x: f.position.x - old.position.x, y: f.position.y - old.position.y, z: f.position.z - old.position.z };
        const local = rotate(from, { x: 0, y: -old.rotation.y, z: 0 });
        local.x += (oldLength - params.length) / 2;
        const to = rotate(local, { x: 0, y: bar.rotation.y, z: 0 });
        position = { x: bar.position.x + to.x, y: bar.position.y + to.y, z: bar.position.z + to.z };
      }
      const follow: SceneOp[] = [];
      if (!samePoint(position, f.position)) follow.push({ type: "move", id: f.id, position });
      if (yawed && !turnedIds.has(f.id)) follow.push({ type: "rotate", id: f.id, rotation: turned(f.rotation, bar.rotation.y - old.rotation.y) });
      if (follow.length && f.locked)
        refuse("object-locked", `${bar.name} was not moved: ${f.name} hangs on it and is locked`, bar.id, f.id);
      out.push(...follow);
    }
  }
  return out;
}

const poses = new Set<SceneOp["type"]>(["move", "rotate", "resize"]);
function posesBar(scene: Scene, ops: SceneOp[]) {
  const bars = new Set(scene.objects.filter((o) => o.kind === "lighting_position").map((o) => o.id));
  return bars.size > 0 && ops.some((op) => poses.has(op.type) && "id" in op && bars.has(op.id));
}
/** The batch with what hangs on its bars included. Throws a SceneValidationError when it cannot be. */
export function carryMounted(scene: Scene, ops: SceneOp[]): SceneOp[] {
  if (!posesBar(scene, ops)) return ops;
  const extra = followOps(scene, applyOps(scene, ops), ops);
  return extra.length ? [...ops, ...extra] : ops;
}
/** Refuse a batch that moves a bar and leaves its height, length or fixtures behind. */
export function assertMountsCarried(before: Scene, after: Scene, ops: SceneOp[]) {
  if (!posesBar(before, ops)) return;
  const left = followOps(before, after, ops);
  if (!left.length) return;
  const ids = Array.from(new Set(left.flatMap((op) => ("id" in op ? [op.id] : []))));
  const names = ids.map((id) => after.objects.find((o) => o.id === id)?.name ?? id);
  throw new SceneValidationError([{
    code: "invalid-operation",
    message: `This edit moves a lighting position without everything that follows it (${names.slice(0, 5).join(", ")}${names.length > 5 ? ", …" : ""}). Reload and try again.`,
    objectIds: ids,
  }]);
}
/** Fixtures the bar no longer holds where they say they hang, and whether its height or length disagree. */
export function mountProblems(scene: Pick<Scene, "objects">, bar: SceneObject) {
  const p = barParams(bar), hung = hungOn(scene, bar.id);
  return {
    hung,
    away: hung.filter((f) => !isSeated(bar, f)),
    stale: !near(p.height, bar.position.y, 0.001) || !near(p.length, bar.size.width, 0.001),
  };
}
/** Put every fixture that is away back on the bar at its own offset, and make the bar agree with itself. */
export function rehangOps(scene: Pick<Scene, "objects">, bar: SceneObject): SceneOp[] {
  const { away, stale } = mountProblems(scene, bar), p = barParams(bar);
  return [
    // The drawn length is params.length, so the size follows it here.
    ...(stale ? [{ type: "set params" as const, id: bar.id, params: { ...p, height: bar.position.y } }] : []),
    ...(near(p.length, bar.size.width, 0.001) ? [] : [{ type: "resize" as const, id: bar.id, size: { ...bar.size, width: p.length } }]),
    ...away.map((f) => {
      const at = fixtureOnBar(bar, (f.params as FixtureParams).offset);
      return { type: "move" as const, id: f.id, position: { ...at, y: at.y - HANG_DROP } };
    }),
  ];
}
