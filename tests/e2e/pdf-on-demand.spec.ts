import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import type { Scene } from "../../shared/scene";
import { fixtureOwner } from "./fixture-auth";

// Only the PDF writer's code names this standard font.
const WRITER = "Helvetica-BoldOblique";

test("Studio opens without the PDF writer, loads it for the first PDF, and says so when it cannot", async ({ page, context }) => {
  await fixtureOwner(context, "pdf-on-demand");
  const project = await (await context.request.post("/api/projects", { data: { title: "Plan sheet", category: "architecture-concept", chatType: "concept" } })).json() as { id: string };
  const scene = await (await context.request.post(`/api/projects/${project.id}/scenes`, { data: { title: "One room", discipline: "architecture" } })).json() as Scene;
  const writers: string[] = [];
  let blocked = true;
  await page.route("**/assets/*.js", async (route) => {
    const response = await route.fetch();
    const writer = (await response.text()).includes(WRITER);
    if (writer) writers.push(route.request().url());
    return writer && blocked ? route.abort() : route.fulfill({ response });
  });
  await page.goto(`/studio/${scene.id}?workspace=advanced`);
  const panel = page.getByTestId("arch-plan-panel");
  await expect(panel).toBeVisible();
  await expect(page.getByLabel("Scene viewport").getByText(/fps/).first()).toBeVisible();
  expect(writers).toEqual([]);

  await panel.getByRole("button", { name: "Plan PDF" }).click();
  await expect(panel.getByRole("alert")).toContainText("Plan PDF failed");
  await expect(panel.getByRole("alert")).toContainText("The scene is unchanged");

  blocked = false;
  const [download] = await Promise.all([page.waitForEvent("download"), panel.getByRole("button", { name: "Retry" }).click()]);
  expect(download.suggestedFilename()).toMatch(/-plan\.pdf$/);
  expect((await readFile((await download.path())!)).subarray(0, 5).toString()).toBe("%PDF-");
  await expect(panel.getByRole("alert")).toHaveCount(0);
});
