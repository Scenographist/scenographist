import { expect, it } from "vitest";
import type { SceneLog, SceneOp } from "@shared/scene";
import { replayed } from "./stale-proposal";

const entry = (revision: number, ...ops: object[]) => ({ revision, ops: ops as SceneOp[] }) as SceneLog;
const at = (x: number) => ({ x, y: 0, z: 0 }), bench = { id: "bench", name: "Bench", position: at(0), visible: true };

it("finds the old place of an object in the edits before, and none for one that was there before the list begins", () => {
  const log = [
    entry(1, { type: "add", object: bench }, { type: "add", object: { ...bench, id: "gone" } }),
    entry(2, { type: "move", id: "bench", position: at(1) }, { type: "move", id: "older", position: at(9) }, { type: "remove", id: "gone" }),
    entry(3, { type: "move", id: "bench", position: at(2) }),
  ];
  expect(replayed(log, 2)).toEqual([{ ...bench, position: at(1), provenance: "exact" }]);
  expect(replayed(log.slice(1), 2)).toEqual([]);
});
