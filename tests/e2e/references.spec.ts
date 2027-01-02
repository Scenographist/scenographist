import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { PDFDocument } from "pdf-lib";
import { fixtureOwner } from "./fixture-auth";

// Knowledge (#546): a project's private references through the local Worker, D1 and R2, with synthetic files only.
const pdf = async (name: string, width: number) => {
  const doc = await PDFDocument.create();
  doc.addPage([width, 200]);
  return { name, mimeType: "application/pdf", buffer: Buffer.from(await doc.save()) };
};
const violations = async (page: Page, part: string) => (await new AxeBuilder({ page }).include(part)
  .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze()).violations.map((v) => ({ id: v.id, targets: v.nodes.map((n) => n.target) }));
const fits = (page: Page, part: string) => page.locator(part).evaluate((node) => node.scrollWidth <= node.clientWidth);
/** Everything that can be pressed is at least 44 px high on a phone. */
const small = (page: Page, part: string) => page.locator(part).evaluate((node) => Array.from(node.querySelectorAll("a, button"))
  .filter((el) => el.getClientRects().length && el.getBoundingClientRect().height < 43.5).map((el) => el.textContent));

for (const [width, height] of [[1440, 900], [768, 1024], [390, 844]]) test(`references are added, replaced and found at ${width}px`, async ({ page, context }, info) => {
  await page.setViewportSize({ width, height });
  await fixtureOwner(context, `references-${width}`);
  const project = await (await context.request.post("/api/projects", { data: { title: `Gallery study ${width}`, category: "stage-design", chatType: "concept" } })).json() as { id: string };
  const api = `/api/projects/${project.id}`, root = '[data-testid="references-page"]', sheetPart = '[data-testid="add-reference"]';
  await page.goto(`/projects/${project.id}`);
  await page.getByRole("button", { name: "Project options" }).click();
  await page.getByRole("menuitem", { name: "Knowledge" }).click();
  await expect(page).toHaveURL(new RegExp(`/projects/${project.id}/references$`));
  await expect(page.getByTestId("references-empty")).toBeVisible();
  expect(await violations(page, root)).toEqual([]);

  // The reference is stored and its answer is lost: the same press again adds nothing twice.
  let lose = true;
  await page.route(`**${api}/evidence/sources`, async (route) => {
    if (route.request().method() !== "POST" || !lose) return route.continue();
    lose = false;
    expect((await route.fetch()).status()).toBe(201);
    await route.abort("connectionreset");
  });
  await page.getByRole("button", { name: "+ Add a reference" }).press("Enter");
  const sheet = page.getByTestId("add-reference");
  await sheet.getByTestId("input-reference-file").setInputFiles(await pdf("Plan A-101.pdf", 300));
  await info.attach(`add-${width}`, { body: await page.screenshot(), contentType: "image/png" });
  await expect(sheet).toHaveCSS("opacity", "1");
  expect(await violations(page, sheetPart)).toEqual([]);
  expect(await fits(page, sheetPart)).toBe(true);
  await sheet.getByRole("button", { name: "Add", exact: true }).press("Enter");
  await expect(sheet.getByText("The answer did not arrive. Try again: nothing is added twice.")).toBeVisible();
  await sheet.getByRole("button", { name: "Try again" }).press("Enter");
  await expect(sheet.getByText("It was there already, so it was not added twice.")).toBeVisible();
  await sheet.getByRole("button", { name: "Done" }).press("Enter");
  await expect(page.getByRole("heading", { name: "Knowledge" })).toBeFocused();
  const sources = async () => (await (await context.request.get(`${api}/evidence/sources`)).json() as { sources: { id: string; version: number; fileId: string }[] }).sources;
  const [first] = await sources();
  expect(await sources()).toHaveLength(1);
  expect(await (await context.request.get(`${api}/files`)).json()).toHaveLength(1);

  // Search finds what was read and opens its page. Nothing is sent outside our own address.
  const place = { kind: "pdf", fileId: first.fileId, page: 1, region: { left: 0.1, top: 0.1, right: 0.5, bottom: 0.4 } };
  expect((await context.request.post(`${api}/evidence`, { data: { operationId: crypto.randomUUID(), sourceId: first.id, version: 1, text: "Keep the exit clear",
    decision: { locator: place, intent: { role: "context", description: "Exit rule" }, outputIds: ["room"], confidence: "unverified" } } })).status()).toBe(201);
  const box = page.getByRole("searchbox", { name: "Search names and what was read" });
  await box.fill("exit clear");
  await expect(page.getByRole("link", { name: "Open page 1: Plan A-101.pdf" })).toHaveAttribute("href", `${api}/files/${first.fileId}#page=1`);
  await box.fill("nowhere");
  await expect(page.getByText("No reference found. It does not look inside the files.")).toBeVisible();
  await page.getByRole("button", { name: "Clear the search" }).click();

  // A file the project already holds becomes the next version; what was read in the old one needs another look.
  const second = await pdf("Plan A-102.pdf", 400);
  await context.request.post(`${api}/files`, { data: second.buffer, headers: { "Content-Type": "application/pdf", "X-Filename": "Plan%20A-102.pdf" } });
  await page.reload();
  await page.getByRole("button", { name: "Use as a reference: Plan A-102.pdf" }).click();
  await sheet.getByRole("radio", { name: /A new version of one/ }).check();
  await sheet.getByLabel("Which reference").selectOption({ index: 1 });
  expect(await violations(page, sheetPart)).toEqual([]);
  if (width === 390) expect(await small(page, sheetPart)).toEqual([]);
  await sheet.getByRole("button", { name: "Add", exact: true }).click();
  await expect(sheet.getByText("Plan A-102.pdf is now version 2 of Plan A-101.pdf.")).toBeVisible();
  await sheet.getByRole("button", { name: "Done" }).click();
  await expect(page.getByTestId(`source-${first.id}`)).toContainText("1 to check again");
  expect((await sources()).map((s) => s.version)).toEqual([2]);
  // The first file belongs to the history now. What was read in it is not searched, and the page says so.
  await expect(page.getByRole("button", { name: "Use as a reference: Plan A-101.pdf" })).toHaveCount(0);
  await box.fill("exit clear");
  await expect(page.getByText("No reference found. It does not look inside the files. Statements to check again, or from a file that cannot be opened, are not searched.")).toBeVisible();
  await page.getByRole("button", { name: "Clear the search" }).click();
  expect(await violations(page, root)).toEqual([]);
  expect(await fits(page, root)).toBe(true);
  if (width === 390) expect(await small(page, root)).toEqual([]);
  await info.attach(`knowledge-${width}`, { body: await page.screenshot(), contentType: "image/png" });

  // A deleted file comes back by adding it again, also when that is asked for as a new version.
  const [replaced] = await sources();
  expect((await context.request.delete(`${api}/files/${replaced.fileId}?confirm=used`)).ok()).toBe(true);
  await page.reload();
  await expect(page.getByTestId(`source-${first.id}`)).toContainText("File deleted");
  await page.getByRole("button", { name: "+ Add a reference" }).click();
  await sheet.getByTestId("input-reference-file").setInputFiles(second);
  await sheet.getByRole("radio", { name: /A new version of one/ }).check();
  await sheet.getByLabel("Which reference").selectOption({ index: 1 });
  await sheet.getByRole("button", { name: "Add", exact: true }).click();
  await expect(sheet.getByText("This is the file Plan A-101.pdf already has, so it is still version 2. It can be opened.")).toBeVisible();
  await sheet.getByRole("button", { name: "Done" }).click();
  await expect(page.getByRole("link", { name: "Open file: Plan A-101.pdf" })).toBeVisible();

  // More opens the last project's Knowledge, and Back does not loop through /references.
  await page.goto("/dashboard");
  await page.getByTestId("button-more").click();
  await page.getByTestId("menu-knowledge").click();
  await expect(page).toHaveURL(new RegExp(`/projects/${project.id}/references$`));
  await page.goBack();
  await expect(page).toHaveURL(/\/dashboard$/);
});
