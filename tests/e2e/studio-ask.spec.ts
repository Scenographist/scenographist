import AxeBuilder from "@axe-core/playwright";
import { expect, test, type BrowserContext, type Locator, type Page, type Route } from "@playwright/test";
import { fixtureOwner } from "./fixture-auth";
import { objectRow, openObjects, pickObject, sizePanel, toolsButton } from "./simple-studio";
import type { Scene, SceneObjectInput } from "../../shared/scene";
import { exhibitionBounds, exhibitionTitle, seedExhibition } from "../fixtures/experience/second-revision";

/** Ask in the simple Studio. Proposals are recorded, except where a test says that the server reads. Applying, undo and storing are real. */
test.use({ storageState: { cookies: [], origins: [] }, viewport: { width: 1440, height: 900 } });

const bench: SceneObjectInput = {
  id: "bench", name: "Bench", parentId: null, group: "set", role: "", kind: "box", params: {},
  position: { x: 0, y: 0.5, z: 0 }, size: { width: 2, height: 1, depth: 0.5 }, rotation: { x: 0, y: 0, z: 0 },
  status: "blockout", asset: null, material: null, notes: null, visible: true, locked: false,
};

const row = (index: number, tool: string, input: object, op: object, change: object) => ({ kind: "operation", index, call: { tool, input: { id: "bench", ...input } },
  tool, objectId: "bench", objectName: "Bench", op: { type: tool, id: "bench", ...op }, changes: [change], credits: 0, free: true });
const moved = { position: { x: 3, y: 0.5, z: 0 } }, turned = { rotation: { x: 0, y: 90, z: 0 } };
const move = row(0, "move", moved, moved, { field: "x", before: 0, after: 3, unit: "m" });
const turn = row(1, "rotate", turned, turned, { field: "rotation", before: 0, after: 90, unit: "°" });
const blocked = { kind: "blocked", index: 2, call: { tool: "resize", input: { id: "bench" } }, tool: "resize", objectId: "bench", objectName: "Bench", reason: "Bench is locked: resize refused", violation: null };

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
  const plan: { rows: object[] } = { rows: [move] };
  await page.route("**/commands/propose", async (route) => {
    // The rows as they were when it was asked: a test sets the next ones right after.
    const { rows } = plan;
    await route.fulfill({ json: { revision: (await read()).revision, discarded: 0, rows } });
  });
  await page.goto(`/studio/${made.id}`);
  const bar = page.getByRole("region", { name: "Ask for a change" });
  const command = bar.getByRole("combobox", { name: "Command" });
  await expect(command).toBeVisible();
  const ask = async () => {
    await command.fill("move the bench to 3 m");
    await command.press("Enter");
    await expect(bar.getByTestId("ask-status")).toHaveText("Preview. Nothing has changed yet. Bench: x 0.0 m → 3.0 m");
  };
  const undo = page.getByRole("button", { name: "Undo scene edit" });
  return { bar, command, ask, undo, sent, write, plan, said: bar.getByTestId("ask-status"), x: async () => (await read()).objects[0].position.x };
}

test("a preview is drawn, compared with the original and rejected without a change", async ({ page, context }, info) => {
  // Rules read simple changes here, so an unavailable service has to be recorded.
  await page.route("**/api/capabilities", async (route) => {
    const answer = await route.fetch(), body = await answer.json() as { capabilities: { id: string; state: string }[] };
    for (const c of body.capabilities) if (c.id === "analysis.commands") c.state = "unavailable";
    await route.fulfill({ response: answer, json: body });
  });
  const { bar, command, ask, undo, sent, said, x } = await setup(page, context, "reject");
  await expect(page.getByTestId("guided-save-state")).toHaveText(/All changes saved/);
  await page.keyboard.press("c");
  await expect(command).toBeFocused();
  const scene = page.getByTestId("guided-scene"), height = async () => (await scene.boundingBox())!.height;
  const before = await height();
  // What can be read here and the pickers lie over the scene: it keeps its size.
  await expect(page.getByTestId("command-rail-reads")).toBeVisible();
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
  const width = sizePanel(page, "Bench").getByLabel("Width", { exact: true });
  await pickObject(page, "Bench");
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
  await pickObject(page, "Bench");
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

test("after a lost answer the selection stays, and Apply again finds out that it was applied", async ({ page, context }) => {
  const { bar, command, undo, plan, said, x } = await setup(page, context, "lost");
  plan.rows = [move, turn];
  await page.route("**/commands/apply", async (route) => { await route.fetch(); await route.abort(); }, { times: 1 });
  await command.fill("move and turn the bench");
  await command.press("Enter");
  const apply = bar.getByRole("button", { name: /^Apply selected · 2/ });
  await apply.click();
  await expect(said).toContainText("this may already be applied");
  expect(await x()).toBe(3);
  const box = bar.getByRole("checkbox", { name: "rotate Bench" });
  await box.click({ force: true });
  await expect(box).toBeChecked();
  await apply.click();
  await expect(said).toHaveText(/^Applied\./);
  await undo.click();
  await expect.poll(x).toBe(0);
});

for (const [key, name] of [["Shift+G", "Advanced"], ["Shift+B", "Field"]]) test(`an answer to Apply that comes in ${name} ends it there, and Undo reaches it`, async ({ page, context }) => {
  const { bar, ask, undo, said, x } = await setup(page, context, `late-${name}`);
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/commands/apply", async (route) => { const response = await route.fetch(); await held; await route.fulfill({ response }); });
  await ask();
  await bar.getByRole("button", { name: /^Apply/ }).click();
  await expect(said).toHaveText("Applying…");
  await expect.poll(x).toBe(3);
  await page.locator("body").press(key);
  await expect(bar).toHaveCount(0);
  await expect(undo).toBeDisabled();
  release();
  await expect(undo).toBeEnabled();
  await expect(page.getByRole("region", { name: "Proposed operations" })).toHaveCount(0);
  await page.locator("body").press(key);
  await expect(said).toHaveText(/^Applied\./);
  await undo.click();
  await expect.poll(x).toBe(0);
});

test("an Undo says that paid work goes on, and a refused one says why beside an open preview", async ({ page, context }) => {
  const { bar, ask, command, undo, said } = await setup(page, context, "undo-said");
  // The commit is real. Only the price is recorded: no provider runs here.
  const paid = async (route: Route) => { const response = await route.fetch(), body = await response.json(); await route.fulfill({ response, json: { ...body, command: { ...body.command, creditsCharged: 30 } } }); };
  await page.route("**/commands/apply", paid);
  await ask();
  await bar.getByRole("button", { name: /^Apply/ }).click();
  await expect(undo).toHaveAttribute("title", /The paid work it started goes on, and Undo does not give back its 30 credits\.$/);
  await page.route("**/api/commands/*/undo", (route) => route.fulfill({ status: 409, json: { error: "SYNTHETIC-REASON" } }), { times: 1 });
  await command.fill("move the bench to 3 m");
  await command.press("Enter");
  await expect(said).toContainText("Preview.");
  await undo.click();
  await expect(said).toHaveText(/^Undo failed: SYNTHETIC-REASON Preview\. Nothing has changed yet\./);
  await bar.getByRole("button", { name: "Reject" }).click();
  await page.route("**/api/commands/*/undo", paid);
  await undo.click();
  await expect(said).toHaveText("Undone. The paid work it started goes on, and Undo does not give back its 30 credits.");
});

test("a choice keeps the focus in the bar, and why a row is blocked can be read in both themes", async ({ page, context }) => {
  const { bar, command, plan, said } = await setup(page, context, "blocked");
  plan.rows = [{ kind: "choice", phrase: "it", candidates: [{ id: "bench", name: "Bench" }] }];
  await command.fill("resize it");
  await command.press("Enter");
  const choice = bar.getByRole("button", { name: "Bench", exact: true });
  // The first answer is on screen before the next one is set: it is read when the request arrives.
  await expect(choice).toBeVisible();
  plan.rows = [move, turn, blocked];
  await choice.press("Enter");
  await expect(bar.getByText("Bench is locked: resize refused")).toBeVisible();
  await expect(said).toBeFocused();
  for (const dark of [true, false]) {
    await page.evaluate((on) => document.documentElement.classList.toggle("dark", on), dark);
    const axe = await new AxeBuilder({ page }).include('[aria-label="Proposed rows"]').withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
    expect(axe.violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.failureSummary) })), dark ? "dark" : "light").toEqual([]);
  }
});

for (const size of [{ width: 1440, height: 900 }, { width: 1024, height: 768 }, { width: 390, height: 844 }]) test(`the server reads a request with two unclear names at ${size.width} px: questions, answers, preview, Apply and Undo`, async ({ page, context }, info) => {
  const { bar, command, undo, sent, said, write } = await setup(page, context, `real-${size.width}`);
  await page.unroute("**/commands/propose");
  const at = (id: string, name: string, x: number, z: number, width: number) => ({ type: "add", object: { ...bench, id, name, position: { x, y: 1.5, z }, size: { width, height: 3, depth: 0.4 } } });
  await write([at("c1", "Column", -2, 2, 0.4), at("c2", "Column", 2, 2, 0.4), at("w1", "Wall", -3, -2, 3), at("w2", "Wall", 3, -2, 3)]);
  // A phone keeps Ask in a sheet, so the size comes after the wide page of setup.
  await page.setViewportSize(size);
  await page.reload();
  const phone = size.width < 768, asked = "put the column 2 m downstage of the wall";
  const column = async () => (await (await context.request.get(page.url().replace("/studio/", "/api/scenes/"))).json() as Scene).objects.find((o) => o.id === "c2")!.position;
  const picture = async (name: string) => {
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await info.attach(`${name}-${size.width}`, { body: await page.screenshot(), contentType: "image/png" });
  };
  await expect(page.getByTestId("guided-save-state")).toHaveText(/All changes saved/);
  await page.locator("body").press("c");
  await expect(command).toBeFocused();
  await command.fill("make it feel warmer");
  await command.press("Enter");
  await expect(said).toHaveText(/^I can't read that yet\..*Nothing has changed\.$/);
  await expect(command).toHaveValue("make it feel warmer");
  const examples = bar.getByRole("group", { name: "Examples" }).getByRole("button");
  await expect(examples).toHaveCount(3);
  await picture("ask-examples");
  expect((await new AxeBuilder({ page }).include('[data-testid="ask-bar"]').withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze()).violations.map((v) => v.id)).toEqual([]);
  const example = (await examples.first().textContent())!;
  await examples.first().click();
  await expect(command).toHaveValue(example);
  await expect(command).toBeFocused();
  expect(sent).toEqual(["propose"]);

  await command.fill(asked);
  await command.press("Enter");
  await expect(said).toHaveText("Which one? Nothing has changed yet.");
  await expect(bar.getByRole("button", { name: "Column · x -2.0 m" })).toBeVisible();
  await picture("ask-question");
  if (phone) {
    // A question that waits is counted on the button, like a proposal.
    await page.getByRole("button", { name: "Close", exact: true }).first().click();
    await page.getByRole("button", { name: "Ask · 1 waiting" }).click();
  }
  await bar.getByRole("button", { name: "Column · x 2.0 m" }).click();
  await bar.getByRole("button", { name: "Wall · x 3.0 m" }).click();
  // The server asks for other words: they go to the same two objects, which are not asked for again.
  await expect(said).toHaveText(/^Between centres, or the clear space between them\?.*Nothing has changed\.$/);
  await expect(command).toHaveValue(asked);
  const completed = `${asked}, centre to centre`;
  await command.fill(completed);
  await command.press("Enter");
  await expect(said).toHaveText("Preview. Nothing has changed yet. Column: z 2.0 m → 0.0 m");
  await expect(command).toHaveValue(completed);
  await expect(bar).not.toContainText(/credit|token|price/i);
  await picture("ask-real-preview");
  expect((await column()).z).toBe(2);
  await bar.getByRole("button", { name: /^Apply/ }).click();
  await expect(said).toHaveText(/^Applied\./);
  expect(await column()).toEqual({ x: 2, y: 1.5, z: 0 });
  if (phone) await page.getByRole("button", { name: "Close", exact: true }).first().click();
  await undo.click();
  await expect.poll(async () => (await column()).z).toBe(2);
  expect(sent).toEqual(["propose", "propose", "propose", "propose", "propose", "apply", "undo"]);
});

test("\"it\" is what is selected, and the server's question keeps the text", async ({ page, context }) => {
  const { command, said } = await setup(page, context, "real-it");
  await page.unroute("**/commands/propose");
  await pickObject(page, "Bench");
  await command.fill("widen it by 20");
  await command.press("Enter");
  await expect(said).toHaveText("Which unit is the number in? For example 2 m or 200 cm. Nothing has changed.");
  await expect(command).toHaveValue("widen it by 20");
  await command.fill("widen it by 20 cm");
  await command.press("Enter");
  await expect(said).toHaveText("Preview. Nothing has changed yet. Bench: width 2.0 m → 2.2 m");
});

for (const variant of ["bar", "overlay"]) test(`what tells objects with a long name apart can be read on a phone: ${variant}`, async ({ page, context }, info) => {
  const { write } = await setup(page, context, `long-${variant}`), command = page.getByRole("combobox", { name: "Command" });
  await page.unroute("**/commands/propose");
  const name = "Door of reclaimed theatre flats, north gallery entrance, repainted for the second act and hung on the old frame";
  await write([-2, 2].map((x, i) => ({ type: "add", object: { ...bench, id: `d${i}`, name, position: { x, y: 1.5, z: 2 * x }, size: { width: 1, height: 3, depth: 0.4 } } })));
  if (variant === "overlay") await page.locator("body").press("Shift+G");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  if (variant === "bar") {
    await expect(page.getByTestId("guided-save-state")).toHaveText(/All changes saved/);
    await page.locator("body").press("c");
  }
  await command.fill(`widen the ${name} by 20 cm`);
  await command.press("Enter");
  const choices = page.getByRole("button", { name: /^Door of .* · x -?2\.0 m, z -?4\.0 m$/ });
  await expect(choices).toHaveCount(2);
  await info.attach(`ask-long-names-${variant}`, { body: await page.screenshot(), contentType: "image/png" });
  for (const choice of await choices.all()) expect(await choice.evaluate((el) => {
    const words = document.createRange(), box = el.getBoundingClientRect();
    words.selectNodeContents(el);
    return [...words.getClientRects()].every((r) => r.left >= box.left && r.right <= box.right && r.top >= box.top && r.bottom <= box.bottom) && box.right <= innerWidth;
  })).toBe(true);
});

/** Every point of it that a pointer could press is its own. */
const reachable = (target: Locator) => target.evaluate((el) => { const r = el.getBoundingClientRect(); return [0.05, 0.5, 0.95].every((x) => el.contains(document.elementFromPoint(r.x + r.width * x, r.y + r.height / 2))); });

for (const size of [{ width: 768, height: 1024 }, { width: 1024, height: 768 }, { width: 1180, height: 820 }]) test(`text at 200% at ${size.width} px: the bar, the scene's controls and the object list are all in reach of a pointer`, async ({ page, context }, info) => {
  await page.setViewportSize(size);
  const { bar, command, plan, said } = await setup(page, context, `large-${size.width}`);
  await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
  await expect(page.locator("html")).toHaveAttribute("data-large-text");
  const clear = async (state: string) => {
    await info.attach(`ask-large-${state}-${size.width}`, { body: await page.screenshot(), contentType: "image/png" });
    for (const button of await bar.getByRole("button").all()) expect(await reachable(button), `${state}: ${await button.textContent()}`).toBe(true);
    expect(await reachable(toolsButton(page)), `${state}: tools`).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  };
  // Typed first: a disabled Ask takes no pointer.
  await command.fill("move and turn the bench");
  await clear("idle");
  plan.rows = [move, turn, blocked, { ...turn, index: 3 }];
  await bar.getByRole("button", { name: "Ask", exact: true }).click();
  await expect(said).toHaveText("Preview. Nothing has changed yet.");
  await clear("rows");
  await openObjects(page);
  const bench = objectRow(page, "Bench");
  // Under the bar, the scene keeps enough height for the list: it scrolls into view.
  await bench.evaluate((el) => el.scrollIntoView({ block: "nearest" }));
  expect(await reachable(bench)).toBe(true);
  await bench.click();
  await expect(page.getByTestId("guided-selection-bar")).toContainText("Selected Bench");
  // What the keyboard reaches is not left under the bar.
  const next = page.getByRole("button", { name: "Walk the stage" });
  await next.focus();
  expect(await reachable(next)).toBe(true);
});

test("Show original is in reach while a step of the guided path is open", async ({ page, context }) => {
  await fixtureOwner(context, "studio-ask-path");
  const api = context.request;
  const project = await (await api.post("/api/projects", { data: { title: exhibitionTitle, category: "stage-design", chatType: "concept" } })).json() as { id: string };
  const made = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: exhibitionTitle, bounds: exhibitionBounds } })).json() as Scene;
  const path = `/api/scenes/${made.id}`, read = async () => await (await api.get(path)).json() as Scene;
  const write = async (ops: unknown[]) => expect((await api.post(`${path}/ops`, { data: { baseRevision: (await read()).revision, ops } })).status()).toBe(200);
  await write(seedExhibition());
  expect((await api.post(`${path}/takes`, { data: { name: "A" } })).status()).toBe(201);
  const opening = (await read()).objects.find((o) => o.id === "opening")!, position = { ...opening.position, y: opening.position.y + 0.2 };
  await write([{ type: "resize", id: "opening", size: { ...opening.size, width: 2.2 } }]);
  await page.route("**/commands/propose", async (route) => route.fulfill({ json: { revision: (await read()).revision, discarded: 0, rows: [{ ...move, objectId: "opening", objectName: opening.name,
    call: { tool: "move", input: { id: "opening", position } }, op: { type: "move", id: "opening", position } }] } }));
  await page.goto(`/studio/${made.id}`);
  await page.getByRole("navigation", { name: "Guided path" }).getByRole("button", { name: /Compare/ }).click();
  await expect(page.getByTestId("guided-path")).toBeVisible();
  await page.getByRole("combobox", { name: "Command" }).fill("raise the opening");
  await page.getByRole("combobox", { name: "Command" }).press("Enter");
  await page.getByRole("button", { name: "Show original" }).click();
  await expect(page.getByRole("button", { name: "Show the change" })).toBeVisible();
  await expect(page.getByTestId("guided-path")).toBeVisible();
});
