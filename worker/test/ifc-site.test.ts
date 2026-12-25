import { expect, it } from "vitest";
import { ifcSiteScene, site } from "../../tests/fixtures/exports/ifc-site";
import { ifcGuid, writeIfc } from "../services/export/ifc";
import { inspectSiteOpenings, sceneToSite, siteToScene } from "../services/export/ifc-site";

it("writes explicit IFC4 wall/void identity, preserves model units and round-trips four control points", () => {
  const scene = ifcSiteScene();
  const write = () => writeIfc(scene, "2026-12-21T00:00:00.000Z", site);
  const before = write();
  expect(before).toContain("IFCMAPCONVERSION(");
  expect(before).toContain("IFCRELVOIDSELEMENT(");
  expect(before).toContain("IFCWALL(");
  const opening = ifcGuid(scene.id + ":object:door-opening");
  expect(before).toContain("IFCOPENINGELEMENT('" + opening);
  scene.objects[1].name = "Renamed";
  expect(write()).toContain("IFCOPENINGELEMENT('" + opening);
  for (const control of [{ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 1 }, { x: 0, y: 3, z: 0 }]) {
    const back = siteToScene(site, sceneToSite(site, control));
    for (const dim of ["x", "y", "z"] as const) expect(back[dim]).toBeCloseTo(control[dim], 8);
  }
  expect(sceneToSite(site, { x: 1, y: 0, z: 0 })).toEqual({ x: 500000 + Math.sqrt(3) / 2 * 1.0002, y: 4500000.5001, z: 110 });
});

it("holds visual proxies, misaligned openings, undersized bores and overlaps", () => {
  const a = ifcSiteScene();
  a.objects[0].provenance = "visual only";
  expect(() => inspectSiteOpenings(a)).toThrow("exact wall");
  const b = ifcSiteScene();
  b.objects[1].rotation.y = 1;
  expect(() => inspectSiteOpenings(b)).toThrow("axes");
  const c = ifcSiteScene();
  c.objects[1].size.depth = 0.29;
  expect(() => inspectSiteOpenings(c)).toThrow("pass through");
  const d = ifcSiteScene();
  d.objects.push({ ...structuredClone(d.objects[1]), id: "overlap" });
  expect(() => inspectSiteOpenings(d)).toThrow("overlap");
});

it("gives an opening no material of its own, as IFC4 requires, and keeps the wall's", () => {
  const scene = ifcSiteScene();
  for (const o of scene.objects) o.material = "oak";
  const text = writeIfc(scene, "2026-12-21T00:00:00.000Z", site);
  const id = (type: string) => text.match(new RegExp(`(#\\d+)=${type}\\(`))![1];
  const associated = Array.from(text.matchAll(/=IFCRELASSOCIATESMATERIAL\((?:'[^']*'|[^'(])*\(([^)]*)\)/g)).flatMap((m) => m[1].split(","));
  expect(associated).toEqual([id("IFCWALL")]);
  // The scene's choice is still written as a property of the wall and of the opening.
  expect(text.match(/'MaterialName'/g)).toHaveLength(2);
});
