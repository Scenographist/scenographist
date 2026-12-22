import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

const draftReason = "Hold previews while the projection cue is verified.";

test.use({ hasTouch: true });

async function openPrototype(page: Page, baseURL: string, scenario = "review") {
  const writes: string[] = [];
  await page.route("**/api/**", route => {
    if (route.request().method() !== "GET") writes.push(route.request().url());
    return route.fulfill({ status: 401, json: {} });
  });
  const port = Number(new URL(baseURL).port) + 1;
  await page.goto(`http://127.0.0.1:${port}/dev/queue-pause?case=${scenario}`, { waitUntil: "commit" });
  await expect(page.getByRole("heading", { name: "Review queue pause" })).toBeVisible({ timeout: 60_000 });
  return writes;
}

for (const [width, height] of [[1440, 900], [390, 844]] as const) {
  test(`reviews and cancels a pause without losing the draft at ${width} × ${height}`, async ({ page, baseURL }, testInfo) => {
    await page.setViewportSize({ width, height });
    const writes = await openPrototype(page, baseURL!);
    const reason = page.getByRole("textbox", { name: "Reason" });
    const confirm = page.getByRole("checkbox", { name: /I confirm a pause/ });
    const send = page.getByRole("button", { name: "Simulate pause" });
    const cancel = page.getByRole("button", { name: "Cancel", exact: true });
    await expect(send).toBeDisabled();
    await expect(page.getByRole("region", { name: "Pause scope" })).toContainText("7 queued jobs held. 2 active jobs finish.");
    await expect(page.getByRole("region", { name: "Pause scope" })).toContainText("Resuming requires a new recorded decision.");
    expect(await page.locator("body").evaluate(element => element.scrollWidth)).toBe(width);
    for (const button of [cancel, send]) expect((await button.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    expect((await new AxeBuilder({ page }).analyze()).violations.map(violation => violation.id)).toEqual([]);

    await reason.fill(draftReason);
    await reason.press("Tab");
    await expect(confirm).toBeFocused();
    await expect(send).toBeDisabled();
    await page.keyboard.press("Space");
    await expect(send).toBeEnabled();
    await page.mouse.click(8, 100);
    await page.evaluate(() => window.scrollTo(0, 0));
    const sendBounds = (await send.boundingBox())!;
    expect(sendBounds.y + sendBounds.height).toBeLessThanOrEqual(height);
    await page.screenshot({ path: testInfo.outputPath("authorized-review.png"), animations: "disabled" });
    await confirm.focus();
    await page.keyboard.press("Tab");
    await expect(cancel).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { name: "Review cancelled" })).toBeFocused();
    await page.getByRole("button", { name: "Return to draft" }).press("Enter");
    await expect(reason).toBeFocused();
    await expect(reason).toHaveValue(draftReason);
    await expect(confirm).not.toBeChecked();
    await expect(send).toBeDisabled();
    await confirm.check();
    await send.press("Enter");
    await expect(page.getByRole("heading", { name: "Simulated pause recorded" })).toBeFocused();
    await page.keyboard.press("r");
    await expect(page.getByRole("heading", { name: "Operation receipt" })).toBeFocused();
    await expect(page.getByRole("region", { name: "Operation receipt" })).toContainText(draftReason);
    await expect(send).toHaveCount(0);
    expect(writes).toEqual([]);
  });
}

test("stale and conflicting approvals preserve the reason while read-only staff see only the receipt", async ({ page, baseURL }) => {
  const writes = await openPrototype(page, baseURL!);
  const reason = page.getByRole("textbox", { name: "Reason" });
  const send = page.getByRole("button", { name: "Simulate pause" });
  await reason.fill(draftReason);
  await page.getByRole("checkbox", { name: /I confirm a pause/ }).check();

  async function choose(name: string) {
    await page.locator("h1").focus();
    await page.keyboard.press("m");
    await expect(page.getByRole("navigation", { name: "Prototype scenarios" })).toBeVisible();
    await page.getByRole("link", { name, exact: true }).press("Enter");
  }

  await choose("Stale approval");
  await expect(page.getByRole("heading", { name: "Approval expired" })).toBeVisible();
  await expect(reason).toHaveValue(draftReason);
  await expect(send).toBeDisabled();
  await choose("Newer pause");
  await expect(page.getByRole("heading", { name: "Newer pause already recorded" })).toBeVisible();
  await expect(send).toBeDisabled();
  await page.getByRole("button", { name: "View operation receipt" }).press("Enter");
  await expect(page.getByRole("region", { name: "Operation receipt" })).toContainText("SIM-027");
  await choose("Read-only receipt");
  await expect(page.getByRole("heading", { name: "Read-only access" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Operation receipt" })).toContainText("SIM-027");
  await expect(reason).toHaveCount(0);
  await expect(send).toHaveCount(0);
  await choose("Authorized review");
  await expect(reason).toHaveValue(draftReason);
  await expect(send).toBeDisabled();
  expect(writes).toEqual([]);
});

test("an uncertain completion reopens the same receipt after reload and offers no second send", async ({ page, baseURL }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const writes = await openPrototype(page, baseURL!, "uncertain");
  await page.getByRole("textbox", { name: "Reason" }).fill(draftReason);
  await page.getByRole("checkbox", { name: /I confirm a pause/ }).tap();
  await page.getByRole("button", { name: "Simulate pause" }).tap();
  await expect(page.getByRole("heading", { name: "Completion uncertain" })).toBeFocused();
  await page.reload({ waitUntil: "commit" });
  await expect(page.getByRole("heading", { name: "Completion uncertain" })).toBeVisible();
  await page.getByRole("button", { name: "View operation receipt" }).tap();
  const receipt = page.getByRole("region", { name: "Operation receipt" });
  await expect(receipt).toContainText("SIM-029");
  await expect(receipt).toContainText(draftReason);
  await expect(page.getByRole("button", { name: /simulate pause|retry|resume/i })).toHaveCount(0);
  expect((await new AxeBuilder({ page }).analyze()).violations.map(violation => violation.id)).toEqual([]);
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const receiptBounds = (await receipt.boundingBox())!;
  expect(receiptBounds.y + receiptBounds.height).toBeLessThanOrEqual(844);
  await page.screenshot({ path: testInfo.outputPath("uncertain-completion.png"), animations: "disabled" });
  expect(writes).toEqual([]);
});
