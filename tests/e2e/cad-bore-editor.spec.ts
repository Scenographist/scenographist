import { expect, test } from "@playwright/test";
import type { SavedCadParams } from "../../shared/native-cad/saved";
import type { Scene } from "../../shared/scene";
import { fixtureOwner } from "./fixture-auth";

test.use({ hasTouch: true });

test("Studio keeps analytic hole dimensions across mesh levels and cancellation of a tangent draft", async ({ page, context }, info) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await fixtureOwner(context, "cad-bore-editor");
  const api = context.request;
  const project = await (await api.post("/api/projects", {
    data: { title: "Synthetic analytic hole", category: "stage-design", chatType: "concept" },
  })).json();
  const opened = await api.post(`/api/projects/${project.id}/scenes`, {
    data: { title: "Gallery plate", bounds: { width: 2, depth: 2, height: 2 } },
  });
  expect(opened.status()).toBe(201);
  const scene = await opened.json() as Scene;
  const fromServer = async () => (await (await api.get(`/api/scenes/${scene.id}`)).json()) as Scene;
  const saves: string[] = [];
  page.on("request", request => {
    if (request.method() === "POST" && new URL(request.url()).pathname === `/api/scenes/${scene.id}/cad-parts/apply`) saves.push(request.postData() ?? "");
  });
  await page.goto(`/studio/${scene.id}`);
  await page.getByText("Parametric CAD", { exact: true }).press("Enter");
  await page.getByLabel("CAD input").selectOption("hole");
  await expect(page.getByLabel("Hole diameter (mm)")).toHaveValue("200");
  await expect(page.getByLabel("Centre U (mm)")).toHaveValue("50");
  await page.getByRole("button", { name: "Preview CAD" }).press("Enter");
  const draft = page.getByRole("region", { name: "Analytic hole preview" });
  await expect(draft).toContainText("Diameter 200 mm · clearance 100 mm");
  await expect(draft).toContainText("23 circle segments · 200 triangles");
  expect((await fromServer()).objects).toHaveLength(0);
  await page.getByRole("button", { name: "Apply CAD" }).press("Enter");
  await page.getByRole("navigation", { name: "Scene outliner" }).getByRole("button", { name: "plate", exact: true }).click({ timeout: 25_000 });
  const saved = page.getByRole("region", { name: "Saved analytic hole" });
  await expect(saved).toContainText("Diameter 200 mm · clearance 100 mm", { timeout: 25_000 });
  const coarse = (await fromServer()).objects[0];
  const coarseParams = coarse.params as SavedCadParams;
  expect(coarseParams.volumeM3).toBeCloseTo(0.004 - 0.0002 * Math.PI, 13);

  const settings = page.getByText("Plate and display mesh", { exact: true });
  await settings.press("Enter");
  await page.getByLabel("Maximum chord error (mm)").fill("0.1");
  await page.getByRole("button", { name: "Preview CAD" }).press("Enter");
  await expect(draft).toContainText("Diameter 200 mm · clearance 100 mm");
  await expect(draft).toContainText("71 circle segments · 584 triangles");
  await settings.press("Enter");
  await draft.scrollIntoViewIfNeeded();
  const mask = [page.getByText(/@example\.test/i)];
  await page.screenshot({ path: info.outputPath("analytic-hole-desktop.png"), mask, maskColor: "#10141a" });
  await page.getByRole("button", { name: "Apply CAD" }).press("Enter");
  await expect(saved).toContainText("71 circle segments", { timeout: 25_000 });
  const beforeRefusal = await fromServer();
  const fine = beforeRefusal.objects[0];
  const fineParams = fine.params as SavedCadParams;
  expect(fine.id).toBe(coarse.id);
  expect(fineParams.featureIds).toEqual(coarseParams.featureIds);
  expect(fineParams.volumeM3).toBe(coarseParams.volumeM3);
  expect(fineParams.meshSha256).not.toBe(coarseParams.meshSha256);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Inspector", exact: true }).tap();
  await page.getByLabel("Hole diameter (mm)").fill("400");
  await page.getByRole("button", { name: "Preview CAD" }).tap();
  const refusal = page.getByRole("alert").filter({ hasText: "tangency is unsupported" });
  await expect(refusal).toBeVisible();
  await expect(page.getByRole("button", { name: "Apply CAD" })).toBeDisabled();
  await expect(saved).toContainText("Diameter 200 mm · clearance 100 mm");
  await refusal.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath("analytic-hole-phone.png"), mask, maskColor: "#10141a" });
  await page.getByRole("button", { name: "Cancel hole draft" }).tap();
  await expect(page.getByLabel("Hole diameter (mm)")).toHaveValue("200");
  await expect(refusal).toHaveCount(0);
  expect(await fromServer()).toEqual(beforeRefusal);
  expect(saves).toHaveLength(2);

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.reload();
  await page.getByRole("button", { name: "plate", exact: true }).click();
  await expect(saved).toContainText("Diameter 200 mm · clearance 100 mm");
  await expect(saved).toContainText("71 circle segments");
});
