import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import type { Scene } from "../../shared/scene";
import { fixtureOwner } from "./fixture-auth";

for (const width of [1440, 390]) {
  test(`a stage names its playing area and what stands outside it at ${width}px`, async ({ page, context }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await fixtureOwner(context, `playing-area-${width}`);
    const api = context.request;
    const project = await (await api.post("/api/projects", { data: { title: "Synthetic theatre", category: "stage-design", chatType: "concept" } })).json();
    const created = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: "Small stage", bounds: { width: 10, depth: 8, height: 5 } } })).json() as Scene;
    const base = { parentId: null, rotation: { x: 0, y: 0, z: 0 }, status: "draft", asset: null, material: null, notes: null, visible: true, locked: false };
    const added = await api.post(`/api/scenes/${created.id}/ops`, { data: { baseRevision: created.revision, ops: [
      { type: "add", object: { ...base, id: "foh", name: "FOH bar", group: "lights", role: "bar", kind: "lighting_position", params: { type: "bar", label: "FOH", length: 8, height: 6 }, position: { x: 0, y: 6, z: 9 }, size: { width: 8, depth: 0.1, height: 0.1 } } },
      { type: "add", object: { ...base, id: "deck", name: "Deck", group: "set", role: "platform", kind: "box", params: {}, position: { x: 0, y: 0.5, z: 0 }, size: { width: 2, depth: 2, height: 1 } } },
    ] } });
    expect(added.status(), await added.text()).toBe(200);

    // The export plan names the exception before anything is written.
    const plan = await (await api.post(`/api/scenes/${created.id}/exports/plan`, { data: { kind: "stage" } })).json();
    expect(plan.warnings).toContainEqual(expect.stringContaining("FOH bar"));
    expect(plan.warnings.filter((w: string) => w.includes("Deck"))).toEqual([]);

    await page.goto(`/studio/${created.id}`);
    await expect(page.getByRole("heading", { name: "Small stage", exact: true })).toBeVisible();
    if (width === 390) {
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      return;
    }
    await page.getByRole("button", { name: "Light", exact: false }).first().click();
    const note = page.getByTestId("playing-area").first();
    await expect(note).toContainText("not the whole venue");
    await expect(note).toContainText("Outside it: FOH bar");
    const audit = await new AxeBuilder({ page }).include('[data-testid="playing-area"]').withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
    expect(audit.violations).toEqual([]);
  });
}
