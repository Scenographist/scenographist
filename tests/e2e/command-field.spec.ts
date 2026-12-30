import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { fixtureOwner } from "./fixture-auth";
import type { Scene, SceneObjectInput } from "../../shared/scene";

/** Proposals are recorded unless a test says otherwise. Applying and storing are real. */
const bench: SceneObjectInput = {
  id: "bench", name: "Bench", parentId: null, group: "set", role: "", kind: "box", params: {},
  position: { x: 0, y: 0.5, z: 0 }, size: { width: 2, height: 1, depth: 0.5 }, rotation: { x: 0, y: 0, z: 0 },
  status: "blockout", asset: null, material: null, notes: null, visible: true, locked: false,
};

async function newScene(context: BrowserContext, projectId: string, title: string): Promise<Scene> {
  const made = await (await context.request.post(`/api/projects/${projectId}/scenes`, { data: { title } })).json() as Scene;
  const added = await context.request.post(`/api/scenes/${made.id}/ops`, { data: { baseRevision: made.revision, ops: [{ type: "add", object: bench }] } });
  expect(added.status()).toBe(200);
  return await (await context.request.get(`/api/scenes/${made.id}`)).json() as Scene;
}

async function setup(page: Page, context: BrowserContext, name: string) {
  await fixtureOwner(context, name);
  const project = await (await context.request.post("/api/projects", { data: { title: "Synthetic set", category: "stage-design", chatType: "concept" } })).json() as { id: string };
  const asked: string[] = [];
  await page.route("**/commands/propose", async (route) => {
    const id = route.request().url().split("/").at(-3)!;
    asked.push(id);
    const { revision } = await (await context.request.get(`/api/scenes/${id}`)).json() as Scene;
    const position = { x: 3, y: 0.5, z: 0 };
    await route.fulfill({ json: { revision, discarded: 0, rows: [{ kind: "operation", index: 0, call: { tool: "move", input: { id: "bench", position } },
      tool: "move", objectId: "bench", objectName: "Bench", op: { type: "move", id: "bench", position },
      changes: [{ field: "x", before: 0, after: 3, unit: "m" }], credits: 0, free: true }] } });
  });
  const x = async (id: string) => (await (await context.request.get(`/api/scenes/${id}`)).json() as Scene).objects[0].position.x;
  return { project, asked, x };
}

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`a command typed while the last one saves is kept at ${viewport.width}px`, async ({ page, context }) => {
    await page.setViewportSize(viewport);
    const { project, asked, x } = await setup(page, context, `command-field-${viewport.width}`);
    const scene = await newScene(context, project.id, "Lobby");
    let release = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    await page.route("**/commands/apply", async (route) => { await gate; await route.continue(); });
    await page.goto(`/studio/${scene.id}?workspace=advanced`);
    const command = page.getByRole("combobox", { name: "Command" });
    // Rules read simple changes in the local Worker too, so nothing says commands are unavailable.
    await expect(command).toHaveAttribute("placeholder", /@ object/);
    await expect(page.getByTestId("command-rail-unavailable")).toHaveCount(0);
    await command.fill("move the bench to 3 m");
    await command.press("Enter");
    const card = page.getByRole("region", { name: "Proposed operations" });
    await card.getByRole("button", { name: /Apply selected/ }).click();
    await command.fill("now turn it");
    await command.press("Enter");
    release();
    await expect(card).toHaveCount(0);
    await expect(command).toHaveValue("now turn it");
    expect(asked).toHaveLength(1);
    expect(await x(scene.id)).toBe(3);
  });
}

test("a written change is read by rules, applied and undone, and an unread one keeps its text", async ({ page, context }) => {
  await fixtureOwner(context, "command-field-rules");
  const project = await (await context.request.post("/api/projects", { data: { title: "Synthetic set", category: "stage-design", chatType: "concept" } })).json() as { id: string };
  const scene = await newScene(context, project.id, "Lobby");
  const width = async () => (await (await context.request.get(`/api/scenes/${scene.id}`)).json() as Scene).objects[0].size.width;
  await page.goto(`/studio/${scene.id}?workspace=advanced`);
  const command = page.getByRole("combobox", { name: "Command" });
  const card = page.getByRole("region", { name: "Proposed operations" });
  await command.fill("make it feel warmer");
  await command.press("Enter");
  const answer = page.getByRole("region", { name: "Answer" });
  await expect(answer).toContainText("I can't read that yet.");
  await expect(card).toHaveCount(0);
  await expect(command).toHaveValue("make it feel warmer");
  // An example only fills the field.
  await answer.getByRole("button", { name: "make Bench 20 cm wider" }).click();
  await expect(command).toHaveValue("make Bench 20 cm wider");
  await expect(command).toBeFocused();
  await expect(card).toHaveCount(0);
  // "It" is what is selected in this workspace too.
  await page.getByRole("treeitem").getByRole("button", { name: /^Bench/ }).click();
  await command.fill("make it 30 cm wider");
  await command.press("Enter");
  await expect(card).toContainText("width 2.0 m → 2.3 m");
  await command.fill("widen the bench by 20 cm");
  await command.press("Enter");
  await expect(card).toContainText("resize Bench");
  expect(await width()).toBe(2);
  const applied = page.waitForResponse((r) => r.url().endsWith("/commands/apply"));
  await card.getByRole("button", { name: /Apply selected/ }).click();
  const { command: { id } } = await (await applied).json() as { command: { id: string } };
  await expect(card).toHaveCount(0);
  expect(await width()).toBe(2.2);
  expect((await context.request.post(`/api/commands/${id}/undo`, { data: {} })).status()).toBe(200);
  expect(await width()).toBe(2);
});

test("a proposal stays with its scene", async ({ page, context }) => {
  const { project, x } = await setup(page, context, "command-field-scenes");
  const lobby = await newScene(context, project.id, "Lobby"), stage = await newScene(context, project.id, "Main stage");
  await page.goto(`/studio/${lobby.id}?workspace=advanced`);
  const command = page.getByRole("combobox", { name: "Command" });
  await expect(command).toBeVisible();
  // Inside the app, as New scene does: the page is not loaded again.
  await page.evaluate((to) => window.history.pushState(null, "", to), `/studio/${stage.id}?workspace=advanced`);
  await expect(page.getByText("Main stage").first()).toBeVisible();
  await command.fill("move the bench to 3 m");
  await command.press("Enter");
  const card = page.getByRole("region", { name: "Proposed operations" });
  await expect(card).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(lobby.id));
  await expect(card).toHaveCount(0);
  await expect(command).toHaveValue("");
  expect([await x(lobby.id), await x(stage.id)]).toEqual([0, 0]);
});

test("a restore waiting for an answer stays with its scene", async ({ page, context }) => {
  const { project } = await setup(page, context, "command-field-scenes");
  const lobby = await newScene(context, project.id, "Lobby"), stage = await newScene(context, project.id, "Main stage");
  const path = `/api/scenes/${stage.id}`;
  // The last edit is in no take, so restoring the current one asks first.
  expect((await context.request.post(`${path}/takes`, { data: {} })).ok()).toBe(true);
  const { revision } = await (await context.request.get(path)).json() as Scene;
  expect((await context.request.post(`${path}/ops`, { data: { baseRevision: revision, ops: [{ type: "move", id: "bench", position: { x: 1, y: 0.5, z: 0 } }] } })).status()).toBe(200);
  await page.goto(`/studio/${lobby.id}?workspace=advanced`);
  await expect(page.getByRole("combobox", { name: "Command" })).toBeVisible();
  await page.evaluate((to) => window.history.pushState(null, "", to), `/studio/${stage.id}?workspace=advanced`);
  await expect(page.getByText("Main stage").first()).toBeVisible();
  await page.getByRole("button", { name: /^Takes/ }).first().click();
  await page.getByRole("listitem").filter({ hasText: "Working scene changed" }).getByRole("button", { name: "Restore", exact: true }).click();
  const ask = page.getByRole("alertdialog", { name: /Restore Take \d+ over the working scene/ });
  await expect(ask).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(lobby.id));
  await expect(ask).toHaveCount(0);
});
