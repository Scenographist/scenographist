import AxeBuilder from "@axe-core/playwright";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { Q1_FIXTURE } from "../../shared/acceptance/q1-fixture";
import type { CadPartSpec } from "../../shared/cad-part";
import type { CadApplyReceipt, SavedCadParams } from "../../shared/native-cad/saved";
import type { Scene } from "../../shared/scene";
import { fixtureOwner } from "./fixture-auth";

const fixture = Q1_FIXTURE.opening;
const size = { width: Number(fixture.outer.w), height: Number(fixture.outer.h), depth: Number(fixture.outer.d) };
const frameName = "Gallery frame";
const spec: CadPartSpec = {
  version: 1, units: "m", name: frameName,
  source: { kind: "explicit-dimensions", phrase: "Three-room display aperture", assumed: false },
  components: [{
    id: "frame", name: frameName, position: { x: 0, y: 1, z: 0 }, size, material: null,
    subtract: [{
      id: fixture.id, center: { x: 0, y: 0, z: 0 },
      size: { width: Number(fixture.aperture.A.w), height: Number(fixture.aperture.A.h), depth: size.depth },
    }],
  }],
  maximumSize: size, minimumFeature: .001,
};

async function setup(context: BrowserContext, label: string) {
  await fixtureOwner(context, label);
  const project = await (await context.request.post("/api/projects", {
    data: { title: "Gallery opening study", category: "stage-design", chatType: "concept" },
  })).json();
  const created = await context.request.post(`/api/projects/${project.id}/scenes`, {
    data: { title: "Gallery opening study", bounds: { width: 5, depth: 4, height: 3 } },
  });
  expect(created.status()).toBe(201);
  const scene: Scene = await created.json();
  const scenePath = `/api/scenes/${scene.id}`;
  const applyPath = `${scenePath}/cad-parts/apply`;
  const seeded = await context.request.post(applyPath, {
    data: { operationId: "gallery-frame-a", baseRevision: scene.revision, spec },
  });
  expect(seeded.status(), await seeded.text()).toBe(200);
  const receipt: CadApplyReceipt = await seeded.json();
  const read = async (): Promise<Scene> => (await context.request.get(scenePath)).json();
  return { studio: `/studio/${scene.id}`, scenePath, applyPath, receipt, read };
}

const openingPanel = (page: Page) => page.getByRole("region", { name: "Opening edit" });
const selectFrame = (page: Page) => page.getByRole("button", { name: frameName, exact: true });
const perspectiveMode = (page: Page) => page.getByRole("button", { name: "Light 3", exact: true });

test("previews, recovers from a stale edit, saves, reopens and restores the frame by keyboard", async ({ page, context }, info) => {
  test.slow(); // Software WebGL, an accessibility scan, and several revision round trips.
  await page.setViewportSize({ width: 1440, height: 900 });
  const { studio, scenePath, applyPath, receipt, read } = await setup(context, "cad-opening-desktop");
  const before = (await read()).objects[0];
  await page.goto(studio);
  await perspectiveMode(page).press("Enter");
  await expect(page.getByRole("button", { name: /^Expand dock/ })).toBeVisible();
  await selectFrame(page).press("Enter");

  const panel = openingPanel(page);
  const details = page.getByText("CAD details", { exact: true });
  const edit = panel.getByRole("button", { name: "Edit opening" });
  const width = panel.getByRole("textbox", { name: "Opening width" });
  const preview = panel.getByRole("button", { name: "Preview opening" });
  const apply = panel.getByRole("button", { name: "Apply opening" });
  await expect(panel).toContainText("Saved width 2.00 m. Fixed height 1.50 m.");
  await edit.press("Enter");
  await expect(width).toBeFocused();
  await width.fill("2200 mm");
  await width.press("Tab");
  await expect(preview).toBeFocused();
  await preview.press("Enter");
  await expect(panel).toContainText("2.00 m → 2.20 m");
  await expect(panel).toContainText("Outer width × height × depth stays 3.00 m × 2.00 m × 0.10 m.");
  await expect(panel).toContainText("Solid evaluation passed. Canvas shows a tessellated preview.");
  await expect(apply).toBeEnabled();
  expect((await read()).objects[0]).toEqual(before);
  const audit = await new AxeBuilder({ page }).include('section[aria-label="Opening edit"]').withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
  expect(audit.violations.map(violation => violation.id)).toEqual([]);
  await expect(page.getByRole("group", { name: "Scene viewport", exact: true }).locator("canvas")).toBeVisible();
  await page.screenshot({ path: info.outputPath("desktop.png"), animations: "disabled" });

  await width.fill("4.50 m");
  await width.press("Enter");
  await expect(panel.getByRole("alert")).toContainText("Enter an opening width");
  await expect(width).toBeFocused();
  await expect(panel).toContainText("Showing the last valid tessellated preview.");
  await expect(apply).toBeDisabled();
  expect((await read()).objects[0]).toEqual(before);
  await width.fill("2200 mm");
  await expect(apply).toBeEnabled();

  // A second writer commits in between the user's Apply action and the CAD request.
  await page.route(`**${applyPath}`, async route => {
    const change = await context.request.post(`${scenePath}/ops`, {
      data: { baseRevision: receipt.sceneRevision, ops: [{ type: "set notes", id: receipt.objectId, notes: "Display study" }] },
    });
    expect(change.status(), await change.text()).toBe(200);
    await route.continue();
  }, { times: 1 });
  const refusal = page.waitForResponse(response => response.url().endsWith(applyPath) && response.status() === 409);
  await apply.press("Enter");
  await refusal;
  await expect(panel).toContainText("Scene changed. Recheck the opening before applying.");
  await expect(width).toHaveValue("2200 mm");
  await expect(apply).toBeDisabled();
  expect((await read()).objects[0].asset).toBe(before.asset);

  await panel.getByRole("button", { name: "Recheck opening" }).press("Enter");
  await expect(apply).toBeEnabled();
  await apply.press("Enter");
  await expect(panel).toContainText("Saved width 2.20 m.");
  await expect(edit).toBeFocused();
  const saved = (await read()).objects[0];
  const params = saved.params as SavedCadParams;
  expect(saved.id).toBe(before.id);
  expect(saved.size).toEqual(before.size);
  expect(saved.position).toEqual(before.position);
  expect(saved.notes).toBe("Display study");
  expect(params.featureIds).toEqual(receipt.params.featureIds);
  expect(params.recipe).toEqual({ ...spec, components: [{ ...spec.components[0], subtract: [{
    ...spec.components[0].subtract[0], size: { ...spec.components[0].subtract[0].size, width: Number(fixture.aperture.B.w) },
  }] }] });
  expect(params.volumeM3).toBeCloseTo(Number(fixture.volume.B), 12);

  await page.reload();
  await selectFrame(page).press("Enter");
  await expect(panel).toContainText("Saved width 2.20 m.");
  await details.press("Enter");
  await expect(page.getByText("frame, frame:opening · 0.27000 m³")).toBeVisible();
  await page.getByRole("button", { name: `Restore CAD revision ${receipt.sceneRevision}` }).press("Enter");
  await expect(panel).toContainText("Saved width 2.00 m.");
  const restored = (await read()).objects[0];
  expect(restored.id).toBe(receipt.objectId);
  expect(restored.asset).toBe(before.asset);
  expect((restored.params as SavedCadParams).featureIds).toEqual(receipt.params.featureIds);
  expect((restored.params as SavedCadParams).volumeM3).toBeCloseTo(Number(fixture.volume.A), 12);
});

test.describe("phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
  test("keeps the draft while switching between the comparison canvas and Inspector by touch", async ({ page, context }, info) => {
    const { studio, read } = await setup(context, "cad-opening-phone");
    await page.goto(studio);
    await perspectiveMode(page).tap();
    await expect(page.getByRole("button", { name: /^Expand dock/ })).toBeVisible();
    const tab = (name: string) => page.getByRole("button", { name, exact: true });
    await tab("Outliner").tap();
    await selectFrame(page).tap();
    await tab("Inspector").tap();
    const panel = openingPanel(page);
    const edit = panel.getByRole("button", { name: "Edit opening" });
    const width = panel.getByRole("textbox", { name: "Opening width" });
    const apply = panel.getByRole("button", { name: "Apply opening" });
    await edit.tap();
    await width.fill("220 cm");
    await panel.getByRole("button", { name: "Preview opening" }).tap();
    await expect(panel).toContainText("2.00 m → 2.20 m");
    await expect(apply).toBeEnabled();
    for (const button of await panel.getByRole("button").all()) {
      expect((await button.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    }
    await panel.getByText("Opening width", { exact: true }).evaluate(label => {
      const inspector = label.closest("aside")!;
      inspector.scrollTop += label.getBoundingClientRect().top - inspector.getBoundingClientRect().top - 12;
    });
    await expect(width).toBeInViewport({ ratio: 1 });
    await expect(apply).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: info.outputPath("phone-inspector.png"), animations: "disabled" });
    await tab("Viewport").tap();
    const viewport = page.getByRole("group", { name: "Scene viewport", exact: true });
    await expect(viewport.getByText(/fps · .* tris · orbit/)).toBeVisible();
    await page.getByRole("region", { name: "Viewport and mode controls" }).evaluate(control => control.scrollBy(0, 65));
    await expect(panel).toHaveCount(0);
    await page.screenshot({ path: info.outputPath("phone-viewport.png"), animations: "disabled" });
    await tab("Inspector").tap();
    await expect(width).toHaveValue("220 cm");
    await expect(apply).toBeEnabled();
    await panel.getByRole("button", { name: "Cancel" }).tap();
    await expect(edit).toBeFocused();
    expect(((await read()).objects[0].params as SavedCadParams).volumeM3).toBeCloseTo(Number(fixture.volume.A), 12);
  });
});
