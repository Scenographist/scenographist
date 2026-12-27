import { expect, test } from "@playwright/test";
import type { Scene, SceneObjectInput } from "../../shared/scene";
import { fixtureOwner } from "./fixture-auth";

test("previews a frozen still camera at desktop and phone widths", async ({ page, context }, info) => {
  test.slow();
  await fixtureOwner(context, "take-still-preview");
  const project = await (await context.request.post("/api/projects", {
    data: { title: "Reference still study", category: "film-scenography", chatType: "concept" },
  })).json();
  const scene: Scene = await (await context.request.post(`/api/projects/${project.id}/scenes`, {
    data: { title: "Reference still study", discipline: "film", bounds: { width: 10, depth: 10, height: 5 } },
  })).json();
  const path = `/api/scenes/${scene.id}`;
  const camera: SceneObjectInput = {
    id: "wide-camera", name: "Wide camera", parentId: null, group: "cameras", kind: "camera", role: "camera",
    params: { sensorFormat: "Full frame", sensorWidth: 36, sensorHeight: 24, focalLength: 35, focusDistance: 7, aperture: 2.8, aspect: "16:9" },
    position: { x: 0, y: 2.4, z: 7.5 }, size: { width: .2, height: .2, depth: .3 }, rotation: { x: -10, y: 0, z: 0 },
    status: "draft", asset: null, material: null, notes: null, visible: true, locked: false,
  };
  const block: SceneObjectInput = {
    ...camera, id: "display-plinth", name: "Display plinth", group: "set", kind: "box", role: "set", params: {},
    position: { x: 0, y: .75, z: 0 }, size: { width: 2.6, height: 1.5, depth: 1.2 }, rotation: { x: 0, y: 12, z: 0 },
  };
  const added = await context.request.post(`${path}/ops`, {
    data: { baseRevision: scene.revision, ops: [{ type: "add", object: camera }, { type: "add", object: block }] },
  });
  expect(added.ok(), await added.text()).toBe(true);
  const frozen = await context.request.post(`${path}/takes`, { data: { name: "Gallery framing" } });
  expect(frozen.status()).toBe(201);
  const take = await frozen.json();
  const result: Scene = await (await context.request.get(path)).json();
  const edited = await context.request.post(`${path}/ops`, {
    data: { baseRevision: result.revision, ops: [{ type: "rename", id: camera.id, name: "Draft camera" }] },
  });
  expect(edited.ok(), await edited.text()).toBe(true);

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/studio/${scene.id}`);
  await expect(page.getByRole("button", { name: /^Expand dock/ })).toBeVisible();
  await page.getByRole("button", { name: /^Takes/ }).press("Enter");
  const dialog = page.getByRole("dialog", { name: "Takes" });
  await dialog.getByText("Render still", { exact: true }).press("Space");
  const picker = dialog.getByLabel("Frozen camera");
  await picker.selectOption({ label: "Wide camera" });
  await expect(picker.getByText("Draft camera")).toHaveCount(0);
  await expect(dialog.getByText(new RegExp(`Gallery framing · Revision ${take.sceneRevision}`))).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Render", exact: true })).toBeDisabled();
  await expect(dialog.getByTestId("still-availability")).toContainText("none is ready here");
  await dialog.getByRole("button", { name: "Show manual preview" }).press("Enter");
  const caption = dialog.getByText(/Manual framing preview/);
  const preview = caption.locator("..");
  await expect(preview.locator("canvas")).toBeVisible();
  const mask = [dialog.getByText(/@example\.test/)];
  await dialog.evaluate(element => { element.scrollTop = element.scrollHeight; });
  await page.screenshot({ path: info.outputPath("desktop.png"), animations: "disabled", mask, maskColor: "#111416" });

  await page.setViewportSize({ width: 390, height: 844 });
  await dialog.evaluate(element => { element.scrollTop = element.scrollHeight; });
  await expect(dialog.getByRole("button", { name: "Render", exact: true })).toBeDisabled();
  await expect(picker).toHaveValue(camera.id);
  await page.screenshot({ path: info.outputPath("phone.png"), animations: "disabled", mask, maskColor: "#111416" });
});
