import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { defaultArchSettings } from "../../shared/lens/arch/schema";
import { EXPERIENCE_KEY, experienceOp } from "../../shared/lens/experience/saved";
import { emptyScore, PLAYBACK_SETTINGS_KEY } from "../../shared/playback/score";
import type { Scene, SceneOp } from "../../shared/scene";
import { savedPreset } from "../fixtures/experience/saved-preset";
import { fixtureOwner } from "./fixture-auth";

test.use({ hasTouch: true });

for (const [width, height] of [[1440, 900], [390, 844]] as const) {
  test(`previews and applies the Event starting intent without replacing the scene at ${width} × ${height}`, async ({ page, context }, info) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width, height });
    await fixtureOwner(context, "preset-preview");
    const api = context.request;
    const project = await api.post("/api/projects", { data: { title: "Synthetic gallery", category: "stage-design", chatType: "concept" } });
    expect(project.status()).toBe(201);
    const { id } = await project.json() as { id: string };
    const created = await api.post(`/api/projects/${id}/scenes`, {
      data: { title: "Gallery arrival and return", discipline: "stage", bounds: { width: 20, depth: 12, height: 8 } },
    });
    expect(created.status()).toBe(201);
    const scene = await created.json() as Scene;
    const path = `/api/scenes/${scene.id}`;
    const read = async () => (await (await api.get(path)).json()) as Scene;
    const log = async () => (await (await api.get(`${path}/ops?since=0`)).json()) as { revision: number; ops: SceneOp[] }[];
    const plan = savedPreset(scene);
    const ops: SceneOp[] = [
      { type: "add", object: {
        id: "exhibit-plinth", parentId: null, name: "Arrival plinth", group: "set", role: "Arrival marker", kind: "box", params: {},
        position: { x: -5, y: 0.5, z: -2 }, size: { width: 1.4, depth: 1.2, height: 1 }, rotation: { x: 0, y: 0, z: 0 },
        status: "blockout", asset: null, material: null, notes: null, visible: true, locked: false,
      } },
      { type: "set scene setting", key: "lens-arch", value: { ...defaultArchSettings, units: "imperial" } },
      experienceOp(plan),
      { type: "set scene setting", key: PLAYBACK_SETTINGS_KEY, value: {
        ...emptyScore(), cues: [{ id: "return-reveal", label: "Return reveal", order: 0, stopId: "stop-return", trigger: { type: "manual", at: 0 }, changes: [] }],
      } },
    ];
    expect((await api.post(`${path}/ops`, { data: { baseRevision: scene.revision, ops } })).status()).toBe(200);
    const preTake = await read();
    const take = await api.post(`${path}/takes`, { data: { name: "Before changing the planning preset" } });
    expect(take.status()).toBe(201);
    const { id: takeId } = await take.json() as { id: string };
    const before = await read();
    const past = await log();
    expect(past.length).toBeGreaterThan(0);

    await page.goto(`/studio/${scene.id}`);
    const disclosure = page.locator("summary", { hasText: "Experience / Exhibition planning" });
    await disclosure.press("Enter");
    const group = page.getByRole("group", { name: "Starting intent" });
    const choices = group.getByRole("combobox", { name: "Planning preset" });
    await choices.selectOption("film");
    await expect(group.getByRole("img", { name: "Starting view preview: Plan and Perspective" })).toBeVisible();
    await expect(group.getByText(/Discipline example only/)).toBeVisible();
    await expect(group.getByRole("button", { name: "Apply preset" })).toHaveCount(0);
    await choices.selectOption("event");
    await expect(group.getByRole("img", { name: "Starting view preview: Plan and Journey" })).toBeVisible();
    await expect(group).toContainText("Event opens the shared Exhibition plan");
    expect(await read()).toEqual(before);
    const apply = group.getByRole("button", { name: "Apply preset", exact: true });
    await apply.scrollIntoViewIfNeeded();
    if (width === 390) expect((await apply.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    expect((await new AxeBuilder({ page }).include('div[aria-label="Starting intent"]').analyze()).violations.map(v => v.id)).toEqual([]);
    await page.screenshot({ path: info.outputPath("event-preset-preview.png"), animations: "disabled" });

    if (width === 390) await apply.tap();
    else await apply.press("Enter");
    const changed: typeof plan = { ...plan, profile: "exhibition-event" };
    await expect.poll(read).toEqual({ ...before, revision: before.revision + 1, settings: { ...before.settings, [EXPERIENCE_KEY]: changed } });
    await expect(group).toContainText("Current · Exhibition / Event");
    expect(new URL(page.url()).pathname).toBe(`/studio/${scene.id}`);
    const history = await log();
    expect(history.slice(0, past.length)).toEqual(past);
    expect(history.slice(past.length).map(batch => batch.ops)).toEqual([[experienceOp(changed)]]);
    expect((await (await api.get(`/api/takes/${takeId}`)).json()).snapshot).toEqual(preTake);

    await page.getByRole("button", { name: "Undo planning edit", exact: true }).press("Enter");
    await expect.poll(read).toEqual({ ...before, revision: before.revision + 2 });
  });
}

test("creates a blank scene without asking for a discipline or preset", async ({ page, context }) => {
  await fixtureOwner(context, "preset-preview-blank");
  await page.goto("/projects/new");
  const sheet = page.getByRole("dialog", { name: "New scene" });
  await expect(sheet.getByRole("radio", { name: /^Start blank/ })).toBeChecked();
  await expect(sheet.getByRole("combobox", { name: "Discipline" })).toBeHidden();
  await expect(sheet.getByRole("combobox", { name: "Planning preset" })).toHaveCount(0);
  await sheet.getByRole("button", { name: /^Create project and scene/ }).press("Enter");
  await expect(page).toHaveURL(/\/studio\/[^/]+$/);
  const id = new URL(page.url()).pathname.split("/").at(-1);
  const scene = (await (await context.request.get(`/api/scenes/${id}`)).json()) as Scene;
  expect(scene.discipline).toBe("stage");
  expect(scene.objects).toEqual([]);
  expect(scene.settings[EXPERIENCE_KEY]).toBeUndefined();
});
