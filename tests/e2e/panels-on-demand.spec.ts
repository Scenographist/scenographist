import { expect, test } from "@playwright/test";
import type { Scene } from "../../shared/scene";
import { fixtureOwner } from "./fixture-auth";

// #157: only the export dialog's code has this line.
const EXPORT = "Add level colliders in the receiver";

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`Studio opens without Export, says so when it cannot load, and opens it on the next try at ${viewport.width}px`, async ({ page, context }) => {
    await page.setViewportSize(viewport);
    await fixtureOwner(context, `panels-on-demand-${viewport.width}`);
    const project = await (await context.request.post("/api/projects", { data: { title: "Panels", category: "stage-design", chatType: "concept" } })).json() as { id: string };
    const scene = await (await context.request.post(`/api/projects/${project.id}/scenes`, { data: { title: "One room" } })).json() as Scene;
    const asked: string[] = [];
    let blocked = true;
    await page.route("**/assets/*.js", async (route) => {
      const response = await route.fetch();
      const wanted = (await response.text()).includes(EXPORT);
      if (wanted) asked.push(route.request().url());
      return wanted && blocked ? route.abort() : route.fulfill({ response });
    });
    await page.goto(`/studio/${scene.id}?workspace=advanced`);
    await expect(page.getByLabel("Scene viewport").getByText(/fps/).first()).toBeVisible();
    expect(asked).toEqual([]);

    const opener = page.getByRole("button", { name: "Export", exact: true }).first();
    await opener.focus();
    await page.keyboard.press("Enter");
    const failed = page.getByRole("alert").filter({ hasText: "Export could not load." });
    await expect(failed).toBeVisible();
    expect((await failed.getByRole("button", { name: "Try again" }).boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await failed.getByRole("button", { name: "Close" }).click();
    await expect(failed).toHaveCount(0);

    blocked = false;
    await opener.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: /Export/ });
    await expect(dialog).toBeVisible();
    await expect(page.getByRole("alert").filter({ hasText: "Export could not load." })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(opener).toBeFocused();
  });
}
