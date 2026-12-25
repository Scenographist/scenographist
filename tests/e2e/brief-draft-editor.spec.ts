import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { fixtureOwner } from "./fixture-auth";
import { briefDestinationKnown } from "./brief-destination";
import type { BriefDraft } from "../../shared/brief-draft";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWQkAAAAASUVORK5CYII=", "base64");
const brief = "Salon des projections. Entrée de 2 m avec un banc et une sortie sur le côté.";
async function editor(page: Page) {
  await page.goto("/dashboard");
  await briefDestinationKnown(page);
  await page.getByText("Saved draft and experience details", { exact: true }).press("Enter");
  return page.getByRole("region", { name: "Brief", exact: true });
}

test("save, reopen and complete an interrupted experiential draft using the real brief", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await fixtureOwner(context, "draft-editor-restart");
  const newProject = await context.request.post("/api/projects", {
    data: { title: "Projection foyer", category: "stage-design", chatType: "concept" },
  });
  expect(newProject.status()).toBe(201);
  const { id } = await newProject.json() as { id: string };
  const page = await context.newPage();
  const first = await editor(page);
  await first.getByRole("textbox", { name: "Brief", exact: true }).fill(brief);
  for (const [name, value] of [
    ["Audience", "Families and invited visitors"], ["Dwell intent", "Pause for 30 seconds"],
    ["Access requirements", "Step-free entrance"], ["Deliverables", "Plan and cue sheet"],
  ]) await first.getByRole("textbox", { name }).fill(value);
  await first.getByRole("combobox", { name: "Venue units" }).selectOption("ft");
  await first.getByTestId("input-reference").setInputFiles({ name: "first.png", mimeType: "image/png", buffer: png });
  await expect(first.getByText("first.png")).toBeVisible();
  await page.route("**/api/assets", route => route.abort("connectionreset"), { times: 1 });
  const second = { name: "second.png", mimeType: "image/png", buffer: Buffer.concat([png, Buffer.from("second")]) };
  await first.getByTestId("input-reference").setInputFiles(second);
  await expect(page.getByText("Upload failed")).toBeVisible();
  await first.getByRole("button", { name: "Save draft", exact: true }).press("Enter");
  await expect(first.getByText("Draft saved.", { exact: true })).toBeVisible();
  const savedAuth = await context.storageState();
  await context.close();

  const reopened = await browser.newContext({ storageState: savedAuth, viewport: { width: 390, height: 844 } });
  try {
    const again = await editor(await reopened.newPage());
    await again.getByRole("button", { name: "Resume saved draft" }).press("Enter");
    await expect(again.getByText("Saved draft reloaded.")).toBeVisible();
    await expect(again.getByRole("textbox", { name: "Brief", exact: true })).toHaveValue(brief);
    await expect(again.getByRole("combobox", { name: "Venue units" })).toHaveValue("ft");
    await expect(again.getByText("Saved reference 1", { exact: true })).toBeVisible();
    await again.getByTestId("input-reference").setInputFiles(second);
    await expect(again.getByText("second.png")).toBeVisible();
    await again.getByRole("button", { name: "Save draft", exact: true }).press("Enter");
    await expect(again.getByText("Draft saved.", { exact: true })).toBeVisible();
    const result = await (await reopened.request.get(`/api/projects/${id}/brief-draft`)).json() as BriefDraft;
    expect(result.version).toBe(2);
    expect(result.references.map(reference => reference.status)).toEqual(["ready", "ready"]);
    expect(result.fields).toEqual({
      audience: "Families and invited visitors", dwell: "Pause for 30 seconds",
      access: "Step-free entrance", deliverables: "Plan and cue sheet", units: "ft",
    });
    for (const [index, metres] of [2, 2.2].entries()) {
      const bound = await reopened.request.post(`/api/projects/${id}/brief-draft/assertions`, { data: {
        baseVersion: result.version + index, mutationId: crypto.randomUUID(),
        change: { kind: "bind", decision: {
          id: `opening-${index}`, locator: { kind: "brief-text", start: 0, end: 20 },
          intent: { role: "dimension", axis: "width", metres, metresPerUnit: 1 },
          confidence: "unverified", outputIds: ["opening"],
        } },
      } });
      expect(bound.status()).toBe(200);
    }
    await again.getByRole("button", { name: "Resume saved draft" }).press("Enter");
    const evidence = again.getByRole("region", { name: "Saved reference evidence" });
    await expect(evidence).toContainText("Conflicting width: 2.00 m / 2.20 m");
    // #551: settle it by keyboard. Focus stays on the outcome and the draft can still be saved.
    await evidence.getByRole("textbox", { name: "Reason (optional)" }).fill("Measured on site");
    await expect(evidence.getByRole("button", { name: "Keep current · 2.00 m" })).toBeEnabled();
    await evidence.getByRole("button", { name: "Propose change · 2.20 m" }).press("Enter");
    const outcome = evidence.getByText("2.20 m from Brief excerpt confirmed.");
    await expect(outcome).toBeFocused();
    await expect(evidence.getByRole("group")).toHaveCount(0);
    await again.getByRole("button", { name: "Save draft", exact: true }).press("Enter");
    await expect(again.getByText("Draft saved.", { exact: true })).toBeVisible();
    const settled = await (await reopened.request.get(`/api/projects/${id}/brief-draft`)).json() as BriefDraft;
    expect(settled.assertionConflicts).toEqual([]);
    expect(settled.assertions).toMatchObject([
      { id: "opening-0", status: "dismissed", rationale: "Measured on site" },
      { id: "opening-1", status: "confirmed", rationale: "Measured on site" },
    ]);
  } finally {
    await reopened.close();
  }
});

for (const [width, height] of [[1440, 900], [390, 844]] as const) {
  test(`conflicting sources show where each value was read at ${width} px`, async ({ page, context }) => {
    await page.setViewportSize({ width, height });
    await fixtureOwner(context, `source-region-${width}`);
    const { id } = await (await context.request.post("/api/projects", { data: { title: "Plan and sketch", category: "stage-design", chatType: "concept" } })).json() as { id: string };
    const text = "Pavilion with one opening. The sketch note says the opening is 2.20 m wide, beside a low bench.";
    const start = text.indexOf("2.20 m wide"), locators = [];
    const upload = async (contentType: string, data: Buffer) => {
      const file = await context.request.post(`/api/projects/${id}/files`, { headers: { "content-type": contentType, "x-filename": "reference" }, data });
      expect(file.status(), await file.text()).toBe(201);
      return (await file.json() as { id: string }).id;
    };
    const { PDFDocument } = await import("pdf-lib");
    const pdf = await PDFDocument.create();
    for (let i = 0; i < 3; i++) pdf.addPage();
    locators.push(
      { kind: "pdf", fileId: await upload("application/pdf", Buffer.from(await pdf.save())), page: 3, region: { left: .1, top: .2, right: .6, bottom: .5 } },
      { kind: "brief-text", start, end: start + 11 },
      { kind: "image", fileId: await upload("image/png", readFileSync("client/public/favicon.png")), region: { left: .25, top: .5, right: .75, bottom: 1 } },
    );
    const saved = await context.request.put(`/api/projects/${id}/brief-draft`, { data: { baseVersion: 0, mutationId: crypto.randomUUID(), brief: text, discipline: null, references: [], fields: {} } });
    expect(saved.status(), await saved.text()).toBe(201);
    const intents = [{ role: "dimension", axis: "width", metres: 2, metresPerUnit: 1 }, { role: "dimension", axis: "width", metres: 2.2, metresPerUnit: 1 }, { role: "palette", description: "Warm timber" }];
    for (const [i, locator] of locators.entries()) {
      const bound = await context.request.post(`/api/projects/${id}/brief-draft/assertions`, { data: { baseVersion: i + 1, mutationId: crypto.randomUUID(),
        change: { kind: "bind", decision: { id: `source-${i}`, locator, intent: intents[i], confidence: "unverified", outputIds: ["opening"] } } } });
      expect(bound.status(), await bound.text()).toBe(200);
    }
    const form = await editor(page);
    await form.getByRole("button", { name: "Resume saved draft" }).press("Enter");
    const evidence = form.getByRole("region", { name: "Saved reference evidence" });
    const conflict = evidence.getByRole("group", { name: "Conflicting width: 2.00 m / 2.20 m" });
    await expect(conflict.locator("mark")).toHaveText("2.20 m wide");
    await expect(conflict).toContainText("Page 3, 10% to 60% from the left, 20% to 50% from the top");
    await expect(conflict.getByRole("link", { name: "Open page 3" })).toHaveAttribute("href", /\/files\/[0-9a-f]{64}#page=3$/);

    // The picture opens by keyboard, with the mark over the area that was read.
    const show = evidence.getByRole("button", { name: "Show source 3, Image crop" });
    await show.press("Enter");
    await expect(evidence.getByRole("button", { name: "Hide source 3, Image crop" })).toBeFocused();
    const picture = evidence.getByRole("img", { name: "Reference picture" });
    await expect.poll(() => picture.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
    const [box, mark] = [(await picture.boundingBox())!, (await evidence.getByRole("listitem").getByTestId("source-mark").boundingBox())!];
    expect(Math.abs(mark.x - (box.x + box.width / 4))).toBeLessThan(2);
    expect(Math.abs(mark.y - (box.y + box.height / 2))).toBeLessThan(2);
    expect(Math.abs(mark.width - box.width / 2)).toBeLessThan(2);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect((await new AxeBuilder({ page }).include('[aria-label="Saved reference evidence"]').analyze()).violations.map(v => v.id)).toEqual([]);
    await evidence.screenshot({ path: test.info().outputPath("source-region.png") });
  });
}
