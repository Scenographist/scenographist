import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import type { Scene } from "../../shared/scene";
import { sightlineBounds, sightlineFixture, widenAperture } from "../fixtures/experience/sightline-review";
import { fixtureOwner } from "./fixture-auth";

for (const width of [1440, 390]) {
  test(`two saved takes compare sightlines through a wider opening at ${width}px`, async ({ page, context }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await fixtureOwner(context, `sightlines-${width}`);
    const api = context.request;
    const project = await (await api.post("/api/projects", {
      data: { title: "Synthetic pavilion", category: "stage-design", chatType: "concept" },
    })).json();
    const created = await (await api.post(`/api/projects/${project.id}/scenes`, {
      data: { title: "Viewing window", bounds: sightlineBounds },
    })).json() as Scene;
    const endpoint = `/api/scenes/${created.id}`;
    const write = async (path: string, data: unknown, status: number) => {
      const response = await api.post(`${endpoint}/${path}`, { data });
      expect(response.status(), await response.text()).toBe(status);
      return response.json();
    };
    const read = async () => await (await api.get(endpoint)).json() as Scene;
    await write("ops", { baseRevision: created.revision, ops: sightlineFixture() }, 200);
    const a = await write("takes", { name: "Narrow" }, 201);
    await write("ops", { baseRevision: (await read()).revision, ops: [widenAperture] }, 200);
    const b = await write("takes", { name: "Wide" }, 201);
    const frozen = async () => Promise.all([a, b].map(async take => (await (await api.get(`/api/takes/${take.id}`)).json()).snapshot));
    const before = await frozen(), sceneBefore = await read();

    await page.goto(`/studio/${created.id}?take=${a.id}`);
    await page.getByRole("button", { name: "Contact sheet" }).click();
    await page.getByRole("button", { name: /· Narrow/ }).click();
    await page.getByRole("button", { name: /· Wide/ }).click();
    await page.getByRole("button", { name: "Compare selected" }).click();
    const panel = page.getByTestId("sightline-review");
    const summary = panel.locator("summary", { hasText: "Sightlines through an opening" });
    await summary.focus();
    await page.keyboard.press("Enter");
    const second = panel.getByRole("button", { name: "Second visit" });
    await second.focus();
    await page.keyboard.press("Enter");
    await expect(panel.getByRole("status")).toHaveText("Second visit: 12/15 targets visible in A, 15/15 in B.");
    await expect(panel.getByRole("list", { name: "Changed targets" }).getByRole("listitem")).toHaveCount(3);
    await expect(panel.getByRole("img", { name: /Plan of Take B/ })).toBeVisible();
    await expect(panel.getByRole("list", { name: "Visitor routes" })).toHaveText("Visitor route: A 1.00 m width clear; B 1.00 m width clear");
    await panel.getByRole("button", { name: "Show A" }).click();
    await expect(panel.getByRole("img", { name: /Plan of Take A/ })).toBeVisible();
    await panel.getByText("Eye and target positions").click();
    const eyeZ = panel.getByLabel("Eye z");
    await eyeZ.scrollIntoViewIfNeeded();
    await expect(eyeZ).toBeInViewport();
    const accessibility = await new AxeBuilder({ page }).include('[data-testid="sightline-review"]')
      .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
    expect(accessibility.violations).toEqual([]);
    expect(await panel.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);

    // Comparing is read-only: the takes and the working scene are as they were.
    expect(await frozen()).toEqual(before);
    const sceneAfter = await read();
    expect({ revision: sceneAfter.revision, objects: sceneAfter.objects }).toEqual({ revision: sceneBefore.revision, objects: sceneBefore.objects });
    if (process.env.SIGHTLINE_SHOTS) {
      await summary.scrollIntoViewIfNeeded();
      await panel.screenshot({ path: `${process.env.SIGHTLINE_SHOTS}/sightlines-${width}.png` });
    }
  });
}
