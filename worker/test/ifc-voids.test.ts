// The default BIM file cuts openings out of their walls (#566).
import { describe, expect, it } from "vitest";
import { ifcVoidScene, voidExpectations } from "../../tests/fixtures/exports/ifc-voids";
import { ifcSiteScene, site } from "../../tests/fixtures/exports/ifc-site";
import { ifcGuid, writeIfc, writeIfcScheduleMap } from "../services/export/ifc";
import { inspectSiteOpenings, readOpenings } from "../services/export/ifc-site";
import { planPackage } from "../services/export/manifest";
import { contributor, type ExportContext } from "../services/export/registry";

const at = "2026-12-23T00:00:00.000Z";
const count = (text: string, entity: string) => text.match(new RegExp(`=${entity}\\(`, "g"))?.length ?? 0;

describe("default BIM file", () => {
  it("writes authored walls as IfcWall and their openings as voids, with the IDs earlier files used", () => {
    const scene = ifcVoidScene(), text = writeIfc(scene, at, undefined, 2);
    expect(count(text, "IFCWALL")).toBe(5);
    expect(count(text, "IFCOPENINGELEMENT")).toBe(5);
    expect(count(text, "IFCRELVOIDSELEMENT")).toBe(5);
    expect(count(text, "IFCMAPCONVERSION")).toBe(0);
    for (const id of voidExpectations.walls) expect(text).toContain(`IFCWALL('${ifcGuid(`${scene.id}:object:${id}`)}'`);
    expect(Object.fromEntries(readOpenings(scene).hosted)).toEqual(voidExpectations.voids);
  });

  it("keeps what it cannot cut as a labelled proxy, and names it before export", () => {
    const scene = ifcVoidScene();
    const plan = (profile?: number) => planPackage(scene, "bim", { ifc: { profile } });
    const { warnings, files } = plan(2);
    expect(warnings).toContain("niche: bounding-box proxy; opening must stay inside the wall face and pass through its depth.");
    expect(warnings).toContain("part-cut: bounding-box proxy; niche is not cut out of it.");
    expect(warnings).toContain("loose: bounding-box proxy; qualified opening requires a visible, exact wall and exact opening.");
    expect(warnings.filter((w) => /^(wall|turned|along-z|plain|turned-door):/.test(w))).toEqual([]);
    expect(warnings).toContainEqual(expect.stringMatching(/^IFC writes authored walls as IfcWall/));
    expect(files.find((f) => f.path === "bim/scene.ifc")!.fidelity).toBe("visual_only");
    scene.objects = scene.objects.filter((o) => !voidExpectations.proxies.includes(o.id));
    expect(plan(2).files.find((f) => f.path === "bim/scene.ifc")!.fidelity).toBe("exact");
    expect(plan().files.find((f) => f.path === "bim/scene.ifc")!.fidelity).toBe("visual_only");
    expect(writeIfcScheduleMap(scene, 2)).toContain("IfcOpeningElement");
  });

  it("writes a package queued before this profile as it was", async () => {
    const scene = ifcSiteScene(), writer = contributor("ifc")!;
    const bytes = async (options: Record<string, unknown>) => {
      const ctx = { userId: "u", sceneId: scene.id, scene, options, env: {} } as unknown as ExportContext;
      return writer.write("bim/scene.ifc", scene, await writer.load!(ctx), ctx);
    };
    const legacy = await bytes({});
    expect(legacy).toBe(writeIfc(scene, legacyTime(legacy as string)));
    expect(count(legacy as string, "IFCWALL")).toBe(0);
    expect(count((await bytes({ ifcWriterProfile: 2 })) as string, "IFCRELVOIDSELEMENT")).toBe(1);
    // With a datum, the older profile classes only walls that have an opening.
    scene.objects.push({ ...structuredClone(scene.objects[0]), id: "bare", position: { x: 0, y: 1.5, z: 4 } });
    expect(count((await bytes({ ifcSite: site })) as string, "IFCWALL")).toBe(1);
    expect(count((await bytes({ ifcSite: site, ifcWriterProfile: 2 })) as string, "IFCWALL")).toBe(2);
  });

  it("still refuses a site file with an opening it cannot cut", () => {
    expect(() => inspectSiteOpenings(ifcVoidScene())).toThrow("niche: opening must stay inside");
    expect(() => writeIfc(ifcVoidScene(), at, site, 2)).toThrow("niche");
  });
});
const legacyTime = (text: string) => `${/FILE_NAME\('[^']*','([^']+)'/.exec(text)![1]}.000Z`;
