import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { fixtureOwner } from "./fixture-auth";

for (const width of [1440, 390]) {
  test(`the public exhibition guide is readable without an account at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.goto("/knowledge");
    await expect(page.getByRole("heading", { name: "Revise an exhibition" })).toBeVisible();
    for (const chapter of ["Plan the first reveal", "Show the crew what changed", "Carry the reveal into another medium"]) {
      const link = page.getByRole("link", { name: chapter });
      await link.focus();
      await link.press("Enter");
      await expect(link).toHaveAttribute("aria-current", "page");
      await expect(page.getByRole("heading", { name: chapter })).toBeVisible();
      await expect(page.getByText(/Workflow C\d\d · .+ · v1\.0\.0/)).toBeVisible();
    }
    const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
    expect(axe.violations.map(issue => ({ id: issue.id, targets: issue.nodes.map(node => node.target) }))).toEqual([]);
    await info.attach(`public-guide-${width}`, { body: await page.screenshot(), contentType: "image/png" });
    expect(await page.locator("body").evaluate(body => body.scrollWidth)).toBeLessThanOrEqual(width);
  });
}

test("keyboard search distinguishes manual work, unsupported terms and unavailable execution", async ({ context, page }) => {
  await fixtureOwner(context, "workflow-search");
  await page.goto("/");
  const commands = page.getByRole("button", { name: /Open commands/ });
  await commands.press("Enter");
  await page.getByRole("dialog", { name: "Commands" }).getByRole("combobox").fill("Find a task");
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Find a task" });
  const search = dialog.getByRole("textbox", { name: "Search creative workflows" });
  await expect(search).toBeFocused();
  await search.fill("existing opening resize");
  await expect(dialog.getByRole("heading", { name: "C06 · Parameter Tweaks" })).toBeVisible();
  await expect(dialog.getByText("Manual · 0 credits")).toBeVisible();
  await search.fill("film production tax rebate");
  await expect(dialog.getByRole("status")).toHaveText("No matching tasks.");
  await search.fill("gallery walkthrough");
  await expect(dialog.getByText("Execution unavailable · guide only")).toBeVisible();
  await dialog.getByRole("button", { name: "Preview support summary" }).press("Enter");
  const summary = dialog.getByRole("region", { name: "Support summary" });
  await expect(summary).toContainText('"code": "capability-unavailable"');
  await expect(summary).toContainText(/"correlationId": "[a-f0-9-]+"/i);
  await expect(summary).not.toContainText("gallery walkthrough");
  await expect(summary.locator("pre")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(summary.getByRole("button", { name: "Copy summary" })).toBeFocused();
  await summary.getByRole("button", { name: "Cancel summary" }).press("Enter");
  await expect(dialog.getByRole("button", { name: "Preview support summary" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(commands).toBeFocused();
});

test("export refusal has an opaque correlation ID without copying the request error", async ({ context, page }) => {
  await fixtureOwner(context, "workflow-search");
  const api = context.request;
  const project = await api.post("/api/projects", { data: { title: "Synthetic support fixture", category: "stage-design", chatType: "concept" } });
  expect(project.ok()).toBe(true);
  const created = await api.post(`/api/projects/${(await project.json()).id}/scenes`, { data: { title: "Fixture scene" } });
  expect(created.ok()).toBe(true);
  const scene = await created.json();
  const id = "43171930-b8c3-4f23-946f-7aa4a02ba28a";
  const revision = "a".repeat(40);
  await page.route("**/api/release", route => route.fulfill({ json: { release: { revision, artifactId: "private-deploy" } } }));
  await page.route(`**/api/scenes/${scene.id}/exports`, route => route.fulfill({
    status: 503, headers: { "x-correlation-id": id }, json: { message: "private-fixture-marker" },
  }));
  await page.goto(`/studio/${scene.id}`);
  await page.getByRole("button", { name: "Export", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Export", exact: true });
  await dialog.getByTestId("pack-engine").click();
  await dialog.getByRole("button", { name: "Export", exact: true }).click();
  await dialog.getByRole("button", { name: "Preview support summary" }).press("Enter");
  const summary = dialog.getByRole("region", { name: "Support summary" });
  await expect(summary).toContainText('"code": "service-unavailable"');
  await expect(summary).toContainText(id);
  await expect(summary).toContainText(revision);
  await expect(summary).not.toContainText(/private-fixture-marker|private-deploy|Fixture scene/);
});
