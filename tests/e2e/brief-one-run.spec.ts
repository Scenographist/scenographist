import { expect, test } from "@playwright/test";
import { fixtureOwner } from "./fixture-auth";
import { briefDestinationKnown } from "./brief-destination";
import type { Breakdown } from "../../shared/breakdown";
import type { Scene } from "../../shared/scene";

// #6: conflict, unknown scale, cancel and replay were each covered in a separate file.
// This is one designer taking one brief through all of them, without a model.
test("one brief goes through a conflict, a missing scale, a cancel and two lost replies to one free scene", async ({ page, context }) => {
  await fixtureOwner(context, "brief-one-run");
  const api = context.request;
  const { id } = await (await api.post("/api/projects", { data: { title: "Reading room", category: "stage-design", chatType: "concept" } })).json() as { id: string };
  const said = "A reading room with one opening. The plan says 2.00 m wide, the sketch says 2.20 m wide.";
  expect((await api.put(`/api/projects/${id}/brief-draft`, { data: { baseVersion: 0, mutationId: crypto.randomUUID(), brief: said, discipline: null, references: [], fields: {} } })).status()).toBe(201);
  const file = await api.post(`/api/projects/${id}/files`, { headers: { "content-type": "image/png", "x-filename": "photo.png" },
    data: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWQkAAAAASUVORK5CYII=", "base64") });
  expect(file.status()).toBe(201);
  const words = (text: string) => ({ kind: "brief-text", start: said.indexOf(text), end: said.indexOf(text) + text.length });
  const sources = [
    { locator: words("2.00 m wide"), metres: 2, metresPerUnit: 1 },
    { locator: words("2.20 m wide"), metres: 2.2, metresPerUnit: 1 },
    { locator: { kind: "image", fileId: (await file.json() as { id: string }).id, region: { left: 0, top: 0, right: 1, bottom: 1 } }, metres: 3, metresPerUnit: null },
  ];
  for (const [i, { locator, metres, metresPerUnit }] of sources.entries())
    expect((await api.post(`/api/projects/${id}/brief-draft/assertions`, { data: { baseVersion: i + 1, mutationId: crypto.randomUUID(), change: { kind: "bind", decision: {
      id: `source-${i}`, locator, intent: { role: "dimension", axis: "width", metres, metresPerUnit }, confidence: "unverified", outputIds: ["opening"] } } } })).status()).toBe(200);

  // No request may reach a model: hosted breakdown, chat, iterate or generate.
  const hosted: string[] = [];
  page.on("request", (r) => {
    const path = new URL(r.url()).pathname;
    if (r.method() === "POST" && /^\/api\/(breakdowns|generate|iterate|chats\/[^/]+\/messages)$/.test(path)) hosted.push(path);
  });
  const drafts = async () => (await api.get(`/api/projects/${id}/scenes`)).json() as Promise<Scene[]>;

  // Conflict: the two scaled sources disagree. The photo has no scale, so it is flagged and never offered as a choice.
  await page.goto("/dashboard");
  await briefDestinationKnown(page);
  await page.getByText("Saved draft and experience details", { exact: true }).press("Enter");
  const form = page.getByRole("region", { name: "Brief", exact: true });
  await form.getByRole("button", { name: "Resume saved draft" }).press("Enter");
  const evidence = form.getByRole("region", { name: "Saved reference evidence" });
  await expect(evidence.getByRole("listitem").filter({ hasText: "Scale needed" })).toHaveCount(1);
  const conflict = evidence.getByRole("group", { name: "Conflicting width: 2.00 m / 2.20 m" });
  await expect(evidence.getByRole("group")).toHaveCount(1);
  await conflict.getByRole("button", { name: "Propose change · 2.20 m" }).press("Enter");
  await expect(conflict).toHaveCount(0);
  await expect(evidence.getByRole("listitem").filter({ hasText: "2.20 m" })).toContainText("confirmed");

  // Unknown scale: sizes with no unit are refused before anything is written.
  const sheet = page.getByRole("dialog", { name: "New scene" });
  const open = async () => {
    await page.getByTestId("button-new-scene-header").press("Enter");
    // The button is a link whose page opens the sheet on a timer, so the sheet can arrive after the key press.
    await expect(sheet.getByText("More options").or(sheet.getByRole("combobox", { name: "Project", exact: true })).first()).toBeVisible();
    if (await sheet.getByText("More options").isVisible()) {
      await sheet.getByText("More options").press("Enter");
      await sheet.getByRole("button", { name: "Write a brief instead" }).press("Enter");
    }
  };
  const posts: string[] = [];
  page.on("request", (r) => { if (r.method() === "POST" && r.url().includes("/api/breakdowns")) posts.push(new URL(r.url()).pathname); });
  await open();
  await sheet.getByRole("combobox", { name: "Project", exact: true }).selectOption(id);
  const text = sheet.getByRole("textbox", { name: /brief/i }).first();
  await text.fill("Opening | set | 1 | 2.2 x 0.2 x 2.4 | birch plywood");
  await sheet.getByRole("button", { name: "Parse explicit dimensions" }).press("Enter");
  await expect(sheet.getByRole("alert")).toContainText("Missing dimensions stay unresolved");
  expect(posts).toEqual([]);

  // Cancel: closing the sheet here leaves the project as it was.
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  expect(posts).toEqual([]);
  expect(await drafts()).toEqual([]);

  // Replay 1: the draft is saved but its reply is lost. Retry returns that draft, not a second one.
  await open();
  await sheet.getByRole("combobox", { name: "Project", exact: true }).selectOption(id);
  await text.fill("Opening | set | 1 | 2.2 m x 0.2 m x 2.4 m | birch plywood");
  let first = "";
  await page.route("**/api/breakdowns/deterministic", async (route) => {
    if (first) return route.continue();
    first = (await (await route.fetch()).json() as Breakdown).id;
    await route.abort("failed");
  });
  await sheet.getByRole("button", { name: "Parse explicit dimensions" }).press("Enter");
  const again = page.waitForResponse((r) => r.url().endsWith("/api/breakdowns/deterministic") && r.ok());
  const retry = sheet.getByRole("button", { name: "Retry original draft" });
  // Shown at once, but disabled until the first request has settled; `press` does not wait for that.
  await expect(retry).toBeEnabled();
  await retry.press("Enter");
  expect(await (await again).json()).toMatchObject({ id: first, quotedCredits: 0, modelId: "explicit-lines/v1" });
  await expect(sheet.getByLabel("Element 1", { exact: true })).toHaveValue("Opening");

  // Replay 2: the confirmation reaches the server and its reply is lost. Confirming again opens the same scene.
  let confirmed = "";
  await page.route(`**/api/breakdowns/${first}/confirm`, async (route) => {
    if (confirmed) return route.continue();
    confirmed = await (await route.fetch()).text();
    await route.abort("failed");
  });
  await sheet.getByRole("button", { name: "Review confirmation" }).press("Enter");
  const draft = sheet.getByRole("button", { name: /Draft blockout/ });
  await draft.press("Enter");
  await expect.poll(() => confirmed).not.toBe("");
  await expect(draft).toBeEnabled();
  await draft.press("Enter");
  await expect(page).toHaveURL(/\/studio\//);

  const scenes = await drafts();
  expect(scenes).toHaveLength(1);
  const scene = await (await api.get(`/api/scenes/${scenes[0].id}`)).json() as Scene;
  expect(page.url()).toContain(scene.id);
  expect(scene.objects).toMatchObject([{ name: "Opening", material: "birch plywood", size: { width: 2.2, depth: 0.2, height: 2.4 } }]);
  expect(await (await api.get(`/api/scenes/${scene.id}/jobs`)).json()).toBeNull();
  expect(hosted).toEqual([]);
});
