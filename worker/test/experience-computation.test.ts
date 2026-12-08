import { describe, it, expect } from "vitest";
import museum from "../../tests/fixtures/experience/museum.json";
import immersive from "../../tests/fixtures/experience/immersive-installation.json";
import exhibition from "../../tests/fixtures/experience/exhibition.json";
import festival from "../../tests/fixtures/experience/festival.json";
import retail from "../../tests/fixtures/experience/experiential-retail.json";
import { sceneSchema } from "../../shared/scene";
import { analyzeJourneys } from "../../shared/lens/experience/journeys";
import {
  analyzeExhibition,
  venueGridPoint,
} from "../../shared/lens/experience/exhibition";
import {
  fitImage,
  ledSurface,
  projectionGeometry,
  surfaceGeometry,
  viewingAnalysis,
} from "../../shared/lens/experience/audiovisual";
import { segmentContact } from "../../shared/lens/experience/planar";
import { experienceHandoff } from "../../shared/lens/experience/handoff";
import { rotate } from "../../shared/lens/geometry";

const rect = (x: number, z: number, w: number, d: number) => [
  { x, z },
  { x: x + w, z },
  { x: x + w, z: z + d },
  { x, z: z + d },
];
const point = (x: number, z: number) => ({ x, z });
const source = () => ({
  scene: sceneSchema.parse(museum.scene),
  plan: structuredClone(museum.plan),
});
const route = (
  id: string,
  points: { x: number; z: number }[],
  targetWidthM = 2,
) => ({ id, name: id, points, targetWidthM, assumedSpeedMps: null });
const empty = () => {
  const p = source();
  p.plan.zones = [];
  p.plan.equipment = [];
  p.plan.sequence = [];
  p.plan.pointsOfInterest = [];
  p.scene.objects = [];
  return p;
};
const zone = (
  id: string,
  outline: { x: number; z: number }[],
  kind = "booth",
) => ({ id, name: id, kind, outline, objectIds: [], notes: "" });
const surface = {
  widthM: 4,
  heightM: 2.25,
  position: { x: 0, y: 2, z: 0 },
  rotationDegrees: { x: 0, y: 0, z: 0 },
};
const evidence = {
  kind: "explicit-input" as const,
  reference: "Authored numeric input, no equipment model",
};
const projection = () => ({
  surface: structuredClone(surface),
  throwRatio: { min: 1.2, max: 2, evidence },
  lensPosition: { x: 0, y: 2, z: 6 },
});

describe("original reference experiences", () => {
  for (const sample of [museum, immersive, exhibition, festival, retail])
    it(`computes ${sample.scene.title} without scene mutation`, () => {
      const scene = sceneSchema.parse(sample.scene),
        before = JSON.stringify({ scene, plan: sample.plan });
      const journeys = analyzeJourneys(sample.plan, scene),
        stands = analyzeExhibition(sample.plan, scene, sample.options);
      expect(journeys.routes.map((r) => r.lengthM)).toEqual(
        sample.expected.routeLengthsM,
      );
      expect(stands.utilization.venueAreaM2).toBe(sample.expected.venueAreaM2);
      expect(stands.utilization.allocatedAreaM2).toBe(
        sample.expected.allocatedAreaM2,
      );
      expect(surfaceGeometry(sample.av.surface).areaM2).toBe(
        sample.expected.screenAreaM2,
      );
      expect(
        projectionGeometry(
          sample.av.projection as ReturnType<typeof projection>,
        ).distanceRangeM,
      ).toEqual(sample.expected.throwRangeM);
      expect(ledSurface({ ...sample.av.led, evidence }).areaM2).toBe(
        sample.expected.ledAreaM2,
      );
      expect(
        experienceHandoff(sample.plan, scene)["av-equipment.csv"],
      ).toContain("unknown");
      expect(
        sample.plan.equipment.every(
          (e) => e.ratedWatts === null && e.powerSource === "unknown",
        ),
      ).toBe(true);
      expect(JSON.stringify({ scene, plan: sample.plan })).toBe(before);
      expect(analyzeJourneys(sample.plan, scene)).toEqual(journeys);
    });
});
describe("route topology and circulation geometry", () => {
  it("keeps sub-tolerance route contacts finite rather than dividing squared underflow", () => {
    const { scene, plan } = empty();
    plan.routes = [
      route("tiny-a", [point(0, 0), point(1e-200, 0)]),
      route("tiny-b", [point(0, 0), point(0, 1e-200)]),
    ];
    const a = analyzeJourneys(plan, scene),
      contact = a.intersections[0];
    expect(contact.kind).toBe("touch");
    expect(
      [
        ...contact.chainageA,
        ...contact.chainageB,
        ...contact.points.flatMap((p) => [p.x, p.z]),
      ].every(Number.isFinite),
    ).toBe(true);
    expect(a.routePairs[0].centrelineGapM).toBe(0);
  });
  it("distinguishes crossing, touching, reversed overlap and parallel separation", () => {
    expect(
      segmentContact(point(-1, 0), point(1, 0), point(0, -1), point(0, 1)),
    ).toMatchObject({
      kind: "crossing",
      a: [0.5, 0.5],
      b: [0.5, 0.5],
      points: [point(0, 0)],
    });
    expect(
      segmentContact(point(0, 0), point(2, 0), point(2, 0), point(2, 2))?.kind,
    ).toBe("touch");
    expect(
      segmentContact(point(0, 0), point(4, 0), point(3, 0), point(1, 0)),
    ).toMatchObject({ kind: "overlap", a: [0.25, 0.75], b: [0, 1] });
    expect(
      segmentContact(point(0, 0), point(4, 0), point(0, 1), point(4, 1)),
    ).toBeNull();
    expect(
      segmentContact(point(0, 0), point(0, 0), point(-1, 0), point(1, 0)),
    ).toMatchObject({ kind: "touch", a: [0, 0], b: [0.5, 0.5] });
    expect(
      segmentContact(point(0, 2), point(0, 2), point(-1, 0), point(1, 0)),
    ).toBeNull();
  });
  it("retains cumulative waypoint chainage and entry/exit distances including repeats", () => {
    const { scene, plan } = source();
    plan.routes = [
      route("walk", [
        point(-9, -2),
        point(-9, -2),
        point(-2, -2),
        point(9, -2),
      ]),
    ];
    const r = analyzeJourneys(plan, scene).routes[0];
    expect(r.waypoints.map((w) => w.chainageM)).toEqual([0, 0, 7, 18]);
    expect(r.poiConnections).toMatchObject([
      { pointId: "entry", startDistanceM: 0, endDistanceM: 18 },
      { pointId: "exit", startDistanceM: 18, endDistanceM: 0 },
    ]);
    expect(r.visits.map((v) => [v.zoneId, v.startM, v.endM])).toEqual([
      ["zone-0", 1, 5],
      ["zone-1", 5, 13],
      ["zone-2", 13, 17],
    ]);
  });
  it("finds all positive-length visits through a concave zone instead of sampling endpoints", () => {
    const { scene, plan } = empty();
    plan.zones = [zone("u", exhibition.options.venue) as any];
    plan.routes = [route("across", [point(-9, 3), point(9, 3)])];
    const r = analyzeJourneys(plan, scene).routes[0];
    expect(r.visits).toEqual([
      { zoneId: "u", startM: 1, endM: 6, location: "inside" },
      { zoneId: "u", startM: 12, endM: 17, location: "inside" },
    ]);
    expect(r.startZoneIds).toEqual([]);
    expect(r.endZoneIds).toEqual([]);
  });
  it("separates boundary travel from interior dwell and includes endpoint boundary relationships", () => {
    const { scene, plan } = empty();
    plan.zones = [zone("square", rect(-2, -2, 4, 4)) as any];
    plan.routes = [route("edge", [point(-2, -2), point(2, -2)])];
    const r = analyzeJourneys(plan, scene).routes[0];
    expect(r.visits).toEqual([
      { zoneId: "square", startM: 0, endM: 4, location: "boundary" },
    ]);
    expect(r.startZoneIds).toEqual(["square"]);
    expect(r.endZoneIds).toEqual(["square"]);
  });
  it("reports self crossings and adjacent backtracking but not ordinary polyline vertices", () => {
    const { scene, plan } = empty();
    plan.routes = [
      route("bow", [point(-2, -2), point(2, 2), point(-2, 2), point(2, -2)]),
    ];
    expect(analyzeJourneys(plan, scene).intersections).toMatchObject([
      {
        a: "bow",
        b: "bow",
        segmentA: 0,
        segmentB: 2,
        kind: "crossing",
        points: [point(0, 0)],
      },
    ]);
    plan.routes = [route("reverse", [point(0, 0), point(3, 0), point(1, 0)])];
    expect(analyzeJourneys(plan, scene).intersections[0].kind).toBe("overlap");
    plan.routes = [
      route("loop", [point(0, 0), point(2, 0), point(2, 2), point(0, 0)]),
    ];
    expect(analyzeJourneys(plan, scene).intersectionCount).toBe(0);
  });
  it("flags parallel assumed-width corridors even when centrelines do not intersect", () => {
    const { scene, plan } = empty();
    plan.routes = [
      route("a", [point(-4, 0), point(4, 0)]),
      route("b", [point(-4, 1), point(4, 1)]),
    ];
    const a = analyzeJourneys(plan, scene);
    expect(a.intersectionCount).toBe(0);
    expect(a.routePairs).toEqual([
      {
        a: "a",
        b: "b",
        centrelineGapM: 1,
        halfWidthSumM: 2,
        corridorRelationship: "overlap",
      },
    ]);
    plan.routes[1].points = [point(-4, 2), point(4, 2)];
    expect(
      analyzeJourneys(plan, scene).routePairs[0].corridorRelationship,
    ).toBe("touch");
    plan.routes[1].points = [point(-4, 3), point(4, 3)];
    expect(
      analyzeJourneys(plan, scene).routePairs[0].corridorRelationship,
    ).toBe("separate");
  });
  it("checks the entire route corridor against rotated objects and preserves provenance", () => {
    const { scene, plan } = source();
    plan.zones = [];
    plan.equipment = [];
    plan.sequence = [];
    plan.pointsOfInterest = [];
    scene.objects = [
      {
        ...scene.objects[0],
        position: { x: 0, y: 1, z: 1.25 },
        rotation: { x: 0, y: 90, z: 0 },
        size: { width: 1, depth: 1, height: 2 },
        provenance: "visual only",
      },
    ];
    plan.routes = [route("walk", [point(-5, 0), point(5, 0)])];
    expect(analyzeJourneys(plan, scene).routes[0].conflicts).toMatchObject([
      {
        clearanceM: 0.75,
        corridorIntersects: true,
        centrelineIntersects: false,
        provenance: "visual only",
      },
    ]);
    scene.objects[0].rotation.x = 30;
    expect(
      analyzeJourneys(plan, scene).routes[0].conflicts[0].approximation,
    ).toBe("conservative AABB");
    scene.objects[0].visible = false;
    expect(analyzeJourneys(plan, scene).routes[0].conflicts).toEqual([]);
  });
  it("keeps stationary routes finite and has no positive-length zone visit", () => {
    const { scene, plan } = empty();
    plan.zones = [zone("a", rect(-1, -1, 2, 2)) as any];
    plan.routes = [route("still", [point(0, 0), point(0, 0)])];
    expect(analyzeJourneys(plan, scene).routes[0]).toMatchObject({
      lengthM: 0,
      visits: [],
      startZoneIds: ["a"],
      endZoneIds: ["a"],
    });
  });
  it("bounds computation and truncates contact details without losing counts", () => {
    const { scene, plan } = empty();
    plan.routes = Array.from({ length: 50 }, (_, i) =>
      route("r" + i, [point(-1, 0), point(1, 0)]),
    );
    const a = analyzeJourneys(plan, scene);
    expect(a.intersectionCount).toBe(1225);
    expect(a.intersections).toHaveLength(1000);
    expect(a.intersectionsTruncated).toBe(true);
    expect(a.routePairCount).toBe(1225);
    expect(a.routePairs).toHaveLength(1000);
    expect(a.routePairsTruncated).toBe(true);
    plan.routes = Array.from({ length: 50 }, (_, i) =>
      route(
        "r" + i,
        Array.from({ length: 200 }, (_, j) => point(j / 100, 0)),
      ),
    );
    expect(() => analyzeJourneys(plan, scene)).toThrow(/budget/);
  });
});
describe("stand boundaries, adjacency, dwell dimensions and equipment", () => {
  it("rejects vertex-only containment across a concave venue notch", () => {
    const scene = sceneSchema.parse(exhibition.scene),
      a = analyzeExhibition(exhibition.plan, scene, exhibition.options);
    expect(a.stands[0]).toMatchObject({
      areaM2: 16,
      insideVenueM2: 4,
      withinVenue: false,
    });
    expect(a.routes[0]).toMatchObject({
      lengthM: 8,
      withinVenueM: 2,
      withinVenue: false,
    });
    expect(a.utilization.allocatedAreaM2).toBe(20);
  });
  it("uses union area, subtracts holes and clips outside allocations", () => {
    const { scene, plan } = empty();
    plan.zones = [
      zone("left", rect(-3, -3, 1, 6)),
      zone("right", rect(2, -3, 1, 6)),
      zone("bottom", rect(-2, -3, 4, 1)),
      zone("top", rect(-2, 2, 4, 1)),
    ] as any;
    expect(
      analyzeExhibition(plan, scene, { venue: rect(-4, -4, 8, 8) }).utilization,
    ).toMatchObject({
      venueAreaM2: 64,
      allocatedAreaM2: 20,
      unallocatedAreaM2: 44,
    });
    plan.zones = [
      zone("a", rect(-2, -2, 4, 4)),
      zone("b", rect(0, -2, 4, 4)),
    ] as any;
    const a = analyzeExhibition(plan, scene, { venue: rect(-3, -3, 6, 6) });
    expect(a.utilization).toMatchObject({
      summedStandAreaM2: 32,
      allocatedAreaM2: 20,
      venueAreaM2: 36,
    });
    expect(a.relationships[0]).toMatchObject({
      relationship: "overlap",
      overlapAreaM2: 8,
      gapM: 0,
    });
  });
  it("distinguishes shared edges, point contacts and separated zones", () => {
    const { scene, plan } = empty();
    plan.zones = [
      zone("a", rect(0, 0, 2, 2)),
      zone("b", rect(2, 0, 2, 2)),
      zone("c", rect(2, 2, 2, 2)),
      zone("d", rect(-4, 0, 2, 2)),
    ] as any;
    const a = analyzeExhibition(plan, scene);
    expect(
      a.relationships.find((r) => r.a === "a" && r.b === "b"),
    ).toMatchObject({
      relationship: "edge-touch",
      sharedBoundaryM: 2,
      overlapAreaM2: 0,
    });
    expect(
      a.relationships.find((r) => r.a === "a" && r.b === "c")?.relationship,
    ).toBe("point-touch");
    expect(
      a.relationships.find((r) => r.a === "a" && r.b === "d"),
    ).toMatchObject({ relationship: "separate", gapM: 2 });
  });
  it("reports dwell world extents rather than inventing a usable rectangular area", () => {
    const { scene, plan } = empty();
    plan.zones = [
      zone(
        "dwell",
        [
          point(0, 0),
          point(3, 0),
          point(3, 1),
          point(1, 1),
          point(1, 3),
          point(0, 3),
        ],
        "dwell",
      ) as any,
    ];
    expect(analyzeExhibition(plan, scene).dwellAreas[0]).toMatchObject({
      areaM2: 5,
      widthM: 3,
      depthM: 3,
      perimeterM: 12,
      boundsType: "world-axis extents",
    });
  });
  it("checks the whole equipment footprint and uses world positions without parent double transforms", () => {
    const { scene, plan } = source();
    plan.routes = [];
    plan.pointsOfInterest = [];
    plan.sequence = [];
    plan.zones = [zone("a", rect(-2, -2, 4, 4)) as any];
    scene.objects = scene.objects.slice(0, 2);
    scene.objects[0].position = { x: 0, y: 1, z: 0 };
    scene.objects[1].parentId = scene.objects[0].id;
    scene.objects[1].position = { x: 1.5, y: 1, z: 0 };
    plan.equipment = plan.equipment
      .slice(0, 2)
      .map((e) => ({ ...e, zoneId: "a" }));
    const a = analyzeExhibition(plan, scene);
    expect(a.equipment[0].withinAssignedZone).toBe(true);
    expect(a.equipment[1].withinAssignedZone).toBe(false);
    expect(a.equipment[1].position).toEqual(scene.objects[1].position);
    expect(a.equipment[1].provenance).toBe("visual only");
    expect(a.graphics[0]).toMatchObject({
      widthM: 2,
      heightM: 2.4,
      faceAreaM2: 4.8,
      measurement: "local bounding face",
    });
  });
  it("aligns rotated grids, negative coordinates and explicit offsets without moving geometry", () => {
    expect(
      venueGridPoint(point(0, -2), point(0, 0), 1, 90).offsetM,
    ).toBeCloseTo(0, 12);
    expect(venueGridPoint(point(-1.2, -0.4), point(0, 0), 1)).toMatchObject({
      snapped: point(-1, 0),
    });
    expect(venueGridPoint(point(2, 3), point(2, 3), 0.001, 45)).toEqual({
      snapped: point(2, 3),
      offsetM: 0,
    });
  });
  it("keeps small and large metric areas finite and does not round source geometry", () => {
    const { scene, plan } = empty();
    plan.zones = [zone("tiny", rect(0, 0, 0.001, 0.002)) as any];
    expect(analyzeExhibition(plan, scene).stands[0].areaM2).toBeCloseTo(
      0.000002,
      12,
    );
    scene.bounds = { width: 10000, depth: 10000, height: 10 };
    plan.zones = [zone("huge", rect(-5000, -5000, 10000, 10000)) as any];
    expect(analyzeExhibition(plan, scene).utilization.fraction).toBe(1);
  });
  it("retains millimetre dwell-area precision at large negative coordinates", () => {
    const { scene, plan } = empty();
    scene.bounds = { width: 10000, depth: 10000, height: 10 };
    plan.zones = [
      zone("small-offset", rect(-4999, -4999, 0.001, 0.002), "dwell") as any,
    ];
    expect(analyzeExhibition(plan, scene).dwellAreas[0].areaM2).toBeCloseTo(
      0.000002,
      12,
    );
  });
  it("checks finite-width route containment against the venue boundary", () => {
    const { scene, plan } = empty();
    plan.routes = [route("near-edge", [point(-3, 2.5), point(3, 2.5)], 2)];
    expect(
      analyzeExhibition(plan, scene, { venue: rect(-4, -3, 8, 6) }).routes[0],
    ).toMatchObject({
      withinVenue: true,
      boundaryDistanceM: 0.5,
      assumedCorridorWithinVenue: false,
    });
    plan.routes = [route("central", [point(-2, 0), point(2, 0)], 2)];
    expect(
      analyzeExhibition(plan, scene, { venue: rect(-4, -3, 8, 6) }).routes[0]
        .assumedCorridorWithinVenue,
    ).toBe(true);
  });
  it("preserves distance and area through translation, yaw, reflection and metric scaling", () => {
    for (const scale of [0.001, 1, 10])
      for (const mirror of [-1, 1]) {
        const { scene, plan } = empty();
        scene.bounds = { width: 10000, depth: 10000, height: 10 };
        const transform = (p: { x: number; z: number }) => {
          const v = rotate(
            { x: p.x * scale * mirror, y: 0, z: p.z * scale },
            { x: 0, y: 37, z: 0 },
          );
          return { x: v.x - 123, z: v.z + 77 };
        };
        plan.zones = [
          zone("a", rect(-2, -2, 4, 4).map(transform)),
          zone("b", rect(0, -2, 4, 4).map(transform)),
        ] as any;
        plan.routes = [
          route("walk", [point(-4, 0), point(4, 0)].map(transform), 2 * scale),
        ];
        plan.grid.spacing = scale;
        const a = analyzeExhibition(plan, scene, {
          venue: rect(-5, -5, 10, 10).map(transform),
        });
        expect(a.utilization.allocatedAreaM2).toBeCloseTo(
          24 * scale * scale,
          7,
        );
        expect(a.relationships[0].overlapAreaM2).toBeCloseTo(
          8 * scale * scale,
          7,
        );
        expect(analyzeJourneys(plan, scene).routes[0].lengthM).toBeCloseTo(
          8 * scale,
          9,
        );
      }
  });
  it("rejects malformed scenes, duplicate references, degenerate venues and invalid grid inputs", () => {
    const { scene, plan } = source();
    expect(() =>
      analyzeExhibition(plan, scene, {
        venue: [point(0, 0), point(1, 1), point(2, 2)],
      }),
    ).toThrow();
    expect(() =>
      analyzeExhibition(plan, scene, { gridRotationDegrees: NaN }),
    ).toThrow();
    expect(() => venueGridPoint(point(0, 0), point(0, 0), 0)).toThrow();
    expect(() => venueGridPoint(point(0, 0), point(0, 0), 1e-320)).toThrow();
    expect(() => venueGridPoint(point(Infinity, 0), point(0, 0), 1)).toThrow();
    scene.objects[0].position.x = NaN;
    expect(() => analyzeJourneys(plan, scene)).toThrow();
    scene.objects[0].position.x = 0;
    for (const change of [
      (o: (typeof scene.objects)[number]) => (o.size.width = -1),
      (o: (typeof scene.objects)[number]) => (o.rotation.x = Number.MAX_VALUE),
      (o: (typeof scene.objects)[number]) => (o.position.x = Number.MAX_VALUE),
    ]) {
      const bad = structuredClone(scene);
      change(bad.objects[0]);
      expect(() => analyzeJourneys(plan, bad)).toThrow(/bounds/);
    }
    scene.objects.push({ ...scene.objects[0] });
    expect(() => analyzeExhibition(plan, scene)).toThrow(/unique/);
  });
});
describe("explicit-input audiovisual geometry", () => {
  it("preserves inclusive throw limits after compound rotations", () => {
    for (const rotationDegrees of [
      { x: 13, y: 37, z: -17 },
      { x: 45, y: 45, z: 45 },
      { x: 89, y: -23, z: 71 },
    ])
      for (const ratio of [1.2, 2]) {
        const p = projection();
        p.surface.rotationDegrees = rotationDegrees;
        const v = rotate({ x: 0, y: 0, z: 4 * ratio }, rotationDegrees);
        p.lensPosition = { x: v.x, y: v.y + 2, z: v.z };
        expect(projectionGeometry(p).withinInputRatioRange).toBe(true);
      }
  });
  it("calculates local surface corners, physical aspect and area", () => {
    const a = surfaceGeometry(surface);
    expect(a.areaM2).toBe(9);
    expect(a.aspectRatio).toBeCloseTo(16 / 9, 12);
    expect(a.corners[0]).toEqual({ x: -2, y: 0.875, z: 0 });
    expect(a.normal).toEqual({ x: 0, y: 0, z: 1 });
    expect(a.diagonalM).toBe(Math.hypot(4, 2.25));
  });
  it("uses proper inverse ZYX rotations for tilted surface views and equipment positioning", () => {
    const rotationDegrees = { x: 35, y: 60, z: -25 },
      position = { x: 3, y: 4, z: -2 };
    const a = rotate({ x: 0, y: 0, z: 8 }, rotationDegrees),
      viewer = { x: a.x + 3, y: a.y + 4, z: a.z - 2 };
    const r = viewingAnalysis(viewer, {
      ...surface,
      position,
      rotationDegrees,
    });
    expect(r.distanceM).toBeCloseTo(8, 12);
    expect(r.incidenceDegrees).toBeCloseTo(0, 5);
    expect(r.horizontalSpanDegrees).toBeCloseTo(28.0724869359, 8);
    expect(r.side).toBe("front");
    const p = projection();
    p.surface = { ...p.surface, position, rotationDegrees };
    p.lensPosition = viewer;
    expect(projectionGeometry(p).withinInputRatioRange).toBe(true);
    const corners = surfaceGeometry(p.surface).corners;
    expect(
      Math.hypot(
        corners[0].x - corners[1].x,
        corners[0].y - corners[1].y,
        corners[0].z - corners[1].z,
      ),
    ).toBeCloseTo(4, 12);
  });
  it("keeps coplanar/zero and back-side views explicit, never a viewing-quality pass", () => {
    expect(viewingAnalysis(surface.position, surface)).toMatchObject({
      distanceM: 0,
      incidenceDegrees: null,
      horizontalSpanDegrees: null,
      verticalSpanDegrees: null,
      side: "coplanar",
    });
    expect(viewingAnalysis({ x: 0, y: 2, z: -8 }, surface)).toMatchObject({
      incidenceDegrees: 180,
      side: "back",
    });
    expect(
      viewingAnalysis({ x: 4, y: 2, z: 4 }, surface).incidenceDegrees,
    ).toBeCloseTo(45, 10);
  });
  it("uses input throw limits with no lens-shift or off-axis compatibility inference", () => {
    const p = projection(),
      a = projectionGeometry(p);
    expect(a.distanceRangeM).toEqual({ min: 4.8, max: 8 });
    expect(a.impliedOnAxisThrowRatio).toBe(1.5);
    expect(a.withinInputRatioRange).toBe(true);
    expect(a.onAxisLensPositions.front).toEqual({
      min: { x: 0, y: 2, z: 4.8 },
      max: { x: 0, y: 2, z: 8 },
    });
    p.lensPosition.x = 1;
    expect(projectionGeometry(p)).toMatchObject({
      onAxis: false,
      impliedOnAxisThrowRatio: null,
      withinInputRatioRange: null,
    });
    p.lensPosition = { x: 0, y: 2, z: 9 };
    expect(projectionGeometry(p).withinInputRatioRange).toBe(false);
    p.lensPosition.z = -6;
    expect(projectionGeometry(p)).toMatchObject({
      side: "back",
      withinInputRatioRange: true,
    });
  });
  it("fits supplied image ratios without stretching or cropping", () => {
    expect(
      fitImage({ widthM: 4, heightM: 3 }, { width: 16, height: 9 }),
    ).toEqual({
      widthM: 4,
      heightM: 2.25,
      horizontalUnusedM: 0,
      verticalUnusedM: 0.75,
      areaM2: 9,
    });
    expect(
      fitImage({ widthM: 4, heightM: 3 }, { width: 1, height: 1 }),
    ).toEqual({
      widthM: 3,
      heightM: 3,
      horizontalUnusedM: 1,
      verticalUnusedM: 0,
      areaM2: 9,
    });
  });
  it("tiles supplied LED cabinets and keeps unknown resolution/pixel pitch null", () => {
    const input = {
      columns: 6,
      rows: 4,
      cabinetWidthM: 0.5,
      cabinetHeightM: 0.5,
      pixelsPerCabinet: { width: 256, height: 256 },
      evidence,
    };
    expect(ledSurface(input)).toMatchObject({
      widthM: 3,
      heightM: 2,
      areaM2: 6,
      cabinetCount: 24,
      resolution: { width: 1536, height: 1024 },
      pixelPitchMm: { x: 1.953125, y: 1.953125 },
    });
    expect(ledSurface({ ...input, pixelsPerCabinet: null })).toMatchObject({
      resolution: null,
      pixelPitchMm: null,
    });
    expect(() => ledSurface({ ...input, columns: 1.5 })).toThrow();
    expect(() => ledSurface({ ...input, columns: 10000, rows: 10000 })).toThrow(
      /budget/,
    );
  });
  it("requires explicit evidence and rejects invalid, overflowing and extra specification inputs", () => {
    expect(() =>
      projectionGeometry({
        ...projection(),
        throwRatio: { min: 2, max: 1, evidence },
      }),
    ).toThrow(/reversed/);
    expect(() =>
      projectionGeometry({
        ...projection(),
        throwRatio: {
          min: 1,
          max: 2,
          evidence: { kind: "manufacturer", reference: "" },
        },
      }),
    ).toThrow();
    expect(() => surfaceGeometry({ ...surface, widthM: 0 })).toThrow();
    expect(() => surfaceGeometry({ ...surface, widthM: Infinity })).toThrow();
    expect(() =>
      surfaceGeometry({ ...surface, rotationDegrees: { x: NaN, y: 0, z: 0 } }),
    ).toThrow();
    expect(() =>
      projectionGeometry({ ...projection(), inventedLumens: 2000 } as any),
    ).toThrow();
    expect(() =>
      fitImage({ widthM: 4, heightM: 3 }, { width: 0, height: 1 }),
    ).toThrow();
    expect(() =>
      fitImage({ widthM: 4, heightM: 3 }, { width: 1e-320, height: 1e-320 }),
    ).toThrow();
  });
});
