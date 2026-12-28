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
  await expect(page.getByText("Upload failed", { exact: true })).toBeVisible();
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
    await expect(again.getByRole("status").filter({ hasText: "Which width should the brief use?" })).toBeVisible();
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

test("an edited draft keeps its details, size and project after work in another project", async ({ page, context }) => {
  await fixtureOwner(context, "draft-kept-elsewhere");
  const api = context.request;
  const project = async (title: string) => {
    const made = await api.post("/api/projects", { data: { title, category: "stage-design", chatType: "concept" } });
    expect(made.status()).toBe(201);
    return (await made.json() as { id: string }).id;
  };
  const fair = await project("Fair"), opera = await project("Opera");
  const fields = { audience: "Families", access: "Step-free", units: "ft" }, fixedDimensions = { width: 12, depth: 8, height: 4 };
  const saved = await api.put(`/api/projects/${opera}/brief-draft`, { data: { baseVersion: 0, mutationId: crypto.randomUUID(), brief, discipline: "film", references: [], fields, fixedDimensions } });
  expect(saved.status(), await saved.text()).toBe(201);
  const form = await editor(page);
  await expect(form.getByRole("combobox", { name: "Project" })).toHaveValue(opera);
  await form.getByRole("button", { name: "Resume saved draft" }).press("Enter");
  const text = form.getByRole("textbox", { name: "Brief", exact: true });
  await expect(text).toHaveValue(brief);
  await text.fill(`${brief} Deux longs bancs.`);
  await expect(form.getByTestId("brief-kept")).toContainText("Draft kept");
  // Work in the other project makes it the most recent one.
  await page.goto("/files");
  const scene = await api.post(`/api/projects/${fair}/scenes`, { data: { title: "Fair stand", discipline: "stage", bounds: fixedDimensions } });
  expect(scene.status(), await scene.text()).toBe(201);
  const again = await editor(page);
  await expect(again.getByRole("combobox", { name: "Project" })).toHaveValue(opera);
  await expect(again.getByRole("textbox", { name: "Brief", exact: true })).toHaveValue(`${brief} Deux longs bancs.`);
  await expect(again.getByRole("textbox", { name: "Audience" })).toHaveValue("Families");
  await again.getByRole("button", { name: "Save draft", exact: true }).press("Enter");
  await expect(again.getByText("Draft saved.", { exact: true })).toBeVisible();
  expect(await (await api.get(`/api/projects/${opera}/brief-draft`)).json()).toMatchObject({ version: 2, brief: `${brief} Deux longs bancs.`, discipline: "film", fields, fixedDimensions });
  expect((await api.get(`/api/projects/${fair}/brief-draft`)).status()).toBe(404);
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

    // Opened large inside the app: nothing leaves its address, and Enlarge brings the mark into view.
    const outside: string[] = [], origin = new URL(page.url()).origin;
    page.on("request", request => { if (!request.url().startsWith(origin) && !/^(data|blob):/.test(request.url())) outside.push(request.url()); });
    const open = evidence.getByRole("button", { name: "Open picture" });
    await open.press("Enter");
    const original = page.getByRole("dialog", { name: "The original picture" });
    await expect.poll(() => original.getByRole("img", { name: "Reference picture" }).evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
    await original.screenshot({ path: test.info().outputPath("original-fit.png"), animations: "disabled" });
    await original.getByRole("button", { name: "Enlarge" }).press("Enter");
    const frame = (await original.getByRole("region", { name: "The picture" }).boundingBox())!, near = (await original.getByTestId("source-mark").boundingBox())!;
    const [x, y] = [near.x + near.width / 2, near.y + near.height / 2];
    expect(x > frame.x && x < frame.x + frame.width && y > frame.y && y < frame.y + frame.height).toBe(true);
    expect(near.width).toBeGreaterThan(mark.width);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect((await new AxeBuilder({ page }).include('[role="dialog"]').analyze()).violations.map(v => v.id)).toEqual([]);
    await original.screenshot({ path: test.info().outputPath("original-near.png"), animations: "disabled" });
    await page.keyboard.press("Escape");
    await expect(open).toBeFocused();
    expect(outside).toEqual([]);
  });
}

for (const width of [1440, 390]) {
  test(`reopens both reference states and resolves a same-prose draft conflict by keyboard at ${width}px`, async ({ page, context }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await fixtureOwner(context, "brief-editor-missing-reference");
    const api = context.request;
    const created = await api.post("/api/projects", { data: { title: "Draft recovery fixture", category: "stage-design", chatType: "concept" } });
    expect(created.status()).toBe(201);
    const { id } = await created.json() as { id: string };
    const endpoint = `/api/projects/${id}/brief-draft`;
    const headers = { "Content-Type": "image/png", "X-Filename": "fixture.png" };
    const asset = await api.post("/api/assets", { data: png, headers });
    const file = await api.post(`/api/projects/${id}/files`, { data: png, headers });
    expect(asset.status()).toBe(201);
    expect([200, 201]).toContain(file.status());
    const { key } = await asset.json() as { key: string };
    const { id: fileId } = await file.json() as { id: string };
    const fields = { audience: "Families", dwell: "Five minutes", access: "Step-free", deliverables: "Plan and cue sheet", units: "ft" };
    const content = {
      brief, discipline: "film", fields, fixedDimensions: { width: 12, depth: 8, height: 4 },
      references: [{ kind: "asset", key }, { kind: "file", fileId }],
    };
    const put = (baseVersion: number, value = content) => api.put(endpoint, { data: {
      ...value, baseVersion, mutationId: crypto.randomUUID(),
    } });
    const read = async () => (await (await api.get(endpoint)).json()) as BriefDraft;
    expect((await put(0)).status()).toBe(201);
    // The draft uses this file, so deleting it is refused until that is confirmed (#1103).
    const refused = await api.delete(`/api/projects/${id}/files/${fileId}`);
    expect(refused.status()).toBe(409);
    expect(await refused.json()).toMatchObject({ details: { reason: "file_in_use", usedBy: [{}] } });
    expect((await read()).references.map(reference => reference.status)).toEqual(["ready", "ready"]);
    expect((await api.delete(`/api/projects/${id}/files/${fileId}?confirm=used`)).status()).toBe(204);
    const breakdowns: string[] = [];
    await page.route("**/api/breakdowns", route => {
      if (route.request().method() !== "POST") return route.fallback();
      breakdowns.push(route.request().method());
      return route.abort();
    });
    const panel = await editor(page);
    const resume = panel.getByRole("button", { name: "Resume saved draft" });
    const next = (text: string) => panel.getByRole("status").filter({ hasText: text });
    await resume.press("Enter");
    await expect(next("Can you replace the unavailable reference?")).toBeVisible();
    await expect(panel.getByText("Saved reference 1", { exact: true })).toBeVisible();
    await expect(panel.getByText("Saved reference 2 · unavailable", { exact: true })).toBeVisible();
    await expect(panel.getByRole("textbox", { name: "Brief", exact: true })).toHaveValue(brief);
    for (const [label, value] of [
      ["Audience", fields.audience], ["Dwell intent", fields.dwell],
      ["Access requirements", fields.access], ["Deliverables", fields.deliverables],
    ]) await expect(panel.getByRole("textbox", { name: label, exact: true })).toHaveValue(value);
    await expect(panel.getByRole("combobox", { name: "Venue units", exact: true })).toHaveValue("ft");

    const audience = panel.getByRole("textbox", { name: "Audience", exact: true });
    await audience.fill("Local audience edit");
    expect((await put(1, { ...content, fields: { ...fields, dwell: "Ten minutes in the other tab" } })).status()).toBe(200);
    await resume.press("Enter");
    await expect(next("Which draft version should you continue with?")).toBeVisible();
    await expect(next("Can you replace the unavailable reference?")).toHaveCount(0);
    await expect(audience).toHaveValue("Local audience edit");
    await expect(panel.getByRole("textbox", { name: "Dwell intent" })).toHaveValue(fields.dwell);
    expect((await read()).version).toBe(2);
    const axe = await new AxeBuilder({ page }).include("#scenes-brief").analyze();
    expect(axe.violations.map(rule => ({ id: rule.id, targets: rule.nodes.map(node => node.target) }))).toEqual([]);

    if (width === 1440) {
      await panel.getByRole("button", { name: "Use saved version", exact: true }).press("Enter");
      await expect(panel.getByText("Saved draft and experience details", { exact: true })).toBeFocused();
      await expect(audience).toHaveValue(fields.audience);
      await expect(panel.getByRole("textbox", { name: "Dwell intent" })).toHaveValue("Ten minutes in the other tab");
      expect((await read()).version).toBe(2);
    } else {
      const saveLocal = panel.getByRole("button", { name: "Save my edits over saved draft", exact: true });
      expect((await put(2, { ...content, fields: { ...fields, dwell: "A newer edit from the other tab" } })).status()).toBe(200);
      await saveLocal.press("Enter");
      await expect(panel.getByRole("alert")).toContainText("A newer draft is available.");
      await expect(audience).toHaveValue("Local audience edit");
      expect(await read()).toMatchObject({ version: 3, fields: { dwell: "A newer edit from the other tab" } });
      await saveLocal.press("Enter");
      await expect(next("Draft saved.")).toBeVisible();
      await expect(panel.getByText("Saved draft and experience details", { exact: true })).toBeFocused();
      expect(await read()).toMatchObject({ version: 4, discipline: content.discipline,
        fixedDimensions: content.fixedDimensions, fields: { ...fields, audience: "Local audience edit" } });
    }
    expect((await read()).references.map(reference => reference.status)).toEqual(["ready", "missing"]);
    expect(breakdowns).toEqual([]);
  });
}
