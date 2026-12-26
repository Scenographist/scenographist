import AxeBuilder from "@axe-core/playwright";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { fixtureOwner } from "./fixture-auth";
import type { Scene, SceneObjectInput } from "../../shared/scene";

/** Ask in the simple Studio. Proposals are recorded, so no model runs. Applying, undo and storing are real. */
test.use({ storageState: { cookies: [], origins: [] }, viewport: { width: 1440, height: 900 } });

const bench: SceneObjectInput = {
  id: "bench", name: "Bench", parentId: null, group: "set", role: "", kind: "box", params: {},
  position: { x: 0, y: 0.5, z: 0 }, size: { width: 2, height: 1, depth: 0.5 }, rotation: { x: 0, y: 0, z: 0 },
  status: "blockout", asset: null, material: null, notes: null, visible: true, locked: false,
};

async function setup(page: Page, context: BrowserContext, name: string) {
  await fixtureOwner(context, `studio-ask-${name}`);
  const api = context.request;
  const project = await (await api.post("/api/projects", { data: { title: "Synthetic set", category: "stage-design", chatType: "concept" } })).json() as { id: string };
  const made = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: "Lobby" } })).json() as Scene;
  const path = `/api/scenes/${made.id}`;
  const read = async () => await (await api.get(path)).json() as Scene;
  const write = async (ops: unknown[]) => expect((await api.post(`${path}/ops`, { data: { baseRevision: (await read()).revision, ops } })).status()).toBe(200);
  await write([{ type: "add", object: bench }]);
  const sent: string[] = [];
  page.on("request", (request) => { if (request.method() === "POST" && /\/commands\/|\/ops$/.test(request.url())) sent.push(request.url().split("/").pop()!); });
  await page.route("**/commands/propose", async (route) => {
    const { revision } = await read();
    const position = { x: 3, y: 0.5, z: 0 };
    await route.fulfill({ json: { revision, discarded: 0, rows: [{ kind: "operation", index: 0, call: { tool: "move", input: { id: "bench", position } },
      tool: "move", objectId: "bench", objectName: "Bench", op: { type: "move", id: "bench", position },
      changes: [{ field: "x", before: 0, after: 3, unit: "m" }], credits: 0, free: true }] } });
  });
  await page.goto(`/studio/${made.id}`);
  const bar = page.getByRole("region", { name: "Your AI scenographer" });
  const command = bar.getByRole("combobox", { name: "Command" });
  await expect(command).toBeVisible();
  const ask = async () => {
    await command.fill("move the bench to 3 m");
    await command.press("Enter");
    await expect(bar.getByTestId("ask-status")).toHaveText("Preview. Nothing has changed yet. Bench: x 0.0 m → 3.0 m");
  };
  const undo = page.getByRole("button", { name: "Undo scene edit" });
  return { bar, command, ask, undo, sent, write, said: bar.getByTestId("ask-status"), x: async () => (await read()).objects[0].position.x };
}

test("a preview is drawn, compared with the original and rejected without a change", async ({ page, context }, info) => {
  const { bar, command, ask, undo, sent, said, x } = await setup(page, context, "reject");
  await expect(page.getByTestId("guided-save-state")).toHaveText(/All changes saved/);
  await page.keyboard.press("c");
  await expect(command).toBeFocused();
  const scene = page.getByTestId("guided-scene"), height = async () => (await scene.boundingBox())!.height;
  const before = await height();
  // The reason for an unavailable service and the pickers lie over the scene: it keeps its size.
  await expect(page.getByTestId("command-rail-unavailable")).toBeVisible();
  await command.fill("@be");
  await expect(bar.getByRole("listbox", { name: "Objects to mention" })).toBeVisible();
  expect(await height()).toBe(before);
  await ask();
  await info.attach("ask-preview-1440", { body: await page.screenshot(), contentType: "image/png" });
  await page.getByRole("button", { name: "Show original" }).click();
  await page.getByRole("button", { name: "Show the change" }).click();
  const axe = await new AxeBuilder({ page }).include('[data-testid="ask-bar"]').withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
  expect(axe.violations.map((v) => v.id)).toEqual([]);
  await bar.getByRole("button", { name: "Reject" }).press("Enter");
  await expect(said).toHaveText("Rejected. Nothing changed.");
  await expect(said).toBeFocused();
  await expect(page.getByRole("button", { name: "Show original" })).toHaveCount(0);
  await expect(undo).toBeDisabled();
  expect(sent).toEqual(["propose"]);
  expect(await x()).toBe(0);
});

test("Apply saves a take, and the header's Undo puts the bench back", async ({ page, context }, info) => {
  const { bar, ask, undo, sent, said, x } = await setup(page, context, "apply");
  await ask();
  await bar.getByRole("button", { name: /^Apply/ }).click();
  await expect(said).toHaveText("Applied. Saved as a take: “move the bench to 3 m”.");
  await expect(said).toBeFocused();
  await info.attach("ask-applied-1440", { body: await page.screenshot(), contentType: "image/png" });
  expect(await x()).toBe(3);
  // A hand edit after it is undone first, then the request.
  const width = page.getByRole("complementary", { name: "Bench size and position" }).getByLabel("Length", { exact: true });
  await page.getByRole("option", { name: "Bench", exact: true }).click();
  await width.fill("2.5");
  await width.press("Enter");
  await expect(undo).toHaveAttribute("title", "Undo your last hand edit");
  await undo.click();
  await expect(width).toHaveValue("2");
  await expect(undo).toHaveAttribute("title", /^Undo the applied request/);
  await undo.click();
  await expect(said).toHaveText("Undone. Only that request was reversed.");
  await expect.poll(x).toBe(0);
  await expect(undo).toBeDisabled();
  await expect(page.getByRole("button", { name: "Redo scene edit" })).toHaveAttribute("title", /cannot be redone/);
  expect(sent).toEqual(["propose", "apply", "ops", "ops", "undo"]);
});

test("somebody else's later edit keeps Undo away from the request", async ({ page, context }) => {
  const { bar, ask, undo, write, x } = await setup(page, context, "theirs");
  await ask();
  await bar.getByRole("button", { name: /^Apply/ }).click();
  await expect(undo).toBeEnabled();
  await write([{ type: "resize", id: "bench", size: { width: 4, height: 1, depth: 0.5 } }]);
  await expect(undo).toBeDisabled();
  await page.locator("body").press("Control+z");
  expect(await x()).toBe(3);
});

test("the proposal and the typed text are kept through Advanced and Field, and a walk hides the bar", async ({ page, context }) => {
  const { bar, command, ask, sent } = await setup(page, context, "layouts");
  await ask();
  await command.fill("then turn it");
  await command.blur();
  await page.keyboard.press("Shift+G");
  const card = page.getByRole("region", { name: "Proposed operations" });
  await expect(card).toContainText("x 0.0 m → 3.0 m");
  await expect(page.getByRole("combobox", { name: "Command" })).toHaveValue("then turn it");
  await page.locator("body").press("Shift+G");
  await expect(bar.getByRole("button", { name: "Reject" })).toBeVisible();
  await page.locator("body").press("Shift+B");
  await expect(page.getByRole("button", { name: "Back to Studio" })).toBeVisible();
  await expect(bar).toHaveCount(0);
  await page.locator("body").press("Shift+B");
  await expect(command).toHaveValue("then turn it");
  await expect(bar.getByRole("button", { name: "Reject" })).toBeVisible();
  await page.getByRole("button", { name: "Walk the stage" }).click();
  await expect(bar).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Show original" })).toHaveCount(0);
  await page.getByRole("button", { name: "Stop walking" }).click();
  await expect(command).toHaveValue("then turn it");
  expect(sent).toEqual(["propose"]);
});

test("a hand edit makes the preview stale, and only Ask again asks again", async ({ page, context }) => {
  const { bar, ask, sent, said, x } = await setup(page, context, "stale");
  await ask();
  await page.getByRole("option", { name: "Bench", exact: true }).click();
  await page.getByRole("button", { name: "Move right 0.1 m" }).click();
  await expect(said).toHaveText("The scene changed since this preview. Nothing was applied.");
  await expect(bar.getByRole("button", { name: /^Apply/ })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Show original" })).toHaveCount(0);
  await expect.poll(x).toBe(0.1);
  expect(sent).toEqual(["propose", "ops"]);
  await bar.getByRole("button", { name: "Ask again" }).click();
  await expect(said).toContainText("Preview. Nothing has changed yet.");
  await bar.getByRole("button", { name: /^Apply/ }).click();
  await expect.poll(x).toBe(3);
});

test("at 1024 px the bar is one row beside a usable scene, with no sideways scroll", async ({ page, context }, info) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  const { bar, ask } = await setup(page, context, "1024");
  expect((await bar.boundingBox())!.height).toBeLessThanOrEqual(48);
  await ask();
  expect((await page.getByTestId("guided-scene").boundingBox())!.height).toBeGreaterThanOrEqual(280);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await info.attach("ask-1024", { body: await page.screenshot(), contentType: "image/png" });
});
