import { expect, test } from "@playwright/test";
import type { CadPartSpec } from "../../shared/cad-part";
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
