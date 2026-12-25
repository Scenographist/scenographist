import { partVisible } from "../../part-tree";
import type { Scene } from "../../scene";
import type { Vec2 } from "../geometry";
import { unrotate, rotate } from "../geometry";
import { validateExperiencePlan } from "./schema";
import {
  distance,
  gridOffset,
  objectFootprint,
  polygonArea,
  polygonDistance,
} from "./geometry";
import {
  checkAnalysisScene,
  checkPoint,
  checkPolygon,
  checkWork,
  intersectionArea,
  PLAN_EPSILON_M,
  pointLocation,
  polygonEdges,
  polygonWithin,
  segmentContact,
  segmentGap,
  segmentZones,
  unionInside,
  type PlanPolygon,
} from "./planar";

export interface ExhibitionOptions {
  venue?: Vec2[];
  gridRotationDegrees?: number;
}
export type ZoneRelationship =
  "overlap" | "edge-touch" | "point-touch" | "separate";
/** Grid rotation follows scene yaw: local +X rotates toward world -Z. */
export function venueGridPoint(
  point: Vec2,
  origin: Vec2,
  spacingM: number,
  rotationDegrees = 0,
) {
  checkPoint(point);
  checkPoint(origin);
  if (!Number.isFinite(spacingM) || spacingM < 1e-6 || spacingM > 20000)
    throw new Error(
      "Grid spacing must be within the finite measurement bounds",
    );
  if (!Number.isFinite(rotationDegrees) || Math.abs(rotationDegrees) > 360000)
    throw new Error("Grid rotation must be finite degrees");
  const local = unrotate(
    { x: point.x - origin.x, y: 0, z: point.z - origin.z },
    { x: 0, y: rotationDegrees, z: 0 },
  );
  const snapped = gridOffset(
    { x: local.x, z: local.z },
    { x: 0, z: 0 },
    spacingM,
  );
  const world = rotate(
    { x: snapped.snapped.x, y: 0, z: snapped.snapped.z },
    { x: 0, y: rotationDegrees, z: 0 },
  );
  return {
    snapped: { x: world.x + origin.x, z: world.z + origin.z },
    offsetM: snapped.offsetM,
  };
}
function dimensions(outline: PlanPolygon) {
  return {
    widthM:
      Math.max(...outline.map((p) => p.x)) -
      Math.min(...outline.map((p) => p.x)),
    depthM:
      Math.max(...outline.map((p) => p.z)) -
      Math.min(...outline.map((p) => p.z)),
    areaM2: polygonArea([...outline]),
    perimeterM: polygonEdges(outline).reduce(
      (n, [a, b]) => n + distance(a, b),
      0,
    ),
    boundsType: "world-axis extents" as const,
  };
}
/** Existing equipment/zone references, with explicit optional venue geometry; no scene-schema change. */
export function analyzeExhibition(
  raw: unknown,
  scene: Pick<Scene, "objects" | "bounds">,
  options: ExhibitionOptions = {},
) {
  checkAnalysisScene(scene);
  const plan = validateExperiencePlan(raw, scene);
  const { width, depth } = scene.bounds;
  const venue = options.venue ?? plan.venue ?? [
    { x: -width / 2, z: -depth / 2 },
    { x: width / 2, z: -depth / 2 },
    { x: width / 2, z: depth / 2 },
    { x: -width / 2, z: depth / 2 },
  ];
  checkPolygon(venue);
  if (
    !Number.isFinite(options.gridRotationDegrees ?? 0) ||
    Math.abs(options.gridRotationDegrees ?? 0) > 360000
  )
    throw new Error("Grid rotation must be finite degrees");
  // Bound the sweep-line input as well as all pairwise/placement checks.
  const vertices = plan.zones.reduce((n, z) => n + z.outline.length, 0);
  checkWork(
    vertices * vertices +
      plan.equipment.length * 64 * 64 +
      vertices * venue.length +
      plan.routes.reduce((n, r) => n + r.points.length * venue.length * 4, 0),
  );
  const objects = new Map(scene.objects.map((o) => [o.id, o]));
  const stands = plan.zones.filter(
    (z) => z.kind === "booth" || z.kind === "exhibitor",
  );
  const standRows = stands.map((s) => ({
    id: s.id,
    ...dimensions(s.outline),
    insideVenueM2: intersectionArea(s.outline, venue),
    withinVenue: polygonWithin(s.outline, venue),
    gridVertices: s.outline.map((p, index) => ({
      index,
      ...venueGridPoint(
        p,
        plan.grid.origin,
        plan.grid.spacing,
        options.gridRotationDegrees,
      ),
    })),
  }));
  const allocatedAreaM2 = unionInside(
      venue,
      stands.map((s) => s.outline),
    ),
    venueAreaM2 = polygonArea(venue);
  const relationships = [];
  let relationshipCount = 0;
  for (let i = 0; i < plan.zones.length; i++)
    for (let j = i + 1; j < plan.zones.length; j++) {
      const a = plan.zones[i],
        b = plan.zones[j],
        areaM2 = intersectionArea(a.outline, b.outline),
        gapM = polygonDistance(a.outline, b.outline);
      let sharedBoundaryM = 0;
      for (const [p, q] of polygonEdges(a.outline))
        for (const [r, s] of polygonEdges(b.outline)) {
          const hit = segmentContact(p, q, r, s);
          if (hit?.kind === "overlap")
            sharedBoundaryM += distance(hit.points[0], hit.points[1]);
        }
      const relationship: ZoneRelationship =
        // Along a shared edge, coordinate rounding leaves a sliver up to the tolerance wide.
        areaM2 > PLAN_EPSILON_M * (PLAN_EPSILON_M + sharedBoundaryM)
          ? "overlap"
          : sharedBoundaryM > PLAN_EPSILON_M
            ? "edge-touch"
            : gapM <= PLAN_EPSILON_M
              ? "point-touch"
              : "separate";
      relationshipCount++;
      if (relationships.length < 1000)
        relationships.push({
          a: a.id,
          b: b.id,
          relationship,
          overlapAreaM2: areaM2,
          sharedBoundaryM,
          gapM,
        });
    }
  const equipment = plan.equipment.map((item) => {
    const object = objects.get(item.objectId)!,
      footprint = objectFootprint(object),
      zone = plan.zones.find((z) => z.id === item.zoneId);
    checkPolygon(footprint.outline);
    return {
      id: item.id,
      objectId: object.id,
      zoneId: item.zoneId,
      withinVenue: polygonWithin(footprint.outline, venue),
      withinAssignedZone: zone
        ? polygonWithin(footprint.outline, zone.outline)
        : null,
      position: { ...object.position },
      visible: partVisible(scene.objects, object, objects),
      approximation: footprint.approximation,
      provenance: object.provenance,
    };
  });
  const graphics = plan.equipment
    .filter((e) => e.kind === "graphics")
    .map((e) => {
      const o = objects.get(e.objectId)!;
      return {
        id: e.id,
        objectId: o.id,
        name: o.name,
        widthM: o.size.width,
        heightM: o.size.height,
        faceAreaM2: o.size.width * o.size.height,
        provenance: o.provenance,
        measurement: "local bounding face" as const,
      };
    });
  const routes = plan.routes.map((r) => {
    let lengthM = 0,
      withinVenueM = 0,
      boundaryDistanceM = Infinity;
    for (let i = 1; i < r.points.length; i++) {
      const length = distance(r.points[i - 1], r.points[i]);
      lengthM += length;
      withinVenueM += segmentZones(r.points[i - 1], r.points[i], venue).reduce(
        (n, s) => n + (s.end - s.start) * length,
        0,
      );
      for (const [a, b] of polygonEdges(venue))
        boundaryDistanceM = Math.min(
          boundaryDistanceM,
          segmentGap(r.points[i - 1], r.points[i], a, b),
        );
    }
    // Route containment is segment-based, not endpoint-only.
    const withinVenue =
      lengthM === 0
        ? pointLocation(r.points[0], venue) !== "outside"
        : lengthM - withinVenueM <= PLAN_EPSILON_M;
    return {
      id: r.id,
      lengthM,
      withinVenueM,
      withinVenue,
      boundaryDistanceM,
      assumedCorridorWithinVenue:
        withinVenue && boundaryDistanceM + PLAN_EPSILON_M >= r.targetWidthM / 2,
    };
  });
  return {
    venue: venue.map((p) => ({ ...p })),
    stands: standRows,
    utilization: {
      venueAreaM2,
      allocatedAreaM2,
      unallocatedAreaM2: Math.max(0, venueAreaM2 - allocatedAreaM2),
      fraction: allocatedAreaM2 / venueAreaM2,
      summedStandAreaM2: standRows.reduce((n, s) => n + s.areaM2, 0),
      method: "union of stand polygons clipped to venue" as const,
    },
    dwellAreas: plan.zones
      .filter((z) => z.kind === "dwell")
      .map((z) => ({ id: z.id, ...dimensions(z.outline) })),
    relationships,
    relationshipCount,
    relationshipsTruncated: relationshipCount > relationships.length,
    equipment,
    graphics,
    routes,
    notice:
      "Nominal plan polygons and bounding footprints only; unallocated area is not certified circulation space. Dwell extents are not an inscribed usable rectangle or crowd capacity. Graphic faces are not print-ready artwork dimensions.",
  };
}
