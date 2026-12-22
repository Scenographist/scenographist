import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { fixtureOwner } from "./fixture-auth";
import { creativeBeats } from "../fixtures/experience/creative-beats";
import { experienceOf, experienceOp } from "../../shared/lens/experience/saved";
import { PLAYBACK_SETTINGS_KEY } from "../../shared/playback/score";
import type { Scene } from "../../shared/scene";

for (const width of [1440, 390]) {
  test(`the same visit survives interpretation, save and reopen at ${width}px`, async ({ context, page }, info) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await fixtureOwner(context, "creative-beats");
    const api = context.request;
    const project = await api.post("/api/projects", { data: { title: "Synthetic creative beats", category: "stage-design", chatType: "concept" } });
    expect(project.ok()).toBe(true);
    const created = await api.post(`/api/projects/${(await project.json()).id}/scenes`, { data: { title: "Repeated gallery", bounds: { width: 20, depth: 20, height: 8 } } });
    expect(created.ok()).toBe(true);
    const initial = await created.json() as Scene;
    const { plan, score } = creativeBeats(initial);
    const endpoint = `/api/scenes/${initial.id}`;
    const seed = await api.post(`${endpoint}/ops`, { data: {
      baseRevision: initial.revision, ops: [experienceOp(plan), { type: "set scene setting", key: PLAYBACK_SETTINGS_KEY, value: score }],
    } });
    expect(seed.ok(), await seed.text()).toBe(true);
    const saved = await seed.json() as Scene;
    await page.goto(`/studio/${initial.id}`);
    const rail = page.getByTestId("journey-rail");
    const choose = async (stopId: string) => {
      await rail.locator(`[data-journey-stop="${stopId}"]`).press("Enter");
      const disclosure = rail.getByText("Creative beat", { exact: true });
      if (!await disclosure.evaluate(summary => (summary.parentElement as HTMLDetailsElement).open)) await disclosure.press("Enter");
    };
    await choose("stop-a");
    const view = rail.getByTestId("journey-view");
    const interpretation = rail.getByLabel("Journey interpretation");
    await expect(view).toContainText("Optional player branch to stop-exit");
    await expect(view).toContainText("conceal");
    await choose("stop-b");
    await interpretation.selectOption("stage");
    await expect(view).toContainText("Stand by for manual Go · stage-return");
    await choose("stop-a2");
    await interpretation.selectOption("film");
    await expect(view).toContainText("Cut at frame 50");
    const download = page.waitForEvent("download");
    await rail.getByRole("button", { name: "Download view JSON" }).press("Enter");
    expect((await download).suggestedFilename()).toBe(`journey-film-r${saved.revision}.json`);
    const unchanged = await (await api.get(endpoint)).json() as Scene;
    expect(unchanged.revision).toBe(saved.revision);
    const frozen = await api.post(`${endpoint}/takes`, { data: { name: "Before creative edit" } });
    expect(frozen.ok()).toBe(true);
    const takeId = (await frozen.json()).id;
    await interpretation.selectOption("architecture");
    await expect(view).toContainText("West level entrance");
    await rail.getByText("Edit selected beat", { exact: true }).press("Enter");
    const axe = await new AxeBuilder({ page }).include('[data-testid="journey-rail"]')
      .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
    expect(axe.violations.map(issue => ({ id: issue.id, targets: issue.nodes.map(node => node.target) }))).toEqual([]);
    await info.attach(`creative-beat-${width}`, { body: await rail.screenshot(), contentType: "image/png" });
    await rail.getByLabel("Audience action").fill("Recognize the lit display");
    await rail.getByRole("button", { name: "Save beat" }).press("Enter");
    await expect(rail.getByTestId("journey-save-status")).toHaveText("Planning edit saved");
    await expect(rail.getByText("Edit selected beat", { exact: true })).toBeFocused();
    await page.reload();
    await choose("stop-a2");
    await expect(view).toContainText("Recognize the lit display");
    const read = await (await api.get(endpoint)).json() as Scene;
    expect(read.objects).toEqual(saved.objects);
    const archived = await api.get(`/api/takes/${takeId}`);
    expect(archived.ok()).toBe(true);
    const archivedScene = (await archived.json()).snapshot as Scene;
    expect(experienceOf(archivedScene)?.routes[0].beats?.find(beat => beat.stopId === "stop-a2")?.intent).toBe("Recognize the display");
    expect(experienceOf(read)?.routes[0].beats?.find(beat => beat.stopId === "stop-a")?.reveal).toBe("conceal");
  });
}
