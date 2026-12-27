import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { PDFDocument, rgb, StandardFonts } from "pdf-lib";
import type { EvidenceItem, EvidenceSource, EvidenceSourceDetail } from "../../shared/project-evidence";
import { fixtureOwner } from "./fixture-auth";

// Two sources that disagree (#551) through the local Worker, D1 and R2, with synthetic files only.
const root = '[data-testid="reference-conflict-page"]';
async function sheet(title: string, words: string) {
  const doc = await PDFDocument.create(), font = await doc.embedFont(StandardFonts.Courier), page = doc.addPage([640, 400]), ink = rgb(.12, .18, .19);
  page.drawText(title, { x: 40, y: 350, size: 16, font, color: ink });
  page.drawText(words, { x: 60, y: 200, size: 20, font, color: ink });
  page.drawRectangle({ x: 50, y: 120, width: 540, height: 60, borderColor: ink, borderWidth: 3 });
  return Buffer.from(await doc.save());
}
const violations = async (page: Page, part = root) => (await new AxeBuilder({ page }).include(part)
  .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze()).violations.map((v) => ({ id: v.id, targets: v.nodes.map((n) => n.target) }));
const fits = (page: Page) => page.locator(root).evaluate((node) => node.scrollWidth <= node.clientWidth);
/** What can be pressed is at least 44 px high. */
const small = (page: Page) => page.locator(root).evaluate((node) => Array.from(node.querySelectorAll("a, button, input"))
  .filter((el) => el.getClientRects().length && el.getBoundingClientRect().height < 43.5).map((el) => el.outerHTML.slice(0, 120)));

for (const [width, height] of [[1440, 900], [390, 844], [844, 390]]) test(`three sizes that disagree are settled pair by pair at ${width}x${height}`, async ({ page, context }, info) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width, height });
  await fixtureOwner(context, `reference-conflict-${width}`);
  const project = await (await context.request.post("/api/projects", { data: { title: "Gallery study", category: "stage-design", chatType: "concept" } })).json() as { id: string };
  const api = `/api/projects/${project.id}`, sources: EvidenceSource[] = [], items: EvidenceItem[] = [];
  for (const [name, text, metres] of [["Plan A-101.pdf", "Opening 2.00", 2], ["Client note.pdf", "Please widen it to 2.20 m", 2.2], ["Sketch.pdf", "Opening 2.10", 2.1]] as const) {
    const file = await (await context.request.post(`${api}/files`, { data: await sheet(name, text), headers: { "Content-Type": "application/pdf", "X-Filename": encodeURIComponent(name) } })).json() as { id: string };
    const source = await (await context.request.post(`${api}/evidence/sources`, { data: { fileId: file.id } })).json() as EvidenceSource;
    const saved = await context.request.post(`${api}/evidence`, { data: { operationId: crypto.randomUUID(), sourceId: source.id, version: 1, text, decision: {
      locator: { kind: "pdf", fileId: file.id, page: 1, region: { left: .08, top: .43, right: .7, bottom: .53 } }, intent: { role: "dimension", axis: "width", metres, metresPerUnit: 1 }, outputIds: ["display-wall-opening"], confidence: "unverified" } } });
    expect(saved.status(), await saved.text()).toBe(201);
    sources.push(source); items.push(await saved.json() as EvidenceItem);
  }
  const [plan, note, sketch] = items;
  expect((await context.request.post(`${api}/evidence/${plan.id}/review`, { data: { baseRevision: 1, version: 1, decision: "confirm", rationale: "Surveyed by the venue" } })).ok()).toBe(true);
  const states = async () => Promise.all(sources.map(async ({ id }) => (await (await context.request.get(`${api}/evidence/sources/${id}`)).json() as EvidenceSourceDetail).items[0].status));

  // From the library, by keyboard. Back leads there again, and a reload stays.
  await page.goto(`/projects/${project.id}/references`);
  await expect(page.getByRole("heading", { name: "Sizes that disagree · 3" })).toBeVisible();
  const toNote = page.getByRole("link", { name: /^Width of “display-wall-opening”: (2\.00 m or 2\.20 m|2\.20 m or 2\.00 m)$/ });
  await page.screenshot({ path: info.outputPath(`library-${width}.png`), animations: "disabled" });
  expect(await violations(page, '[data-testid="references-page"]')).toEqual([]);
  await toNote.press("Enter");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("How wide is “display-wall-opening”?");
  await page.goBack();
  await toNote.press("Enter");
  await page.reload();
  const keep = page.getByRole("button", { name: "Keep 2.00 m" }), use = page.getByRole("button", { name: "Use 2.20 m" });
  await expect(keep).toBeVisible();
  await expect(page.getByRole("heading", { name: "More sizes disagree with these · 2" })).toBeVisible();
  const left = page.getByRole("group", { name: "2.00 m" }), right = page.getByRole("group", { name: "2.20 m" });
  await expect(left).toContainText("Reason: Surveyed by the venue");
  await expect(right).toContainText("Please widen it to 2.20 m");
  // The page scrolls inside the window, so a taller window shows all of it in one picture.
  await page.setViewportSize({ width, height: width === 390 ? 1900 : 1150 });
  await page.screenshot({ path: info.outputPath(`ref-conflict-${width}.png`), animations: "disabled" });
  await page.setViewportSize({ width, height });
  expect(await violations(page)).toEqual([]);
  expect(await fits(page)).toBe(true);
  expect(await small(page)).toEqual([]);

  // The original opens at the marked place, and Escape gives the focus back.
  const view = right.getByRole("button", { name: "View page 1 here" });
  await view.press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("img", { name: "Page 1 of the reference PDF" })).toBeVisible();
  await expect(dialog.getByTestId("source-mark")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(view).toBeFocused();

  // Deciding later saves nothing.
  await page.getByRole("link", { name: "Decide later" }).press("Enter");
  await expect(page.getByRole("heading", { name: "Sizes that disagree · 3" })).toBeVisible();
  expect(await states()).toEqual(["confirmed", "suggested", "suggested"]);
  await page.goBack();

  // It changes in another tab: nothing is decided, and the reason stays.
  await page.getByLabel("Reason (optional)").fill("The client asked for it");
  expect((await context.request.post(`${api}/evidence/${plan.id}/review`, { data: { baseRevision: 2, version: 1, decision: "confirm", rationale: "Measured again" } })).ok()).toBe(true);
  await use.press("Enter");
  await expect(page.getByText("One of the two changed meanwhile, so nothing was decided here. Look at both again.")).toBeVisible();
  await expect(left).toContainText("Reason: Measured again");
  await expect(use).toBeFocused();
  await expect(page.getByLabel("Reason (optional)")).toHaveValue("The client asked for it");
  expect(await states()).toEqual(["confirmed", "suggested", "suggested"]);

  // Stored, and the answer lost: the page finds out what was saved.
  await page.route(`**${api}/evidence/resolve`, async (route) => {
    expect((await route.fetch()).ok()).toBe(true);
    await route.abort("connectionreset");
  }, { times: 1 });
  await use.press("Enter");
  await expect(page.getByText("2.20 m from Client note.pdf is confirmed. 2.00 m is dismissed and kept in the history. The scene does not change.")).toBeFocused();
  expect(await states()).toEqual(["dismissed", "confirmed", "suggested"]);
  await expect(page.getByRole("heading", { name: "Not settled yet · 1" })).toBeVisible();
  await expect(use).toHaveCount(0);
  await page.screenshot({ path: info.outputPath(`decided-${width}.png`), animations: "disabled" });
  expect(await violations(page)).toEqual([]);

  // On to the pair that is left, then back to a reference's page, which no longer names a disagreement.
  await page.getByRole("list", { name: "Other sizes that disagree" }).getByRole("link").press("Enter");
  await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
  await page.getByRole("button", { name: "Keep 2.20 m" }).press("Enter");
  await expect(page.getByText("2.10 m is dismissed", { exact: false })).toBeFocused();
  await expect(page.getByRole("heading", { name: /Not settled yet/ })).toHaveCount(0);
  await page.reload();
  await expect(page.getByText("This is decided: 2.20 m is confirmed, and 2.10 m is dismissed and kept in the history.")).toBeVisible();
  await page.getByRole("group", { name: "2.20 m" }).getByRole("link", { name: "Open its reference" }).click();
  await expect(page.getByTestId(`statement-${note.id}`)).toContainText("Reason: The client asked for it");
  await expect(page.getByRole("link", { name: /^Compare with/ })).toHaveCount(0);

  // A size suggested again leads from its reference to the pair; a removed reference and another account are said in words.
  expect((await context.request.post(`${api}/evidence/${sketch.id}/review`, { data: { baseRevision: 2, version: 1, decision: "confirm", rationale: "Again" } })).status()).toBe(409);
  const pair = `/projects/${project.id}/references/conflict/${note.id}/${sketch.id}`;
  expect((await context.request.delete(`${api}/evidence/sources/${sources[2].id}`)).ok()).toBe(true);
  await page.goto(pair);
  await expect(page.getByRole("heading", { name: "Nothing left to compare" })).toBeVisible();
  expect(await violations(page)).toEqual([]);
  await context.clearCookies();
  await fixtureOwner(context, `reference-conflict-other-${width}`);
  await page.goto(pair);
  await expect(page.getByRole("heading", { name: "Statements not found" })).toBeVisible();
  await expect(page.getByText("2.20 m")).toHaveCount(0);
});
