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

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`explain a blocked edit and apply a checked alternative at ${viewport.width}px`, async ({ page, context }, info) => {
    await page.setViewportSize(viewport);
    await fixtureOwner(context, `workspace-repair-${viewport.width}`);
    const project = await (await context.request.post("/api/projects", {
      data: { title: "Synthetic installation", category: "stage-design", chatType: "concept" },
    })).json() as { id: string };
    const scene = await (await context.request.post(`/api/projects/${project.id}/scenes`, { data: { title: "Two plinths" } })).json() as Scene;
    const path = `/api/scenes/${scene.id}`;
    const plinth = (id: string, name: string, x: number): SceneObjectInput => ({
      id, name, parentId: null, group: "set", role: "", kind: "box", params: {},
      position: { x, y: 0.5, z: 0 }, size: { width: 1, height: 1, depth: 1 },
      rotation: { x: 0, y: 0, z: 0 }, status: "blockout", asset: null, material: null, notes: null, visible: true, locked: false,
    });
    expect((await context.request.post(path + "/ops", { data: { baseRevision: scene.revision, ops: [
      { type: "add", object: plinth("a", "Plinth A", -2) }, { type: "add", object: plinth("b", "Plinth B", 2) },
      { type: "set scene setting", key: "authoring-requirements/v1",
        value: [{ id: "route", requirement: "Keep the visitor route open", kind: "minimum-centre-distance", objects: ["a", "b"], metres: 3 }] },
    ] } })).status()).toBe(200);
    const x = async () => (await (await context.request.get(path)).json() as Scene).objects.find(o => o.id === "a")!.position.x;
    await page.goto(`/studio/${scene.id}?workspace=advanced`);
    const opener = page.getByRole("button", { name: "Manual preview" });
    await opener.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Preview a spatial edit" });
    await dialog.getByRole("combobox", { name: "Object", exact: true }).selectOption("a");
    await dialog.getByRole("combobox", { name: "Edit", exact: true }).selectOption("x");
    await dialog.getByLabel("Quantity with units").fill("0 m");
    await dialog.getByRole("button", { name: "Preview change" }).press("Enter");
    await expect(dialog.getByRole("list", { name: "Conflicting requirements" })).toContainText("Keep the visitor route open");
    await expect(dialog.getByRole("img", { name: "Plan of the conflict. Plinth A now, as asked, and at the closest value that passes. Also involved: Plinth B." })).toBeVisible();
    await expect(dialog.getByText("Filled: Plinth B.")).toBeVisible();
    const offers = dialog.getByRole("region", { name: "Checked alternatives" });
    await expect(offers).toContainText("You asked for 0.000 m");
    const closest = offers.getByRole("button", { name: "Preview -1.000 m" });
    await expect(closest).toBeVisible();
    if (viewport.width === 390) await expect.poll(async () => (await closest.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
    await dialog.getByText("What was checked").press("Enter");
    const checked = dialog.getByRole("list", { name: "Values checked" });
    await expect(checked).toContainText("0.000 m, as you asked: refused");
    await expect(checked).toContainText("Keep the visitor route open (route): needs 3.000 m, gets 2.000 m");
    await expect(checked).toContainText("-1.000 m: passes every check");
    const axe = await new AxeBuilder({ page }).include('[role="dialog"]').withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
    expect(axe.violations.map(v => v.id)).toEqual([]);
    await info.attach(`checked-alternatives-${viewport.width}`, { body: await page.screenshot(), contentType: "image/png" });
    expect(await x()).toBe(-2);
    await closest.press("Enter");
    const preview = dialog.getByRole("region", { name: "Previewed edit" });
    await expect(preview).toContainText("-2.000 m → -1.000 m");
    await expect(preview).toContainText("Checked alternative you chose");
    expect(await x()).toBe(-2);
    await dialog.getByRole("button", { name: "Apply once" }).press("Enter");
    await expect.poll(x).toBe(-1);
    await dialog.getByRole("button", { name: "Undo last applied edit" }).press("Enter");
    await expect.poll(x).toBe(-2);
  });
}

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`ask whose side, then move in front of a turned object at ${viewport.width}px`, async ({ page, context }, info) => {
    await page.setViewportSize(viewport);
    await fixtureOwner(context, `workspace-direction-${viewport.width}`);
    const project = await (await context.request.post("/api/projects", {
      data: { title: "Synthetic installation", category: "stage-design", chatType: "concept" },
    })).json() as { id: string };
    const scene = await (await context.request.post(`/api/projects/${project.id}/scenes`, { data: { title: "Bench and plinth" } })).json() as Scene;
    const path = `/api/scenes/${scene.id}`;
    const box = (id: string, name: string, x: number, turn: number): SceneObjectInput => ({
      id, name, parentId: null, group: "set", role: "", kind: "box", params: {},
      position: { x, y: 0.5, z: 0 }, size: { width: 1, height: 1, depth: 1 },
      rotation: { x: 0, y: turn, z: 0 }, status: "blockout", asset: null, material: null, notes: null, visible: true, locked: false,
    });
    expect((await context.request.post(path + "/ops", { data: { baseRevision: scene.revision, ops: [
      { type: "add", object: box("bench", "Bench", -4, 0) }, { type: "add", object: box("plinth", "Plinth", 0, 90) },
    ] } })).status()).toBe(200);
    const bench = async () => (await (await context.request.get(path)).json() as Scene).objects.find(o => o.id === "bench")!.position;
    await page.goto(`/studio/${scene.id}?workspace=advanced`);
    await page.getByRole("button", { name: "Manual preview" }).press("Enter");
    const dialog = page.getByRole("dialog", { name: "Preview a spatial edit" });
    const choose = (name: string, value: string) => dialog.getByRole("combobox", { name, exact: true }).selectOption(value);
    await choose("Object", "bench");
    await choose("Edit", "offset");
    await choose("Direction", "front");
    await choose("Measured from", "plinth");
    await choose("Distance is", "clear-gap");
    await dialog.getByLabel("Quantity with units").fill("2 m");
    const submit = dialog.getByRole("button", { name: "Preview change" });
    await submit.press("Enter");
    await expect(dialog.getByRole("status")).toHaveText("Choose whose left, right, front or back to use");
    await choose("Whose side", "audience");
    await submit.press("Enter");
    await expect(dialog.getByRole("status")).toContainText("Use upstage or downstage");
    await choose("Whose side", "object");
    await submit.press("Enter");
    const preview = dialog.getByRole("region", { name: "Previewed edit" });
    await expect(preview).toContainText("centre distance in this direction -4.000 m → 3.000 m");
    if (viewport.width === 390)
      for (const control of await dialog.locator("button, select, input").all())
        await expect.poll(async () => (await control.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
    const axe = await new AxeBuilder({ page }).include('[role="dialog"]').withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
    expect(axe.violations.map(v => v.id)).toEqual([]);
    await info.attach(`direction-${viewport.width}`, { body: await page.screenshot(), contentType: "image/png" });
    expect((await bench()).x).toBe(-4);
    // The plinth faces +X once turned a quarter, so its front is on that side.
    await dialog.getByRole("button", { name: "Apply once" }).press("Enter");
    await expect.poll(bench).toEqual({ x: 3, y: 0.5, z: 0 });
    await dialog.getByRole("button", { name: "Undo last applied edit" }).press("Enter");
    await expect.poll(bench).toEqual({ x: -4, y: 0.5, z: 0 });
  });
}
