import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { experienceOf } from "../../shared/lens/experience/saved";
import type { Scene } from "../../shared/scene";
import { layoutBounds, layoutFixture } from "../fixtures/experience/saved-alternatives";
import { fixtureOwner } from "./fixture-auth";

for (const width of [1440, 390]) {
  test(`a saved exhibition compares, applies, and undoes its real doorway alternative at ${width}px`, async ({ page, context }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await fixtureOwner(context, `alternatives-${width}`);
    const api = context.request;
    const project = await (await api.post("/api/projects", {
      data: { title: "Synthetic halls", category: "stage-design", chatType: "concept" },
    })).json();
    const creation = await api.post(`/api/projects/${project.id}/scenes`, { data: { title: "Three rooms", bounds: layoutBounds } });
    expect(creation.status()).toBe(201);
    const initial = await creation.json() as Scene;
    const endpoint = `/api/scenes/${initial.id}`;
    const seeded = await api.post(`${endpoint}/ops`, { data: { baseRevision: initial.revision, ops: layoutFixture(initial) } });
    expect(seeded.status(), await seeded.text()).toBe(200);
    const takeResponse = await api.post(`${endpoint}/takes`, { data: { name: "Frozen original" } });
    expect(takeResponse.status()).toBe(201);
    const take = await takeResponse.json();
    const frozen = async () => (await (await api.get(`/api/takes/${take.id}`)).json()).snapshot;
    const originalTake = await frozen();
    const readScene = async () => await (await api.get(endpoint)).json() as Scene;
    const before = await readScene();
    const planningSummary = page.locator("summary", { hasText: "Experience / Exhibition planning" });
    const compare = page.getByRole("button", { name: "Compare route alternatives", exact: true });
    const choice = page.getByLabel("Route alternative");
    await page.goto(`/studio/${initial.id}`);
    await planningSummary.click();
    await compare.focus();
    await page.keyboard.press("Enter");
    await expect(choice.getByRole("option")).toHaveCount(2);
    await choice.selectOption("alternative-2");
    await expect(page.getByText("No objects move", { exact: true })).toBeVisible();
    await expect(page.getByRole("img", { name: /saved and proposed routes/i })).toBeVisible();
    await choice.selectOption("alternative-1");
    await expect(page.getByText("Moves moveable-plinth", { exact: true })).toBeVisible();
    const accessibility = await new AxeBuilder({ page }).include('[data-testid="saved-route-alternatives"]')
      .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
    expect(accessibility.violations).toEqual([]);
    expect(await readScene()).toEqual(before);
    if (width === 390) await choice.selectOption("alternative-2");

    // Simulate response loss only after the real revisioned write committed.
    let lostAcknowledgements = 0;
    await page.route(`**${endpoint}/ops`, async route => {
      const delivered = await route.fetch();
      expect(delivered.status()).toBe(200);
      lostAcknowledgements++;
      await route.abort();
    }, { times: 1 });
    const apply = page.getByRole("button", { name: "Apply alternative", exact: true });
    await apply.click();
    await expect(page.getByTestId("journey-save-status")).toHaveText("Planning edit saved");
    expect(lostAcknowledgements).toBe(1);
    const changed = await readScene();
    expect(changed.revision).toBe(before.revision + 1);
    expect(experienceOf(changed)!.routes[0].stopIds).toEqual(experienceOf(before)!.routes[0].stopIds);
    if (width === 1440) {
      expect(changed.objects.find(o => o.id === "moveable-plinth")?.position).not.toEqual(before.objects.find(o => o.id === "moveable-plinth")?.position);
    } else {
      expect(changed.objects).toEqual(before.objects);
    }
    await expect(apply).toBeDisabled();
    expect(await frozen()).toEqual(originalTake);

    const undo = page.getByRole("button", { name: "Undo planning edit", exact: true });
    await undo.click();
    await expect.poll(async () => (await readScene()).revision).toBe(changed.revision + 1);
    const undone = await readScene();
    expect(undone.settings).toEqual(before.settings);
    expect(undone.objects).toEqual(before.objects);
    await page.getByRole("button", { name: "Redo planning edit", exact: true }).click();
    await expect.poll(async () => (await readScene()).revision).toBe(undone.revision + 1);
    await page.reload();
    const reopened = await readScene();
    expect(reopened.settings).toEqual(changed.settings);
    expect(reopened.objects).toEqual(changed.objects);
    expect(await frozen()).toEqual(originalTake);
  });
}
