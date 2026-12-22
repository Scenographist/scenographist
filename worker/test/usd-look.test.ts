import { expect, it } from "vitest";
import { usdLookScene } from "../../tests/fixtures/exports/usd-look";
import { exportRequestSchema } from "../routes/exports";
import { contributor, type ExportContext } from "../services/export/registry";
import "../services/export/contributors";

it("issues an opt-in look layer, preserves parent identity and binds distinct preview materials", async () => {
  const scene = usdLookScene();
  const spec = contributor("usd-previs")!;
  const cameraLight = contributor("usd-cameras-lights")!;
  const body = exportRequestSchema.parse({ kind: "previs", options: { usdProfile: "look-v1" } });
  const ctx = { scene, options: body.options } as ExportContext;
  const profile = await spec.load!(ctx);
  expect(spec.plan(scene, undefined).map(f => f.path)).not.toContain("previs/looks.usda");
  expect(spec.plan(scene, profile).find(f => f.path === "previs/looks.usda")?.fidelity).toBe("visual_only");
  const files = Object.fromEntries(await Promise.all(spec.plan(scene, profile).map(async f => [f.path, String(await spec.write(f.path, scene, profile, ctx))])));
  expect(files["previs/scene.usda"]).toContain("@./looks.usda@");
  const layout = files["previs/layout.usda"];
  expect(layout).toContain('def Xform "group_object_frame_a"');
  expect(layout).toContain('def Cube "object_frame_a_2"');
  expect(layout).toContain('scenographist:parentId = "frame-a"');
  expect(layout).toContain("material:binding = </Scene/Looks/material_mat_oak>");
  expect(layout).toContain("material:binding = </Scene/Looks/material_mat_steel>");
  expect(layout).toContain("xformOp:translate = (-300, 25, 100)");
  expect(files["previs/looks.usda"]).toContain('uniform token info:id = "UsdPreviewSurface"');
  expect(files["previs/looks.usda"]).toContain("inputs:diffuseColor = (0.2158605, 0.2158605, 0.2158605)");
  expect(files["previs/looks.usda"]).toContain("inputs:roughness = 0.6");
  expect(String(await cameraLight.write("previs/lights.usda", scene, profile, ctx))).toContain('scenographist:photometry = "preview_approximation"');
});
