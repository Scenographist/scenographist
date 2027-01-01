import AxeBuilder from "@axe-core/playwright";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { degrees, PDFDocument, rgb, StandardFonts } from "pdf-lib";
import { readFileSync } from "node:fs";
import type { EvidenceSource, EvidenceSourceDetail } from "../../shared/project-evidence";
import { fixtureOwner } from "./fixture-auth";

// One reference of a project's Knowledge (#546, #551) through the local Worker, D1 and R2, with synthetic files only.
const root = '[data-testid="reference-page"]';
/** A synthetic plan, 640 by 560: a room, a display wall and its opening, with the opening's width written above it. */
async function plan(opening: number, pages = 2) {
  const doc = await PDFDocument.create(), font = await doc.embedFont(StandardFonts.Courier), ink = rgb(.12, .18, .19);
  const sheet = doc.addPage([640, 560]), line = (x1: number, y1: number, x2: number, y2: number, thickness: number) =>
    sheet.drawLine({ start: { x: x1, y: 560 - y1 }, end: { x: x2, y: 560 - y2 }, thickness, color: ink });
  const words = (x: number, y: number, text: string, size = 13) => sheet.drawText(text, { x, y: 560 - y, size, font, color: ink });
  const half = opening * 20;
  for (const [x1, y1, x2, y2] of [[80, 110, 560, 110], [560, 110, 560, 430], [560, 430, 80, 430], [80, 430, 80, 110]]) line(x1, y1, x2, y2, 7);
  line(240, 250, 320 - half, 250, 7); line(320 + half, 250, 400, 250, 7);
  line(320 - half, 222, 320 + half, 222, 1.5); line(320 - half, 216, 320 - half, 228, 1.5); line(320 + half, 216, 320 + half, 228, 1.5);
  line(80, 76, 560, 76, 1.5); line(80, 68, 80, 84, 1.5); line(560, 68, 560, 84, 1.5);
  words(302, 214, opening.toFixed(2), 15); words(298, 64, "12.00", 15); words(410, 255, "display wall"); words(110, 520, "A-101 - Gallery A - metres");
  if (pages > 1) doc.addPage([560, 640]).drawText("A-101 - Section", { x: 60, y: 580, size: 14, font, color: ink });
  return Buffer.from(await doc.save());
}
const violations = async (page: Page, part = root) => (await new AxeBuilder({ page }).include(part)
  .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze()).violations.map((v) => ({ id: v.id, targets: v.nodes.map((n) => n.target) }));
const fits = (page: Page) => page.locator(root).evaluate((node) => node.scrollWidth <= node.clientWidth);
/** What can be pressed is at least 44 px high on a phone. */
const small = (page: Page) => page.locator(root).evaluate((node) => Array.from(node.querySelectorAll("a, button, summary, select, input:not([type=radio])"))
  .filter((el) => el.getClientRects().length && el.getBoundingClientRect().height < 43.5).map((el) => el.outerHTML.slice(0, 120)));

async function setUp(context: BrowserContext, group: string, data: Buffer, name = "Plan A-101.pdf", contentType = "application/pdf") {
  await fixtureOwner(context, group);
  const project = await (await context.request.post("/api/projects", { data: { title: "Gallery study", category: "stage-design", chatType: "concept" } })).json() as { id: string };
  const api = `/api/projects/${project.id}`;
  const upload = async (bytes: Buffer, as: string) => {
    const saved = await context.request.post(`${api}/files`, { data: bytes, headers: { "Content-Type": contentType, "X-Filename": encodeURIComponent(as) } });
    expect(saved.ok(), await saved.text()).toBe(true);
    return (await saved.json() as { id: string }).id;
  };
  const source = await (await context.request.post(`${api}/evidence/sources`, { data: { fileId: await upload(data, name) } })).json() as EvidenceSource;
  const detail = async () => await (await context.request.get(`${api}/evidence/sources/${source.id}`)).json() as EvidenceSourceDetail;
  return { api, source, detail, upload, path: `/projects/${project.id}/references/${source.id}`, library: `/projects/${project.id}/references` };
}
/** The next change to this address is stored and its answer lost. */
async function loseNext(page: Page, url: string) {
  let lose = true;
  await page.route(url, async (route) => {
    if (route.request().method() === "GET" || !lose) return route.continue();
    lose = false;
    expect((await route.fetch()).ok()).toBe(true);
    await route.abort("connectionreset");
  });
}

for (const [width, height] of [[1440, 900], [768, 1024], [390, 844]]) test(`a statement is marked, confirmed, corrected and carried to a new version at ${width}px`, async ({ page, context }, info) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width, height });
  const { api, source, detail, upload, library } = await setUp(context, `reference-source-${width}`, await plan(2));
  const outside: string[] = [], reader: string[] = [], origin = new URL(info.project.use.baseURL!).origin;
  page.on("request", (request) => {
    if (!request.url().startsWith(origin) && !/^(data|blob):/.test(request.url())) outside.push(request.url());
    if (/\/assets\/.*pdf/.test(request.url())) reader.push(request.url());
  });
  await page.goto(library);
  await expect(page.getByRole("link", { name: "Plan A-101.pdf", exact: true })).toBeVisible();
  expect(reader).toEqual([]);
  await page.getByRole("link", { name: "Plan A-101.pdf", exact: true }).press("Enter");
  const original = page.getByTestId("original"), form = page.getByTestId("statement-form"), sheet = original.getByRole("img", { name: "Page 1 of the reference PDF" });
  await expect(original.getByText("Page 1 of 2, landscape.")).toBeVisible();
  expect(reader.length).toBeGreaterThan(0);
  await expect(page.getByText("Nothing is written down yet.")).toBeVisible();

  // By dragging on the wide page, by typing on the others: both give the same place.
  await page.getByRole("button", { name: "+ New statement" }).press("Enter");
  if (width === 1440) {
    await sheet.scrollIntoViewIfNeeded();
    const box = (await sheet.boundingBox())!;
    await page.mouse.move(box.x + box.width * .4, box.y + box.height * .34);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * .5, box.y + box.height * .4);
    await page.mouse.move(box.x + box.width * .6, box.y + box.height * .47);
    await page.mouse.up();
  } else for (const [side, value] of [["Left, %", "40"], ["Right, %", "60"], ["Top, %", "34"], ["Bottom, %", "47"]]) {
    await form.getByLabel(side).focus();
    await page.keyboard.type(value);
  }
  expect(Math.abs(Number(await form.getByLabel("Right, %").inputValue()) - 60)).toBeLessThan(.5);
  expect(Math.abs(Number(await form.getByLabel("Top, %").inputValue()) - 34)).toBeLessThan(.5);
  const mark = (await original.getByTestId("source-mark").boundingBox())!, at = (await sheet.boundingBox())!;
  expect(Math.abs(mark.x - (at.x + at.width * .4))).toBeLessThan(3);

  // What is missing is said, and the first of it takes the focus.
  await form.getByRole("button", { name: "Save as a suggestion" }).press("Enter");
  await expect(form.getByText("Write what it says.")).toBeVisible();
  await expect(form.getByLabel("What it says")).toBeFocused();
  await page.keyboard.type("The opening in the display wall is 2.00 m wide");
  await form.getByRole("radio", { name: "Size" }).press("Space");
  await form.getByLabel("Which size").selectOption("width");
  await form.getByLabel("Size as written").fill("2.00");
  await form.getByLabel("Unit written on the drawing").selectOption("m");
  await expect(form.getByText("That is 2.00 m.")).toBeVisible();
  await form.getByLabel("What it is about").fill("Display wall opening");
  await expect(form.getByText("Kept as display-wall-opening.")).toBeVisible();
  await page.screenshot({ path: info.outputPath(`mark-${width}.png`), animations: "disabled" });
  expect(await violations(page)).toEqual([]);
  expect(await fits(page)).toBe(true);
  if (width === 390) expect(await small(page)).toEqual([]);

  // Stored, and the answer lost: a reload keeps the words, and trying again adds nothing twice.
  await loseNext(page, `**${api}/evidence`);
  await form.getByRole("button", { name: "Save as a suggestion" }).press("Enter");
  await expect(form.getByText("The answer has not arrived. Press Try again: nothing is saved twice.")).toBeVisible();
  page.once("dialog", (dialog) => void dialog.accept());
  await page.reload();
  await expect(form.getByLabel("What it says")).toHaveValue("The opening in the display wall is 2.00 m wide");
  await form.getByRole("button", { name: "Try again" }).press("Enter");
  await expect(page.getByText("Saved as a suggestion. It is not confirmed yet.")).toBeFocused();
  expect((await detail()).items.map((item) => [item.status, item.decision.intent, item.decision.outputIds])).toEqual([["suggested", { role: "dimension", axis: "width", metres: 2, metresPerUnit: 1 }, ["display-wall-opening"]]]);

  // Confirmed with a reason; the lost answer is found by reading the reference again.
  const [first] = (await detail()).items, row = page.getByTestId(`statement-${first.id}`);
  await loseNext(page, `**${api}/evidence/${first.id}/review`);
  await row.getByRole("button", { name: /^Confirm/ }).press("Enter");
  await page.getByLabel("How you know it is right").fill("Measured on site");
  await page.getByRole("button", { name: "Confirm", exact: true }).press("Enter");
  await expect(page.getByText("Confirmed by you.", { exact: true })).toBeFocused();
  await expect(row).toContainText("Reason: Measured on site");
  await expect(original.getByText("Page 1 of 2, landscape.")).toBeVisible();
  await page.screenshot({ path: info.outputPath(`source-${width}.png`), animations: "disabled" });

  // A second size for the same thing is refused, and what was typed stays.
  const other = { locator: { ...first.decision.locator }, intent: { role: "dimension", axis: "width", metres: 2.2, metresPerUnit: 1 }, outputIds: ["display-wall-opening"], confidence: "unverified" };
  const second = await (await context.request.post(`${api}/evidence`, { data: { operationId: crypto.randomUUID(), sourceId: source.id, version: 1, text: "Widen it to 2.20 m", decision: other } })).json() as { id: string };
  await page.reload();
  await page.getByTestId(`statement-${second.id}`).getByRole("button", { name: /^Confirm/ }).click();
  await page.getByLabel("How you know it is right").fill("The client asked");
  await page.getByLabel("How you know it is right").press("Enter");
  await expect(page.getByText(/This conflicts with a confirmed size.*The sizes are 2\.00 m and 2\.20 m.*The confirmed one is “The opening in the display wall/)).toBeVisible();
  await expect(page.getByLabel("How you know it is right")).toHaveValue("The client asked");
  await expect(page.getByLabel("How you know it is right")).toBeFocused();
  await page.getByRole("button", { name: "Cancel" }).click();
  await page.getByTestId(`statement-${second.id}`).getByRole("button", { name: /^Dismiss/ }).click();
  await page.getByLabel("Why you dismiss it").fill("Only an idea");
  await page.getByRole("button", { name: "Dismiss", exact: true }).click();
  await expect(page.getByText("Dismissed. It stays in the history.")).toBeFocused();

  // The file is replaced in another tab while a correction is being written.
  await row.getByRole("button", { name: /^Correct/ }).press("Enter");
  await form.getByLabel("What it says").fill("The opening is 1.90 m wide");
  await form.getByLabel("Size as written").fill("1.90");
  await form.getByLabel("Why you are correcting it").fill("The new plan says so");
  expect((await context.request.post(`${api}/evidence/sources/${source.id}/versions`, { data: { baseVersion: 1, fileId: await upload(await plan(1.9), "Plan A-101 rev 4.pdf") } })).ok()).toBe(true);
  await form.getByLabel("Why you are correcting it").press("Enter");
  await expect(form.getByText("Version 2 replaced the file while you were writing.", { exact: false })).toBeVisible();
  await expect(form.getByRole("button", { name: "Save the correction" })).toBeFocused();
  await expect(form.getByLabel("What it says")).toHaveValue("The opening is 1.90 m wide");
  await form.getByRole("button", { name: "The place is right" }).press("Enter");
  await form.getByRole("button", { name: "Save the correction" }).press("Enter");
  await expect(page.getByText("The correction is saved as confirmed by you.", { exact: true })).toBeFocused();
  expect((await detail()).items.map((item) => [item.text, item.status, item.version, item.corrects])).toEqual(expect.arrayContaining([
    ["The opening is 1.90 m wide", "confirmed", 2, first.id], ["The opening in the display wall is 2.00 m wide", "dismissed", 1, null]]));

  // Two versions side by side, with no claim about what differs.
  await page.getByRole("button", { name: "Compare version 1 with version 2" }).press("Enter");
  const compare = page.getByTestId("compare");
  await expect(compare.getByRole("button", { name: "Stop comparing" })).toBeFocused();
  await expect(compare.getByText("Compare them yourself: the app does not look for differences.")).toBeVisible();
  await expect(compare.getByRole("img", { name: "Page 1 of the reference PDF" })).toHaveCount(2);
  await expect(compare.getByText("Page 1 of 2, landscape.")).toHaveCount(2);
  await page.screenshot({ path: info.outputPath(`compare-${width}.png`), animations: "disabled" });
  expect(await violations(page)).toEqual([]);
  expect(await fits(page)).toBe(true);
  if (width === 390) expect(await small(page)).toEqual([]);
  await compare.getByRole("button", { name: "Stop comparing" }).press("Enter");
  await expect(page.getByRole("button", { name: "Compare version 1 with version 2" })).toBeFocused();

  // A use is recorded once although its answer is lost, and can be withdrawn.
  await loseNext(page, `**${api}/evidence/sources/${source.id}/approvals`);
  await page.getByRole("button", { name: "Record a use" }).press("Enter");
  const use = page.getByRole("form", { name: "Record a use" });
  await use.getByLabel("What for").selectOption("planning");
  await use.getByLabel("Who will see it").fill("Design team");
  await use.getByLabel("At which venue").fill("Gallery A");
  await expect(use.getByText("Nothing is sent by recording this.")).toBeVisible();
  expect(await violations(page)).toEqual([]);
  await use.getByRole("button", { name: "Record this use" }).press("Enter");
  await expect(page.getByText("Recorded. Nothing was sent.")).toBeFocused();
  expect((await detail()).approvals).toHaveLength(1);
  await page.getByRole("button", { name: "Withdraw: Planning, for Design team, at Gallery A" }).click();
  await expect(page.getByText("Withdrawn. Nothing was sent.")).toBeFocused();

  // Deleting the file says what goes and what stays; the reference is still there and says so.
  await page.getByRole("button", { name: "Delete the file…" }).press("Enter");
  const dialog = page.getByRole("alertdialog");
  await expect(dialog.getByText("Nothing else in this project uses it.")).toBeVisible();
  await expect(dialog).toContainText("The reference, its statements and its decisions stay");
  await expect(dialog).toHaveCSS("opacity", "1");
  expect(await violations(page, '[role="alertdialog"]')).toEqual([]);
  await dialog.getByRole("button", { name: "Delete the file" }).press("Enter");
  await expect(page.getByText("The file is deleted. The reference and its statements are still here.")).toBeFocused();
  await expect(original.getByText("This file was deleted, so it cannot be shown.")).toBeVisible();
  await expect(page.getByRole("button", { name: "+ New statement" })).toHaveCount(0);
  // The same file brings it back.
  await page.getByRole("button", { name: "Add a new version" }).press("Enter");
  const add = page.getByTestId("add-reference");
  await expect(add.getByLabel("Which reference")).toHaveValue(source.id);
  await add.getByTestId("input-reference-file").setInputFiles({ name: "Plan A-101 rev 4.pdf", mimeType: "application/pdf", buffer: await plan(1.8) });
  await add.getByRole("button", { name: "Add", exact: true }).press("Enter");
  await expect(add.getByText(/is now version 3 of Plan A-101\.pdf/)).toBeVisible();
  await add.getByRole("button", { name: "Done" }).press("Enter");
  await expect(original.getByText("Page 1 of 2, landscape.")).toBeVisible();
  await expect(page.getByText("To check again: read in version 2")).toBeVisible();
  // Said once: the dismissed ones need no second look.
  await expect(page.getByText("The file was replaced, so this size cannot be confirmed as it is.", { exact: false })).toBeVisible();

  await page.getByRole("button", { name: "Remove the reference…" }).press("Enter");
  await expect(dialog).toContainText("3 versions in its history, 3 statements and 2 recorded decisions go with it.");
  await expect(dialog).toContainText("The files stay in the project");
  await dialog.getByRole("button", { name: "Remove the reference" }).press("Enter");
  await expect(page).toHaveURL(new RegExp(`${library}$`));
  await expect(page.getByTestId("references-empty")).toBeVisible();
  expect(await (await context.request.get(`${api}/files`)).json()).toHaveLength(2);
  expect(outside).toEqual([]);
});

for (const [width, height] of [[1440, 900], [768, 1024], [390, 844]]) test(`a size is picked from a PDF's own text at ${width}px`, async ({ page, context }, info) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width, height });
  // The plan, with what is not a size written on it; a page turned and cropped, with one size in three pieces; and a page with a picture only.
  const doc = await PDFDocument.load(await plan(2, 1)), font = await doc.embedFont(StandardFonts.Helvetica), [first] = doc.getPages();
  for (const [text, x, y] of [["Scale 1:50", 410, 40], ["12.03.2026", 500, 40], ["Bench 1,250 mm long", 110, 180]] as const) first.drawText(text, { x, y, size: 12, font });
  const turned = doc.addPage([600, 400]);
  turned.setCropBox(100, 50, 500, 300);
  turned.setRotation(degrees(90));
  for (const [text, x] of [["2.4", 300], ["0", 319], ["m", 334]] as const) turned.drawText(text, { x, y: 200, size: 14, font });
  doc.addPage([400, 400]).drawImage(await doc.embedPng(readFileSync("client/public/favicon.png")), { x: 100, y: 100, width: 200, height: 200 });
  const { path, detail } = await setUp(context, `reference-sizes-${width}`, Buffer.from(await doc.save()));
  await page.goto(path);
  const original = page.getByTestId("original"), form = page.getByTestId("statement-form"), ask = original.getByRole("button", { name: "Sizes in the text" });
  await expect(original.getByText("Page 1 of 3, landscape.")).toBeVisible();
  const asked: string[] = [];
  page.on("request", (request) => asked.push(request.url()));
  await ask.press("Enter");
  await expect(original.getByText("3 lines on page 1 may hold a size.", { exact: false })).toBeVisible();
  await expect(ask).toBeFocused();
  await expect(original.getByRole("listitem").getByRole("button")).toHaveText(["Use 12.00", "Use 2.00", "Use 1,250 mm"]);
  // Read in the browser: nothing is asked of any address.
  expect(asked).toEqual([]);
  expect(await violations(page)).toEqual([]);
  expect(await fits(page)).toBe(true);
  if (width === 390) expect(await small(page)).toEqual([]);
  await page.screenshot({ path: info.outputPath(`pdf-sizes-${width}.png`), animations: "disabled" });

  // By keyboard into the form. Nothing is saved, and what the line leaves open is left open.
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  if (await original.getByRole("button", { name: "Use 12.00" }).evaluate((node) => node === document.activeElement)) await page.keyboard.press("Tab");
  await expect(original.getByRole("button", { name: "Use 2.00", exact: true })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByText("The line from page 1 is in the form. It writes no unit with this size, so choose one.", { exact: false })).toBeFocused();
  await expect(form.getByLabel("What it says")).toHaveValue("2.00");
  await expect(form.getByLabel("Size as written")).toHaveValue("2.00");
  await expect(form.getByLabel("Unit written on the drawing")).toHaveValue("");
  await expect(form.getByLabel("Which size")).toHaveValue("");
  const mark = (await original.getByTestId("source-mark").boundingBox())!, sheet = (await original.getByRole("img", { name: "Page 1 of the reference PDF" }).boundingBox())!;
  // The plan writes it 302 to 338 from the left, on a line 214 from the top.
  const near = (value: number, wanted: number) => expect(Math.abs(value - wanted)).toBeLessThan(.02);
  near((mark.x - sheet.x) / sheet.width, 302 / 640); near((mark.x + mark.width - sheet.x) / sheet.width, 338 / 640); near((mark.y + mark.height - sheet.y) / sheet.height, 217 / 560);

  // The turned page: picked in place of what is there only after a yes.
  await original.getByRole("button", { name: "Next page" }).press("Enter");
  await expect(original.getByText("Page 2 of 3, turned 90° as the file asks", { exact: false })).toBeVisible();
  await ask.press("Enter");
  await original.getByRole("button", { name: "Use 2.40 m" }).press("Enter");
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("The new statement is not empty.");
  await expect(dialog).toHaveCSS("opacity", "1");
  expect(await violations(page, '[role="alertdialog"]')).toEqual([]);
  await dialog.getByRole("button", { name: "Keep what is there" }).press("Enter");
  await expect(original.getByRole("button", { name: "Use 2.40 m" })).toBeFocused();
  await expect(form.getByLabel("What it says")).toHaveValue("2.00");
  await page.keyboard.press("Enter");
  await dialog.getByRole("button", { name: "Replace it" }).press("Enter");
  await expect(page.getByText("The line from page 2 is in the form.", { exact: false })).toBeFocused();
  await expect(form.getByLabel("Page")).toHaveValue("2");
  await expect(form.getByLabel("Unit written on the drawing")).toHaveValue("m");
  // Seen turned to the right, 300 wide and 500 high: the text runs down, from 200 to 246, and its line is 150 from the left.
  for (const [side, wanted] of [["Left, %", 48.8], ["Right, %", 54.7], ["Top, %", 40], ["Bottom, %", 49.2]] as const) near(Number(await form.getByLabel(side).inputValue()) / 100, wanted / 100);
  expect((await detail()).items).toEqual([]);
  await page.screenshot({ path: info.outputPath(`pdf-sizes-form-${width}.png`), animations: "disabled" });

  await form.getByLabel("Which size").selectOption("height");
  await form.getByLabel("What it is about").fill("door");
  await form.getByRole("button", { name: "Save as a suggestion" }).press("Enter");
  await expect(page.getByText("Saved as a suggestion. It is not confirmed yet.")).toBeFocused();
  expect((await detail()).items.map((item) => [item.text, item.status, item.decision.intent])).toEqual([["2.40 m", "suggested", { role: "dimension", axis: "height", metres: 2.4, metresPerUnit: 1 }]]);

  await original.getByRole("button", { name: "Next page" }).press("Enter");
  await expect(original.getByText("Page 3 of 3. It holds no text", { exact: false })).toBeVisible();
  await ask.press("Enter");
  await expect(original.getByText("No text on this page. Mark it by hand.")).toBeVisible();
});

test("a photo cannot confirm a size, and says so before saving", async ({ page, context }) => {
  const { path, detail } = await setUp(context, "reference-photo", readFileSync("client/public/favicon.png"), "Wall.png", "image/png");
  const reader: string[] = [];
  page.on("request", (request) => { if (/\/assets\/.*pdf/.test(request.url())) reader.push(request.url()); });
  await page.goto(path);
  await expect(page.getByRole("img", { name: "Reference picture" })).toBeVisible();
  await page.getByRole("button", { name: "+ New statement" }).click();
  const form = page.getByTestId("statement-form");
  for (const [side, value] of [["Left, %", "10"], ["Right, %", "50"], ["Top, %", "10"], ["Bottom, %", "50"]]) await form.getByLabel(side).fill(value);
  await form.getByLabel("What it says").fill("About 3 m high");
  await form.getByRole("radio", { name: "Size" }).check();
  await expect(form.getByText("A photo has no scale, so it cannot confirm a size.", { exact: false })).toBeVisible();
  await form.getByLabel("Which size").selectOption("height");
  await form.getByLabel("Unit written on the drawing").selectOption("none");
  await form.getByLabel("Size as written").fill("3");
  await form.getByLabel("What it is about").fill("wall");
  await form.getByRole("button", { name: "Save as a suggestion" }).click();
  const [item] = await expect.poll(async () => (await detail()).items).toHaveLength(1).then(async () => (await detail()).items);
  const row = page.getByTestId(`statement-${item.id}`);
  await expect(row).toContainText("A photo has no scale, so this size stays a suggestion.");
  await expect(row.getByRole("button", { name: /^Confirm/ })).toHaveCount(0);
  // The reader of PDFs is not fetched for a picture.
  expect(reader).toEqual([]);
});

test("another account in this browser saves nothing, and the words come back to the one that wrote them", async ({ page, context }) => {
  const { path, detail } = await setUp(context, "reference-mine", await plan(2));
  await page.goto(path);
  await page.getByRole("button", { name: "+ New statement" }).click();
  const form = page.getByTestId("statement-form");
  for (const [side, value] of [["Left, %", "10"], ["Right, %", "50"], ["Top, %", "10"], ["Bottom, %", "50"]]) await form.getByLabel(side).fill(value);
  await form.getByLabel("What it says").fill("Keep the exit clear");
  await form.getByRole("radio", { name: "Context" }).check();
  await form.getByLabel("What it is about").fill("exit");
  const mine = await context.cookies();
  await context.clearCookies();
  await fixtureOwner(context, "reference-theirs");
  await form.getByRole("button", { name: "Save as a suggestion" }).click();
  await expect(form.getByText("This browser is now signed in to another account. Nothing was saved.", { exact: false })).toBeVisible();
  await expect(form.getByLabel("What it says")).toHaveValue("Keep the exit clear");
  // The other account sees neither the reference nor the words.
  page.on("dialog", (dialog) => void dialog.accept());
  await page.reload();
  await expect(page.getByRole("heading", { name: "Reference not found" })).toBeVisible();
  await expect(page.getByText("Keep the exit clear")).toHaveCount(0);
  await context.clearCookies();
  await context.addCookies(mine);
  await page.reload();
  await expect(form.getByLabel("What it says")).toHaveValue("Keep the exit clear");
  await form.getByRole("button", { name: "Save as a suggestion" }).click();
  await expect(page.getByText("Saved as a suggestion. It is not confirmed yet.")).toBeVisible();
  expect((await detail()).items).toHaveLength(1);
});
