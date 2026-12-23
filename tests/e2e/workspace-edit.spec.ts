import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { fixtureOwner } from "./fixture-auth";
import type { Scene, SceneObjectInput } from "../../shared/scene";

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`review, apply and undo a localized manual proposal at ${viewport.width}px`, async ({ page, context }, info) => {
    await page.setViewportSize(viewport);
    await fixtureOwner(context, `workspace-edit-${viewport.width}`);
    const project = await context.request.post("/api/projects", {
      data: { title: "Synthetic installation", category: "stage-design", chatType: "concept" },
    });
    expect(project.status()).toBe(201);
    const { id: projectId } = await project.json() as { id: string };
    const created = await context.request.post(`/api/projects/${projectId}/scenes`, { data: { title: "Display opening" } });
    expect(created.status()).toBe(201);
    const scene = await created.json() as Scene;
    const path = `/api/scenes/${scene.id}`;
    const object: SceneObjectInput = {
      id: "opening", name: "Display opening frame", parentId: null, group: "set", role: "", kind: "box", params: {},
      position: { x: 0, y: 1, z: 0 }, size: { width: 2, height: 2, depth: 0.5 },
      rotation: { x: 0, y: 0, z: 0 }, status: "blockout", asset: null, material: null, notes: null, visible: true, locked: false,
    };
    expect((await context.request.post(path + "/ops", {
      data: { baseRevision: scene.revision, ops: [{ type: "add", object }] },
    })).status()).toBe(200);
    const width = async () => (await (await context.request.get(path)).json() as Scene).objects[0].size.width;
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
    await page.goto(`/studio/${scene.id}?workspace=advanced`);
    const opener = page.getByRole("button", { name: "Manual preview" });
    await expect(opener, errors.join("\n")).toBeVisible();
    await opener.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Preview a spatial edit" });
    await expect(dialog.getByRole("combobox", { name: "Object", exact: true })).toBeFocused();
    await dialog.getByRole("combobox", { name: "Object", exact: true }).selectOption("opening");
    await expect(dialog.getByRole("combobox", { name: "Object", exact: true })).toHaveValue("opening");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await expect(dialog.getByRole("combobox", { name: "Number notation" })).toBeFocused();
    await dialog.getByRole("combobox", { name: "Number notation" }).selectOption("fr");
    await expect(dialog.getByRole("combobox", { name: "Number notation" })).toHaveValue("fr");
    await dialog.getByLabel("Quantity with units").fill("0,20 m");
    await dialog.getByRole("button", { name: "Preview change" }).press("Enter");
    const preview = dialog.getByRole("region", { name: "Previewed edit" });
    await expect(preview).toContainText("2.000 m → 2.200 m");
    await expect(preview).toContainText("0 credits");
    expect(await width()).toBe(2);
    if (viewport.width === 390) {
      for (const control of await dialog.locator("button, select, input").all()) {
        // The dialog animates its initial scale. Check the settled hit area.
        await expect.poll(async () => (await control.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
      }
    }
    const axe = await new AxeBuilder({ page }).include('[role="dialog"]').withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
    expect(axe.violations.map(v => v.id)).toEqual([]);
    await info.attach(`manual-preview-${viewport.width}`, { body: await page.screenshot(), contentType: "image/png" });
    await dialog.getByRole("button", { name: "Apply once" }).press("Enter");
    await expect(dialog.getByRole("status").filter({ hasText: "Edit saved." })).toBeVisible();
    await expect.poll(width).toBe(2.2);
    await dialog.getByRole("button", { name: "Undo last applied edit" }).press("Enter");
    await expect.poll(width).toBe(2);
    await expect(dialog.getByRole("status").filter({ hasText: "Edit undone." })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(opener).toBeFocused();
  });
}
