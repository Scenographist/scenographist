import { readFile } from "node:fs/promises";
import { unzipSync, strFromU8 } from "fflate";
import { expect, test } from "@playwright/test";
import { proposeCadPart, type CadPartSpec } from "../../shared/cad-part";
import type { Scene } from "../../shared/scene";
import type { SavedCadParams } from "../../shared/native-cad/saved";
import { fixtureOwner } from "./fixture-auth";

test("Studio applies, reopens and restores a CAD recipe", async ({ page, context }) => {
  await fixtureOwner(context, "cad-recipe-history");
  const project = await (await context.request.post("/api/projects", {
    data: { title: "Recipe history", category: "stage-design", chatType: "concept" },
  })).json();
  const created = await context.request.post(`/api/projects/${project.id}/scenes`, {
    data: { title: "Recipe history scene", bounds: { width: 8, depth: 6, height: 4 } },
  });
  expect(created.status()).toBe(201);
  const scene: Scene = await created.json();
  async function read() {
    return (await (await context.request.get(`/api/scenes/${scene.id}`)).json()) as Scene;
  }

  await page.goto(`/studio/${scene.id}`);
  await page.getByText("Parametric CAD", { exact: true }).press("Enter");
  await expect(page.getByRole("button", { name: "Apply CAD" })).toBeDisabled();
  await page.getByRole("button", { name: "Preview CAD" }).press("Enter");
  await expect(page.getByText("Preview volume 0.20000 m³")).toBeVisible();
  const beforeApply = await read();
  expect(beforeApply.objects).toHaveLength(0);
  const firstRevision = beforeApply.revision + 1;
  await page.getByRole("button", { name: "Apply CAD" }).press("Enter");
  await expect(page.getByRole("region", { name: "CAD recipe history" })).toContainText(`Revision ${firstRevision}`);
  const first = (await read()).objects[0];
  const firstParams = first.params as SavedCadParams;
  expect(firstParams.featureIds).toEqual(["body"]);
  const stored = await context.request.get(`/api/assets/${first.asset}`);
  expect(stored.status()).toBe(200);
  expect((await stored.body()).subarray(0, 4).toString()).toBe("glTF");

  const cut = structuredClone(firstParams.recipe) as CadPartSpec;
  cut.components[0].subtract.push({
    id: "opening", center: { x: 0, y: 0, z: 0 }, size: { width: 0.4, height: 0.5, depth: 0.1 },
  });
  await page.getByLabel("CAD recipe JSON").fill(JSON.stringify(cut));
  await page.getByRole("button", { name: "Preview CAD" }).press("Enter");
  await expect(page.getByText("Preview volume 0.18000 m³")).toBeVisible();
  await page.getByRole("button", { name: "Apply CAD" }).press("Enter");
  await expect(page.getByRole("region", { name: "CAD recipe history" })).toContainText(`Revision ${firstRevision + 1}`);
  await page.reload();
  await page.getByRole("button", { name: "Custom panel", exact: true }).click();
  await page.getByText("CAD details", { exact: true }).press("Enter");
  const json = page.getByLabel("CAD recipe JSON");
  await expect(json).toHaveValue(/opening/);
  await page.getByRole("button", { name: `Restore CAD revision ${firstRevision}` }).press("Enter");
  await expect(page.getByRole("region", { name: "CAD recipe history" })).toContainText(`Revision ${firstRevision + 2}`);
  const restored = (await read()).objects[0];
  expect(restored.id).toBe(first.id);
  expect((restored.params as SavedCadParams).meshSha256).toBe(firstParams.meshSha256);
  expect((restored.params as SavedCadParams).recipeSha256).toBe(firstParams.recipeSha256);

  await page.getByRole("button", { name: `Restore CAD revision ${firstRevision + 1}` }).press("Enter");
  await expect(page.getByRole("region", { name: "CAD recipe history" })).toContainText(`Revision ${firstRevision + 3}`);
  const replayed = (await read()).objects[0];
  expect(replayed.id).toBe(first.id);
  expect((replayed.params as SavedCadParams).featureIds).toEqual(["body", "body:opening"]);
  expect((replayed.params as SavedCadParams).volumeM3).toBeCloseTo(0.180, 12);
});

test("downloads the STEP archive of a frozen drilled pair from Takes", async ({ page, context }, info) => {
  test.slow();
  await page.setViewportSize({ width: 1440, height: 900 });
  await fixtureOwner(context, "cad-step-take");
  const project = await (await context.request.post("/api/projects", {
    data: { title: "Drilled pair", category: "stage-design", chatType: "concept" },
  })).json();
  const scene: Scene = await (await context.request.post(`/api/projects/${project.id}/scenes`, {
    data: { title: "Drilled pair scene", bounds: { width: 8, depth: 6, height: 4 } },
  })).json();
  const spec = {
    version: 3, id: "plate", revision: 1, units: "m", kind: "plate-bore",
    width: 0.2, height: 0.1, thickness: 0.01, tolerance: 1e-7,
    chordError: 0.0001, maximumSegments: 128, bore: { id: "bore", center: [0, 0], radius: 0.01 },
    workplane: { origin: [0, 0, 0], u: [1, 0, 0], v: [0, 1, 0] },
  };
  let baseRevision = scene.revision;
  for (const [operationId, x] of [["plate-a", 0], ["plate-b", 0.3]] as const) {
    const reply = await context.request.post(`/api/scenes/${scene.id}/cad-parts/apply`, {
      data: { operationId, baseRevision, spec, position: { x, y: 0.05, z: 0.005 } },
    });
    expect(reply.status(), reply.ok() ? undefined : await reply.text()).toBe(200);
    baseRevision = (await reply.json()).sceneRevision;
  }
  const frozen = await context.request.post(`/api/scenes/${scene.id}/takes`, { data: { name: "Drilled pair STEP" } });
  expect(frozen.status()).toBe(201);
  const take = await frozen.json();
  async function openTakes() {
    await page.goto(`/studio/${scene.id}`);
    await expect(page.getByRole("button", { name: /^Expand dock/ })).toBeVisible();
    await page.getByRole("button", { name: /^Takes/ }).press("Enter");
  }
  await openTakes();
  const dialog = page.getByRole("dialog", { name: "Takes" });
  await expect(dialog).toBeVisible();
  const handoff = dialog.getByRole("region", { name: "STEP handoff" });
  await expect(handoff).toContainText("2 CAD occurrences · 1 eligible definition");
  await expect(handoff).toContainText("Independent readback · Unreviewed for this take");
  await handoff.getByText("Source features", { exact: true }).press("Enter");
  const capture = async (filename: string) => {
    await handoff.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath(filename), animations: "disabled",
      mask: [dialog.getByText(/@example\.test/)], maskColor: "#111416" });
  };
  await capture("step-desktop.png");
  const action = handoff.getByRole("button", { name: "Download STEP package" });
  const event = page.waitForEvent("download");
  await action.press("Enter");
  const download = await event;
  expect(download.suggestedFilename()).toBe("frozen-native-assembly.zip");
  const output = info.outputPath("frozen-native-assembly.zip");
  await download.saveAs(output);
  const archive = unzipSync(await readFile(output));
  expect(Object.keys(archive)).toEqual(["assembly.step", "recipe.json", "manifest.json"]);
  const manifest = JSON.parse(strFromU8(archive["manifest.json"]));
  expect(manifest.source).toMatchObject({ authority: "owned-take-snapshot", takeId: take.id, sceneRevision: baseRevision });
  expect(manifest.instances).toHaveLength(2);
  expect(manifest.definitions).toHaveLength(1);
  expect(strFromU8(archive["assembly.step"])).toContain("CYLINDRICAL_SURFACE");

  const working: Scene = await (await context.request.get(`/api/scenes/${scene.id}`)).json();
  const legacy = await context.request.post(`/api/scenes/${scene.id}/cad-parts/apply`, {
    data: { operationId: "legacy-panel", baseRevision: working.revision, spec: proposeCadPart("panel width 20cm depth 10cm height 10cm"),
      position: { x: 1, y: 0.05, z: 0 } },
  });
  expect(legacy.status(), await legacy.text()).toBe(200);
  const mixed = await context.request.post(`/api/scenes/${scene.id}/takes`, { data: { name: "Mixed CAD recipes" } });
  expect(mixed.status()).toBe(201);
  await page.setViewportSize({ width: 390, height: 844 });
  await openTakes();
  await expect(handoff).toContainText("Custom panel");
  await expect(handoff).toContainText("legacy CAD v1 requires the flat STEP export");
  await expect(action).toBeDisabled();
  await handoff.getByRole("button", { name: "View source for Custom panel" }).press("Enter");
  await expect(handoff.locator("li[id]").filter({ hasText: "Custom panel" })).toBeFocused();
  await capture("step-phone.png");
  await dialog.getByRole("button", { name: /Take \d+ · Drilled pair STEP/ }).press("Enter");
  await expect(action).toBeEnabled();
});
