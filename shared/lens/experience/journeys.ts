import { partVisible } from "../../part-tree";
import type { Scene } from "../../scene";
import { validateExperiencePlan } from "./schema";
import { distance, objectFootprint, routeClearance } from "./geometry";
import { openingsByHost, standingOutlines } from "./passages";
import {
  checkAnalysisScene,
  checkWork,
  PLAN_EPSILON_M,
  pointLocation,
  segmentContact,
  segmentGap,
  segmentZones,
} from "./planar";

export interface RouteIntersection {
  a: string;
  b: string;
  segmentA: number;
  segmentB: number;
  kind: "crossing" | "touch" | "overlap";
  points: { x: number; z: number }[];
  chainageA: [number, number];
  chainageB: [number, number];
}
export interface ZoneVisit {
  zoneId: string;
  startM: number;
  endM: number;
  location: "inside" | "boundary";
}
/** Derived from the existing portable v1 plan; never registers scene settings. */
export function analyzeJourneys(
  raw: unknown,
  scene: Pick<Scene, "objects" | "bounds">,
) {
  checkAnalysisScene(scene);
  const plan = validateExperiencePlan(raw, scene);
  const segments = plan.routes.reduce((n, r) => n + r.points.length - 1, 0),
    zoneEdges = plan.zones.reduce((n, z) => n + z.outline.length, 0);
  checkWork(
    2 * segments * segments +
      segments * zoneEdges * 4 +
      segments * scene.objects.length * 16,
  );
  const objects = new Map(scene.objects.map((o) => [o.id, o]));
  const obstacles = scene.objects.filter(
    (o) =>
      partVisible(scene.objects, o, objects) &&
      !["world", "lights", "cameras", "people"].includes(o.group) &&
      !["volume", "opening"].includes(o.kind),
  );
  const openings = openingsByHost(scene.objects.filter((o) => partVisible(scene.objects, o, objects)));
  const routes = plan.routes.map((route) => {
    let lengthM = 0;
    const waypoints = route.points.map((position, index) => {
      if (index) lengthM += distance(route.points[index - 1], position);
      return { index, position: { ...position }, chainageM: lengthM };
    });
    const visits: ZoneVisit[] = [];
    for (const zone of plan.zones)
      for (let i = 1; i < route.points.length; i++) {
        const start = waypoints[i - 1].chainageM,
          length = distance(route.points[i - 1], route.points[i]);
        for (const part of segmentZones(
          route.points[i - 1],
          route.points[i],
          zone.outline,
        )) {
          const next = {
            zoneId: zone.id,
            startM: start + part.start * length,
            endM: start + part.end * length,
            location: part.location,
          };
          const previous = visits.at(-1);
          if (
            previous?.zoneId === zone.id &&
            previous.location === next.location &&
            Math.abs(previous.endM - next.startM) <= PLAN_EPSILON_M
          )
            previous.endM = next.endM;
          else visits.push(next);
        }
      }
    visits.sort(
      (a, b) =>
        a.startM - b.startM ||
        a.endM - b.endM ||
        a.zoneId.localeCompare(b.zoneId),
    );
    const endpoints = [route.points[0], route.points.at(-1)!].map((p) =>
      plan.zones
        .filter((z) => pointLocation(p, z.outline) !== "outside")
        .map((z) => z.id),
    );
    const conflicts = obstacles.flatMap((o) => {
      const footprint = objectFootprint(o),
        clearanceM = routeClearance(route.points, standingOutlines(o, openings.get(o.id) ?? []));
      return clearanceM !== null && clearanceM <= route.targetWidthM / 2 + PLAN_EPSILON_M
        ? [
            {
              objectId: o.id,
              clearanceM,
              corridorIntersects:
                clearanceM < route.targetWidthM / 2 - PLAN_EPSILON_M,
              centrelineIntersects: clearanceM <= PLAN_EPSILON_M,
              approximation: footprint.approximation,
              provenance: o.provenance,
            },
          ]
        : [];
    });
    const poiConnections = plan.pointsOfInterest
      .filter((p) => ["arrival", "exit"].includes(p.kind))
      .map((p) => ({
        pointId: p.id,
        kind: p.kind,
        startDistanceM: distance(p.position, route.points[0]),
        endDistanceM: distance(p.position, route.points.at(-1)!),
      }));
    return {
      id: route.id,
      lengthM,
      waypoints,
      startZoneIds: endpoints[0],
      endZoneIds: endpoints[1],
      visits,
      poiConnections,
      conflicts,
    };
  });
  const intersections: RouteIntersection[] = [];
  let intersectionCount = 0;
  const routePairs = [];
  let routePairCount = 0;
  for (let i = 0; i < plan.routes.length; i++)
    for (let j = i; j < plan.routes.length; j++) {
      const a = plan.routes[i],
        b = plan.routes[j];
      let separationM = Infinity;
      for (let ia = 1; ia < a.points.length; ia++)
        for (let ib = i === j ? ia + 1 : 1; ib < b.points.length; ib++) {
          const hit = segmentContact(
            a.points[ia - 1],
            a.points[ia],
            b.points[ib - 1],
            b.points[ib],
          );
          if (i !== j)
            separationM = Math.min(
              separationM,
              segmentGap(
                a.points[ia - 1],
                a.points[ia],
                b.points[ib - 1],
                b.points[ib],
              ),
            );
          if (!hit) continue;
          // The ordinary vertex shared by consecutive segments is not a self-conflict.
          if (i === j && ib === ia + 1 && hit.kind === "touch") continue;
          // A closed route's ordinary last/first contact is also intentional.
          if (
            i === j &&
            ia === 1 &&
            ib === b.points.length - 1 &&
            hit.kind === "touch" &&
            distance(a.points[0], b.points.at(-1)!) <= PLAN_EPSILON_M
          )
            continue;
          intersectionCount++;
          if (intersections.length < 1000)
            intersections.push({
              a: a.id,
              b: b.id,
              segmentA: ia - 1,
              segmentB: ib - 1,
              kind: hit.kind,
              points: hit.points,
              chainageA: hit.a.map(
                (t) =>
                  routes[i].waypoints[ia - 1].chainageM +
                  t * distance(a.points[ia - 1], a.points[ia]),
              ) as [number, number],
              chainageB: hit.b.map(
                (t) =>
                  routes[j].waypoints[ib - 1].chainageM +
                  t * distance(b.points[ib - 1], b.points[ib]),
              ) as [number, number],
            });
        }
      if (i !== j) {
        routePairCount++;
        const halfWidthSumM = (a.targetWidthM + b.targetWidthM) / 2;
        if (routePairs.length < 1000)
          routePairs.push({
            a: a.id,
            b: b.id,
            centrelineGapM: separationM,
            halfWidthSumM,
            corridorRelationship:
              separationM < halfWidthSumM - PLAN_EPSILON_M
                ? "overlap"
                : separationM <= halfWidthSumM + PLAN_EPSILON_M
                  ? "touch"
                  : "separate",
          });
      }
    }
  return {
    routes,
    intersections,
    intersectionCount,
    intersectionsTruncated: intersectionCount > intersections.length,
    routePairs,
    routePairCount,
    routePairsTruncated: routePairCount > routePairs.length,
    notice:
      "Plan segment contacts and assumed-width corridors only. Contacts at shared route vertices may appear per segment; no time, pedestrian behavior, capacity, accessibility or fire-safety model.",
  };
}
export type JourneyAnalysis = ReturnType<typeof analyzeJourneys>;
