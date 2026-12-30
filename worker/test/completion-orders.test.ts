/** #576: a door is widened between take A and take B. */
import { part, testCompletionOrders, type Scenario } from "./completion-orders";

const door = (depth: number) => ({ type: "resize", id: "door", size: { width: 0.2, depth, height: 2.1 } });
const DOOR: Scenario = {
  kinds: ["bim", "engine"], options: {},
  seed: () => [
    part("wall", { name: "Wall" }),
    part("door", { name: "Door", kind: "opening", parentId: "wall", params: { type: "door", hinge: "left" }, position: { x: 0, y: 1.05, z: 0 }, size: { width: 0.2, depth: 0.9, height: 2.1 } }),
  ].map((object) => ({ type: "add", object })),
  revise: () => [door(1.4)],
  later: (n) => door(0.7 + n),
  expected: { bim: ["bim/scene.ifc", "bim/scene.dxf", "bim/plan.pdf"], engine: ["engine/scene.glb"] },
};

testCompletionOrders(DOOR);
