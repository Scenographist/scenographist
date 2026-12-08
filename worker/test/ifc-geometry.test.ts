import { describe, expect, it } from "vitest";
import type { Scene, SceneObject } from "../../shared/scene";
import { obj } from "./lens-helpers";
import { writeIfc, ifcGuid } from "../services/export/ifc";
import {
  ifcGeometry,
  inspectIfc,
  ifcWarnings,
  ifcFidelity,
} from "../services/export/ifc-geometry";
const scene = (objects: SceneObject[]): Scene => ({
  id: "ifc",
  projectId: "p",
  title: "IFC tests",
  discipline: "architecture",
  revision: 1,
  bounds: { width: 24, depth: 18, height: 12 },
  settings: {},
  objects,
});
const area = (points: number[][]) =>
  Math.abs(
    points.reduce((n, p, i) => {
      const q = points[(i + 1) % points.length];
      return n + p[0] * q[1] - q[0] * p[1];
    }, 0) / 2,
  );

describe("bounded IFC parametric geometry", () => {
  it("reconstructs the ramp wedge and stair/landing solids rather than their enclosing box", () => {
    const ramp = obj("r", {
        kind: "ramp",
        size: { width: 2, depth: 3, height: 1 },
      }),
      stair = obj("s", {
        kind: "stair",
        params: { riser: 0.2, going: 0.3 },
        size: { width: 1.8, depth: 2.5, height: 1.4 },
      });
    const source = scene([ramp, stair]),
      before = structuredClone(source);
    expect(
      area(ifcGeometry(source, ramp).profile!) * ramp.size.width,
    ).toBeCloseTo(3);
    expect(
      area(ifcGeometry(source, stair).profile!) * stair.size.width,
    ).toBeCloseTo(4.032);
    const text = writeIfc(source, "2026-12-08T00:00:00Z");
    expect(text.match(/IFCARBITRARYCLOSEDPROFILEDEF/g)).toHaveLength(2);
    expect(text).toContain("authored parametric profile");
    expect(text).not.toContain("ViewDefinition [ReferenceView]");
    expect(source).toEqual(before);
  });
  it("uses exact declared stepped-platform parameters and refuses invalid or excessive profiles honestly", () => {
    const piece = obj("steps", {
      kind: "stepped_platform",
      params: { steps: 3, treadDepth: 0.4, riserHeight: 0.2, thickness: 0.018 },
      size: { width: 2, depth: 2, height: 1 },
    });
    expect(area(ifcGeometry(scene([piece]), piece).profile!) * 2).toBeCloseTo(
      2.56,
    );
    for (const bad of [
      { ...piece, params: { ...piece.params, treadDepth: 2 } },
      obj("bad", { kind: "stair", params: { riser: -1, going: 0.2 } }),
      obj("huge", { kind: "stair", params: { riser: 1e-9, going: 1e-10 } }),
    ])
      expect(ifcGeometry(scene([bad]), bad)).toMatchObject({
        kind: "proxy",
        warning: expect.any(String),
      });
  });
  it("does not promote visual geometry, unimplemented kinds or unapplied opening cuts", () => {
    const wall = obj("wall", { kind: "wall" }),
      opening = obj("opening", { kind: "opening", parentId: "wall" }),
      generated = obj("generated", {
        kind: "ramp",
        asset: "users/u/model.glb",
        provenance: "visual only",
      });
    const source = scene([
      wall,
      opening,
      generated,
      obj("figure", { kind: "figure" }),
    ]);
    for (const object of source.objects)
      expect(ifcGeometry(source, object).kind).toBe("proxy");
    expect(ifcFidelity(source)).toBe("visual_only");
    expect(ifcFidelity(scene([obj("box")]))).toBe("exact");
    expect(ifcWarnings(source).join(" ")).toMatch(/opening cuts/);
    const text = writeIfc(source);
    expect(text).toContain("generated (visual only)");
  });
  it("rejects non-finite/vanishing dimensions and cyclic/duplicate IDs rather than emitting broken IFC", () => {
    for (const object of [
      obj("x", { size: { width: 1e-9, depth: 1, height: 1 } }),
      obj("x", { rotation: { x: NaN, y: 0, z: 0 } }),
      obj("x", { rotation: { x: Number.MAX_VALUE, y: 0, z: 0 } }),
      obj("x", { position: { x: Infinity, y: 0, z: 0 } }),
    ])
      expect(() => inspectIfc(scene([object]))).toThrow(/IFC/);
    expect(() =>
      inspectIfc(
        scene([obj("a", { parentId: "b" }), obj("b", { parentId: "a" })]),
      ),
    ).toThrow(/cycle/);
    expect(() => inspectIfc(scene([obj("a"), obj("a")]))).toThrow(/unique/);
    expect(() => writeIfc(scene([]), "invalid")).toThrow(/timestamp/);
    expect(
      writeIfc(
        scene([
          obj("micro", { size: { width: 1e-6, depth: 0.001, height: 0.002 } }),
        ]),
      ),
    ).toContain("0.000001");
  });
  it("preserves source hierarchy without double-transforming world-space child poses, and keeps stable identifiers", () => {
    const source = scene([
      obj("parent", {
        position: { x: 4, y: 3, z: 2 },
        rotation: { x: 25, y: 30, z: 40 },
      }),
      obj("child", { parentId: "parent", position: { x: -2, y: 1, z: 3 } }),
    ]);
    const output = writeIfc(source, "2026-12-08T00:00:00Z");
    expect(output).toContain("IFCGROUP(");
    expect(output).toContain("IFCRELASSIGNSTOGROUP(");
    expect(output).toContain("IFCTEXT('parent')");
    expect(output).toContain("IFCCARTESIANPOINT((-2.,-3.,0.5))");
    const id = ifcGuid("ifc:object:child");
    expect(output).toContain(id);
    expect(
      writeIfc({
        ...source,
        revision: 9,
        objects: [...source.objects].reverse(),
      }),
    ).toContain(id);
    expect(ifcGuid("another:object:child")).not.toBe(id);
  });
  it("associates distinct material IDs natively, preserving full Unicode names and existing text properties", () => {
    const name = "Owner 🌳 " + "木".repeat(300),
      source = scene([
        obj("a", { material: "m" }),
        obj("b", { material: "m" }),
        obj("c", { material: "n" }),
      ]);
    source.settings["parts-materials"] = {
      locked: false,
      materials: [
        { id: "m", name, color: "#abcdef", roughness: 0.5, metalness: 0 },
        { id: "n", name, color: "#abcdef", roughness: 0.5, metalness: 0 },
      ],
    };
    const output = writeIfc(source);
    expect(output.match(/=IFCMATERIAL\(/g)).toHaveLength(2);
    expect(output.match(/=IFCRELASSOCIATESMATERIAL\(/g)).toHaveLength(2);
    expect(output).toContain("\\X4\\0001F333\\X0\\");
    expect(output).toContain("'MaterialName',$,IFCTEXT(");
    expect(output).toContain("ScheduleRowKey");
  });
});
