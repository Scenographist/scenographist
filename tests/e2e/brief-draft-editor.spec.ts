import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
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
    await expect(again.getByRole("region", { name: "Saved reference evidence" })).toContainText("Conflicting width: 2.00 m / 2.20 m");
  } finally {
    await reopened.close();
  }
});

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
    expect((await api.delete(`/api/projects/${id}/files/${fileId}`)).status()).toBe(204);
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
