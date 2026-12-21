import type { Scene, SceneObjectInput, SceneOp } from "../../../shared/scene";
import { experienceOp, newExperience } from "../../../shared/lens/experience/saved";

const placement = (id: string, x: number, z: number, width: number, depth: number, height: number): SceneObjectInput => ({
  id, name: id, parentId: null, group: "set", role: "prop", kind: "box", params: {},
  position: { x, y: height / 2, z }, size: { width, depth, height }, rotation: { x: 0, y: 0, z: 0 },
  status: "blockout", asset: null, material: null, notes: null, visible: true, locked: false,
});
const outline = (x1: number, x2: number) => [
  { x: x1, z: -4.5 }, { x: x2, z: -4.5 }, { x: x2, z: 4.5 }, { x: x1, z: 4.5 },
];

export const layoutBounds = { width: 28, depth: 20, height: 8 };
export const layoutSeed: Scene = {
  id: "exhibition-hall", projectId: "project", title: "Three rooms", discipline: "stage", bounds: layoutBounds,
  revision: 7, settings: {}, objects: [],
};

export function layoutFixture(scene = layoutSeed): SceneOp[] {
  const plan = newExperience(scene, "experiential");
  plan.zones = ["west", "middle", "east"].map((id, i) => ({
    id, name: id, kind: "experience", outline: outline(-6 + 6 * i, 6 * i), objectIds: [], notes: "",
  }));
  plan.routes = [{
    id: "walking", name: "Visitor route", points: [
      { x: -3, z: -2 }, { x: 3, z: -2 }, { x: 9, z: 0 }, { x: 3, z: -2 }, { x: -3, z: -2 },
    ],
    targetWidthM: 1, assumedSpeedMps: null,
    waypointIds: ["w1", "m1", "e1", "m2", "w2"], segmentIds: ["wm", "me", "em", "mw"],
    zoneIds: ["west", "middle", "east", "middle", "west"], stopIds: ["start", "visit-1", "reveal", "visit-2", "exit"],
  }];
  const door = (id: string, host: string, x: number, z: number, width: number): SceneObjectInput => ({
    ...placement(id, x, z, 0.2, width, 2), parentId: host, kind: "opening", params: { type: "door" },
  });
  const objects: SceneObjectInput[] = [
    { ...placement("wall-west", 0, 0, 0.2, 9, 3), kind: "wall" },
    { ...placement("wall-east", 6, 0, 0.2, 9, 3), kind: "wall" },
    door("lower-door", "wall-west", 0, -2, 2.5),
    door("upper-door", "wall-west", 0, 2, 2.5),
    door("narrow-door", "wall-west", 0, 0, 0.6),
    door("east-door", "wall-east", 6, 0, 2.5),
    placement("moveable-plinth", 1.5, -2, 0.4, 0.4, 1),
    { ...placement("locked-exhibit", 2, 3.7, 0.5, 0.5, 1), locked: true },
  ];
  return [...objects.map((object): SceneOp => ({ type: "add", object })), experienceOp(plan)];
}
