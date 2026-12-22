import { partVisible } from "../part-tree";
import type { Scene, SceneObject, SceneOp } from "../scene";
import { FIT_INSIDE, openingFit } from "../lens/arch/openings";
import { boxOf, rotate, type Vec2 } from "../lens/geometry";
import { distance, objectFootprint, polygonsIntersect, routeClearance, routeDistance } from "../lens/experience/geometry";
import { PLAN_EPSILON_M, pointLocation } from "../lens/experience/planar";
import { experienceOf, experienceOp, routeVenueViolations, validateSavedExperience, type SavedExperiencePlan } from "../lens/experience/saved";
import { PLAN_SCHEMA, type SpatialPlan } from "./contract";
import { generateAlternatives } from "./generate";
import { box, openingWidths, routePath } from "./evaluate";

function frame(wall: SceneObject) {
  const longX = wall.size.width >= wall.size.depth;
  const length = longX ? wall.size.width : wall.size.depth;
  const thickness = longX ? wall.size.depth : wall.size.width;
  const forward = rotate({ x: Number(longX), y: 0, z: Number(!longX) }, { x: 0, y: wall.rotation.y, z: 0 });
  const point = (along: number, across = 0) => ({
    x: wall.position.x + forward.x * along - forward.z * across,
    z: wall.position.z + forward.z * along + forward.x * across,
  });
  const local = (p: Vec2) => {
    const x = p.x - wall.position.x, z = p.z - wall.position.z;
    return { along: forward.x * x + forward.z * z, across: -forward.z * x + forward.x * z };
  };
  const strip = (start: number, end: number) => [
    point(start, -thickness / 2), point(end, -thickness / 2),
    point(end, thickness / 2), point(start, thickness / 2),
  ];
  return { length, thickness, point, local, strip };
}

const horizontal = (o: SceneObject) => Math.abs(o.rotation.x) <= PLAN_EPSILON_M && Math.abs(o.rotation.z) <= PLAN_EPSILON_M;

function splitPassages(wall: SceneObject, doors: SceneObject[], rooms: SpatialPlan["rooms"]) {
  const w = frame(wall);
  const portals = doors.flatMap(door => {
    if (!horizontal(door) || door.provenance !== "exact" || openingFit(door, wall) !== FIT_INSIDE ||
      Math.abs(boxOf(door).min.y - boxOf(wall).min.y) > 0.001) return [];
    const { along, across } = w.local(door.position);
    const yaw = rotate({ x: Number(door.size.width >= door.size.depth), y: 0, z: Number(door.size.width < door.size.depth) }, { x: 0, y: door.rotation.y, z: 0 });
    const parallel = Math.abs(w.local({ x: door.position.x + yaw.x, z: door.position.z + yaw.z }).across - across) <= PLAN_EPSILON_M;
    if (!parallel || Math.abs(across) > PLAN_EPSILON_M || Math.min(door.size.width, door.size.depth) + PLAN_EPSILON_M < w.thickness) return [];
    const half = Math.max(door.size.width, door.size.depth) / 2;
    const lo = along - half, hi = along + half;
    if (lo <= -w.length / 2 || hi >= w.length / 2) return [];
    const adjacent = rooms.filter(room => [lo, along, hi].every(v => pointLocation(w.point(v), room.outline) === "boundary"));
    if (adjacent.length !== 2) return [];
    return [{ id: door.id, lo, hi, centre: w.point(along), rooms: [adjacent[0].id, adjacent[1].id] as [string, string] }];
  }).sort((a, b) => a.lo - b.lo);
  const first = portals[0];
  if (!first || portals.some((p, i) => (i > 0 && p.lo <= portals[i - 1].hi) || p.rooms.some((id, j) => id !== first.rooms[j]))) return null;
  const edges = [-w.length / 2, ...portals.flatMap(p => [p.lo, p.hi]), w.length / 2];
  const walls = edges.filter((_, i) => i % 2 === 0).map((start, i) => ({
    id: `flank:${wall.id}:${i}`, rooms: first.rooms, outline: w.strip(start, edges[i * 2 + 1]),
  }));
  const openings = portals.map((p, i) => ({
    id: p.id, rooms: p.rooms, centre: p.centre, provenance: "authored" as const,
    flank: [walls[i].id, walls[i + 1].id] as [string, string],
  }));
  return { walls, openings };
}

/** Compile only authoritative visible scene geometry. The generator never supplies scene object identities. */
export function previewSavedAlternatives(scene: Scene, routeId: string) {
  const saved = experienceOf(scene);
  const route = saved?.routes.find(row => row.id === routeId);
  if (!saved || !route) throw new Error("Choose a saved visitor route.");
  const rooms = saved.zones.filter(zone => zone.kind === "experience" || zone.kind === "booth")
    .map(({ id, outline }) => ({ id, outline }));
  if (rooms.length < 2) throw new Error("Draw at least two room outlines that meet at an authored wall.");
  if (rooms.length > 16 || scene.objects.length > 500) throw new Error("This comparison supports up to 16 rooms and 500 scene objects.");
  const byId = new Map(scene.objects.map(o => [o.id, o]));
  const visible = scene.objects.filter(o => partVisible(scene.objects, o, byId));
  const doors = visible.filter(o => o.kind === "opening" && o.params.type === "door");
  const barriers: Vec2[][] = [];
  const walls: SpatialPlan["walls"] = [], openings: SpatialPlan["openings"] = [];
  for (const wall of visible.filter(o => o.kind === "wall")) {
    const split = wall.provenance === "exact" && horizontal(wall) ? splitPassages(wall, doors.filter(d => d.parentId === wall.id), rooms) : null;
    if (split) {
      walls.push(...split.walls);
      openings.push(...split.openings);
    } else {
      barriers.push(objectFootprint(wall).outline);
    }
  }
  if (!openings.length) throw new Error("No usable authored door connects the room outlines. Check the door, host, and measured geometry.");
  const anchored = route.points.flatMap((at, originalIndex) => {
    const inside = rooms.filter(room => pointLocation(at, room.outline) === "inside");
    if (inside.length === 1) return [{ id: route.waypointIds[originalIndex], room: inside[0].id, at, originalIndex }];
    if (inside.length === 0 && openings.some(o => distance(at, o.centre) <= PLAN_EPSILON_M)) return [];
    throw new Error(`Waypoint ${originalIndex + 1} must be inside one room or at an authored doorway centre.`);
  });
  if (anchored.length < 2 || anchored[0].originalIndex !== 0 || anchored.at(-1)!.originalIndex !== route.points.length - 1) {
    throw new Error("Start and end the path inside their rooms.");
  }
  const objects = visible.flatMap(o => {
    if (["world", "lights", "cameras", "people"].includes(o.group) || ["wall", "volume", "opening"].includes(o.kind)) return [];
    const bounds = boxOf(o);
    const centre = { x: (bounds.min.x + bounds.max.x) / 2, z: (bounds.min.z + bounds.max.z) / 2 };
    const size: [number, number] = [bounds.max.x - bounds.min.x, bounds.max.z - bounds.min.z];
    const outline = box(centre, size);
    const room = rooms.find(r => outline.every(p => pointLocation(p, r.outline) !== "outside"));
    const movable = !o.locked && !o.parentId && o.provenance === "exact" &&
      !scene.objects.some(child => child.parentId === o.id) && horizontal(o);
    if (!room || !movable) {
      barriers.push(outline);
      return [];
    }
    return [{ id: o.id, room: room.id, centre, size, locked: false }];
  });
  const segments = anchored.slice(0, -1).map((anchor, i) => ({
    id: route.segmentIds[anchor.originalIndex], from: i, to: i + 1,
  }));
  const spatial: SpatialPlan = {
    schema: PLAN_SCHEMA, id: route.id, familyId: scene.id, inputRevision: scene.revision,
    units: "m", scaleSource: "authored", toleranceM: PLAN_EPSILON_M, minClearWidthM: route.targetWidthM,
    rooms, walls, openings, objects, route: { id: route.id, stops: anchored.map(({ id, room, at }) => ({ id, room, at })), segments },
    constraints: [{ id: `width:${route.id}`, kind: "min-clear-width", target: null }],
  };
  const response = generateAlternatives(spatial, { seed: 17, expectedRevision: scene.revision, maximumCandidates: 3 });
  const widths = openingWidths(spatial);
  const candidates = response.candidates.flatMap(candidate => {
    const path = routePath(spatial, Object.fromEntries(candidate.route.map(row => [row.segment, row.via])));
    if (!candidate.ops.length && path.length === route.points.length &&
      path.every((point, index) => distance(point, route.points[index]) <= PLAN_EPSILON_M)) return [];
    const clearance = routeClearance(path, [...barriers, ...walls.map(wall => wall.outline)]);
    if (clearance !== null && clearance + PLAN_EPSILON_M < route.targetWidthM / 2) return [];
    if (candidate.ops.some(op => {
      const o = objects.find(obj => obj.id === op.id)!;
      return barriers.some(barrier => polygonsIntersect(box(op.to, o.size), barrier));
    })) return [];
    const idsInUse = new Set(saved.routes.flatMap(r => [...r.waypointIds, ...r.segmentIds, ...r.stopIds]));
    const fresh = (kind: string, i: number, j: number) => {
      let k = 0, next: string;
      do { next = `proposal-${kind}-${i}-${j}-${k++}`; } while (idsInUse.has(next));
      idsInUse.add(next);
      return next;
    };
    const next = structuredClone(saved);
    const changed = next.routes.find(r => r.id === route.id)!;
    changed.points = path;
    changed.waypointIds = [anchored[0].id];
    changed.segmentIds = [];
    candidate.route.forEach((leg, i) => {
      const start = anchored[i].originalIndex, end = anchored[i + 1].originalIndex;
      const matched = new Set<number>();
      leg.via.forEach((id, j) => {
        const centre = openings.find(door => door.id === id)!.centre;
        const original = route.points.findIndex((point, index) => index > start && index < end && !matched.has(index) &&
          distance(point, centre) <= PLAN_EPSILON_M);
        if (original >= 0) matched.add(original);
        changed.waypointIds.push(original >= 0 ? route.waypointIds[original] : fresh("waypoint", i, j));
      });
      changed.waypointIds.push(anchored[i + 1].id);
      changed.segmentIds.push(segments[i].id);
      const sameLeg = matched.size === end - start - 1 && leg.via.length === matched.size &&
        Array.from(matched).every((index, j) => index === start + j + 1);
      leg.via.forEach((_, j) => changed.segmentIds.push(sameLeg ? route.segmentIds[start + j + 1] : fresh("segment", i, j)));
    });
    if (routeVenueViolations(next).some(issue => issue.routeId === route.id)) return [];
    validateSavedExperience(next, scene);
    const moves: SceneOp[] = candidate.ops.map(op => {
      const object = byId.get(op.id)!;
      const start = objects.find(obj => obj.id === op.id)!.centre;
      return { type: "move", id: op.id, position: { x: object.position.x + op.to.x - start.x, y: object.position.y, z: object.position.z + op.to.z - start.z } };
    });
    const movedTo = new Map(candidate.ops.map(op => [op.id, op.to]));
    const objectClearance = routeClearance(path, objects.map(o => box(movedTo.get(o.id) ?? o.centre, o.size)));
    const clearanceM = clearance === null ? objectClearance : objectClearance === null ? clearance : Math.min(clearance, objectClearance);
    return [{
      id: candidate.id, metres: candidate.lengthAfterM, path, clearanceM,
      doors: Array.from(new Set(candidate.route.flatMap(s => s.via)), id => ({ id, widthM: widths[id] })),
      moved: candidate.moved, ops: [...moves, experienceOp(next)], plan: next,
    }];
  });
  return {
    sceneId: scene.id, revision: scene.revision, routeId: route.id, scaleSource: spatial.scaleSource,
    beforeM: routeDistance(route.points), beforePath: route.points, rooms,
    locked: visible.filter(o => o.locked).map(o => o.id),
    candidates: candidates.length >= 2 ? candidates : [],
    reason: candidates.length >= 2 ? null : response.refusal?.detail ?? "Fewer than two alternatives satisfy the saved clearance and venue geometry.",
  };
}

export type SavedAlternativePreview = ReturnType<typeof previewSavedAlternatives>;

/** Re-derive the selected operations from the same current, revision-pinned scene. */
export function savedAlternativeEdit(scene: Scene, preview: SavedAlternativePreview, id: string): { plan: SavedExperiencePlan; moves: Extract<SceneOp, { type: "move" }>[] } {
  if (scene.id !== preview.sceneId || scene.revision !== preview.revision) throw new Error("Scene changed. Refresh the alternatives before applying.");
  const selected = previewSavedAlternatives(scene, preview.routeId).candidates.find(row => row.id === id);
  if (!selected) throw new Error("That alternative is no longer available.");
  // Only this Apply owns new passage points. Their saved UUIDs also identify
  // the committed plan if the response is lost and a reader must reconcile it.
  const current = experienceOf(scene)!.routes.find(row => row.id === preview.routeId)!;
  const route = selected.plan.routes.find(row => row.id === preview.routeId)!;
  const existing = new Set([...current.waypointIds, ...current.segmentIds]);
  const savedId = (id: string) => existing.has(id) ? id : crypto.randomUUID();
  route.waypointIds = route.waypointIds.map(savedId);
  route.segmentIds = route.segmentIds.map(savedId);
  return { plan: selected.plan, moves: selected.ops.filter(op => op.type === "move") };
}
