import { expect, test } from "@playwright/test";
import type { SavedCadParams } from "../../shared/native-cad/saved";
import type { Scene } from "../../shared/scene";
import { fixtureOwner } from "./fixture-auth";

test.use({ hasTouch: true });

test("closes a planar sketch, refuses invalid edits and restores the saved profile", async ({ context, page }, info) => {
  test.setTimeout(210_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await fixtureOwner(context, "planar-sketch");
  const api = context.request;
  const project = await (await api.post("/api/projects", {
    data: { title: "Synthetic planar sketch", category: "stage-design", chatType: "concept" },
  })).json();
  const created = await api.post(`/api/projects/${project.id}/scenes`, {
    data: { title: "Scenic panel sketch", bounds: { width: 4, depth: 4, height: 3 } },
  });
  expect(created.status()).toBe(201);
  const scene = await created.json() as Scene;
  const savedScene = async () => await (await api.get(`/api/scenes/${scene.id}`)).json() as Scene;

  await page.goto(`/studio/${scene.id}`);
  await page.getByText("Parametric CAD", { exact: true }).press("Enter");
  await page.getByLabel("CAD input").selectOption("planar");
  const sketch = page.getByRole("region", { name: "Planar profile sketch" });
  const preview = page.getByRole("button", { name: "Preview CAD" });
  const apply = page.getByRole("button", { name: "Apply CAD" });
  await sketch.getByRole("button", { name: "Open profile" }).press("Enter");
  await expect(sketch.getByRole("status")).toContainText("Profile open");
  await expect(preview).toBeDisabled();
  await sketch.getByRole("button", { name: "Close profile" }).press("Enter");
  await preview.press("Enter");
  await expect(page.getByText("Preview volume 0.17800 m³")).toBeVisible();
  await apply.press("Enter");
  await page.getByRole("navigation", { name: "Scene outliner" }).getByRole("button", { name: "panel", exact: true }).click({ timeout: 25_000 });
  const history = page.getByRole("region", { name: "CAD recipe history" });
  await expect(history).toContainText("Current");
  const initial = await savedScene();
  const first = initial.objects[0];
  const params = first.params as SavedCadParams;
  expect(params.volumeM3).toBeCloseTo(0.178, 12);
  if (params.recipe.version !== 2) throw new Error("Expected a saved planar sketch");

  const vertex = sketch.getByRole("spinbutton", { name: "Vertex 2 U (mm)" });
  await vertex.fill("-500");
  await expect(sketch.getByRole("status")).toContainText("Edges 2 and 6 cross or touch.");
  await expect(vertex).toHaveValue("-500");
  await expect(apply).toBeDisabled();
  expect(await savedScene()).toEqual(initial);
  await sketch.getByRole("status").scrollIntoViewIfNeeded();
  const mask = [page.getByText(/@example\.test/i)];
  await page.screenshot({ path: info.outputPath("planar-crossing-desktop.png"), mask, maskColor: "#10141a" });
  await page.getByRole("button", { name: "Reset sketch draft" }).press("Enter");
  await expect(preview).toBeFocused();
  await expect(vertex).toHaveValue("2000");

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Inspector", exact: true }).tap();
  await sketch.getByText("Extrusion and pockets", { exact: true }).tap();
  const pocket = sketch.getByRole("spinbutton", { name: "Pocket pocket depth (mm)" });
  await pocket.fill("110");
  await preview.tap();
  const refusal = page.getByRole("alert").filter({ hasText: "pocket depth must be less than host thickness" });
  await expect(refusal).toBeVisible();
  await expect(pocket).toHaveValue("110");
  await expect(apply).toBeDisabled();
  expect(await savedScene()).toEqual(initial);
  await refusal.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath("planar-pocket-phone.png"), mask, maskColor: "#10141a" });

  await pocket.fill("25");
  await preview.tap();
  await expect(page.getByText("Preview volume 0.18100 m³")).toBeVisible();
  await apply.tap();
  const restore = page.getByRole("button", { name: `Restore CAD revision ${initial.revision}` });
  await expect(restore).toBeVisible({ timeout: 25_000 });
  const edited = (await savedScene()).objects[0];
  expect(edited.id).toBe(first.id);
  const editedParams = edited.params as SavedCadParams;
  expect(editedParams.featureIds).toEqual(params.featureIds);
  expect(editedParams.volumeM3).toBeCloseTo(0.181, 12);
  expect(editedParams.recipe).toMatchObject({ workplane: params.recipe.workplane, profile: params.recipe.profile });
  await restore.tap();
  await expect(pocket).toHaveValue("50", { timeout: 25_000 });
  const restored = (await savedScene()).objects[0];
  expect(restored.id).toBe(first.id);
  expect((restored.params as SavedCadParams).recipe).toEqual(params.recipe);
});
