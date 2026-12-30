import { describe, expect, it } from "vitest";
import { env } from "cloudflare:test";
import "../../shared/registrations";
import { moveToTake, untieFromTake } from "../../shared/estimate-components";
import { approvalProblem, type EstimateDecision } from "../../shared/estimate-decisions";
import { clientEstimate, clientEstimateCsv, estimateSchema, estimateSummary, type EstimateVersion, type ProjectEstimate } from "../../shared/project-estimates";
import { revisionDelta, type ComponentCategory } from "../../shared/revision-components";
import { applyOps, PARTS_MATERIALS_KEY, type Scene, type SceneObject, type SceneOp } from "../../shared/scene";
import { json, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";
import { obj } from "./lens-helpers";

const ALL: ComponentCategory[] = ["furniture", "structure", "equipment"];
const palette = { locked: false, materials: [
  { id: "oak", name: "Oak", color: "#aa3300", roughness: 0.6, metalness: 0 }, { id: "ash", name: "Ash", color: "#ddccaa", roughness: 0.5, metalness: 0 },
] };
const chairs = [0, 1, 2, 3, 4].map((n) => obj(`chair-${n}`, { name: `Chair ${n}`, group: "props", material: "oak", position: { x: n * 2 - 4, y: 0.5, z: 0 } }));
const bare = ({ provenance: _provenance, ...object }: SceneObject) => object;
const sceneA = (): Scene => ({
  id: "s", projectId: "p", title: "Foyer", discipline: "interior", revision: 3, bounds: { width: 24, depth: 18, height: 12 },
  settings: { [PARTS_MATERIALS_KEY]: palette }, objects: structuredClone(chairs),
});
const change = (scene: Scene, ops: SceneOp[]): Scene => ({ ...applyOps(scene, ops), revision: scene.revision + 1 });
const delta = (a: [string, Scene], b: [string, Scene]) => revisionDelta({ takeId: a[0], scene: a[1] }, { takeId: b[0], scene: b[1] });
let n = 0;
const newId = () => `line-${n++}`;
const blank = (): ProjectEstimate => ({
  version: 1, label: "Foyer", asOf: "2026-01-01", currency: "CAD", previousId: null, exchangeRates: [],
  lines: [{ id: "first", label: "", clientLabel: null, quantity: "1", unit: "each", quote: null, leadDays: null, internalNote: "" }],
});
const priced = (estimate: ProjectEstimate, until = "2099-01-01"): ProjectEstimate => ({ ...estimate, lines: estimate.lines.map((line) => (line.quote ? line : {
  ...line, clientLabel: line.label, quote: { unitCost: "100", currency: "CAD", basis: "supplier-quote" as const, source: "Secret supplier", validUntil: until },
  leadDays: { minimum: 5, maximum: 10, basis: "supplier" as const },
})) });

describe("estimate lines from the components of a take (#572)", () => {
  it("keeps four of five matching finishes with their terms and asks again for the changed one", () => {
    const a = sceneA(), b = change(a, [{ type: "set material", id: "chair-2", material: "ash" }]);
    const start = moveToTake(blank(), delta(["A", a], ["A", a]), ALL, newId);
    expect(start).toMatchObject({ added: 5, kept: 0, reprice: [], removed: [] });
    // The empty line of a new estimate is not kept beside them.
    expect(start.estimate.lines.map((line) => line.componentId)).toEqual(chairs.map((c) => c.id));
    const first = estimateSchema.parse(priced(start.estimate));
    expect(estimateSummary(first).total).toBe("500.00");

    const moved = moveToTake({ ...first, lines: [...first.lines, { ...blank().lines[0], id: "van", label: "Van", quote: { ...first.lines[0].quote!, unitCost: "40" } }] }, delta(["A", a], ["B", b]), ALL, newId);
    expect(moved).toMatchObject({ kept: 4, reprice: ["Chair 2"], added: 0, removed: [] });
    expect(moved.estimate.take).toEqual({ sceneId: "s", takeId: "B" });
    const at = (i: number) => moved.estimate.lines[i];
    for (const i of [0, 1, 3, 4]) expect(at(i)).toEqual(first.lines[i]);
    expect(at(2)).toEqual({ ...first.lines[2], quote: null, leadDays: null });
    expect(at(5).label).toBe("Van");
    const next = structuredClone(moved.estimate);
    next.lines[2].quote = { ...first.lines[2].quote!, unitCost: "130" };
    const summary = estimateSummary(estimateSchema.parse(next), { ...first, lines: [...first.lines, at(5)] });
    expect(summary).toMatchObject({ total: "570.00", delta: "30.00" });
    expect(summary.changes.filter((line) => line.change === "changed").map((line) => line.id)).toEqual([first.lines[2].id]);
  });

  it("does not reprice a moved or renamed piece, adds new ones and leaves out what the owner left out", () => {
    const a = sceneA(), start = moveToTake(blank(), delta(["A", a], ["A", a]), ALL, newId).estimate;
    const base = { ...priced(start), lines: priced(start).lines.filter((line) => line.componentId !== "chair-4").map((line) => (line.componentId === "chair-1" ? { ...line, label: "My name" } : line)) };
    const b = change(a, [
      { type: "move", id: "chair-0", position: { x: -6, y: 0.5, z: 2 } }, { type: "rename", id: "chair-0", name: "Armchair" }, { type: "rename", id: "chair-1", name: "Stool" },
      { type: "remove", id: "chair-3" }, { type: "add", object: { ...bare(chairs[0]), id: "table", name: "Table", position: { x: 6, y: 0.5, z: 4 } } },
    ]);
    const moved = moveToTake(base, delta(["A", a], ["B", b]), ALL, newId);
    expect(moved).toMatchObject({ kept: 3, reprice: [], added: 1, removed: ["Chair 3"] });
    // A name the owner typed is theirs. One taken from the piece follows it.
    expect(moved.estimate.lines.map((line) => [line.label, line.quote !== null])).toEqual([["Armchair", true], ["My name", true], ["Chair 2", true], ["Table", false]]);
    expect(moveToTake(base, delta(["A", a], ["B", b]), [], newId).added).toBe(0);
    expect(() => moveToTake(moved.estimate, delta(["A", a], ["B", b]), ALL, newId)).toThrow("does not start at the take");
    const loose = untieFromTake(moved.estimate);
    expect(loose.take).toBeUndefined();
    expect(estimateSchema.parse(loose).lines.every((line) => line.componentId === undefined)).toBe(true);
  });

  it("asks for a new price when a cable gets longer, and not when it only moves", () => {
    const box = (id: string, x: number) => obj(id, { name: id, kind: "distribution", params: { version: 1, type: "power", outlets: 6 }, position: { x, y: 0.5, z: 0 } });
    const cable = obj("feed", { name: "Feed", kind: "cable", params: { version: 1, type: "power", fromId: "near", toId: "far", level: 0.5, bend: false, allowance: 1 } });
    const a: Scene = { ...sceneA(), objects: [box("near", 0), box("far", 10), cable] };
    const start = priced(moveToTake(blank(), delta(["A", a], ["A", a]), ALL, newId).estimate);
    const move = (edit: (objects: Scene["objects"]) => void) => { const b = structuredClone(a); edit(b.objects); return moveToTake(start, delta(["A", a], ["B", b]), ALL, newId); };
    expect(move((o) => { o[1].position.x = 35; })).toMatchObject({ kept: 2, reprice: ["Feed"] });
    expect(move((o) => { o[2].params = { ...o[2].params, allowance: 20 }; })).toMatchObject({ kept: 2, reprice: ["Feed"] });
    expect(move((o) => { o[1].position.x = 13; o[2].visible = false; }).reprice).toEqual(["Feed"]);
    // Both ends 4 m along, and a cable that is only hidden: the same length of the same cable.
    expect(move((o) => { o[0].position.x = 4; o[1].position.x = 14; })).toMatchObject({ kept: 3, reprice: [] });
    expect(move((o) => { o[2].visible = false; })).toMatchObject({ kept: 3, reprice: [] });
    // An end that is gone leaves nothing to measure, so the old length does not stand.
    expect(move((o) => { o.splice(1, 1); })).toMatchObject({ kept: 1, reprice: ["Feed"], removed: ["far"] });
  });

  it("refuses more lines than an estimate holds, and an empty choice, and changes nothing", () => {
    const big: Scene = { ...sceneA(), objects: Array.from({ length: 101 }, (_, i) => ({ ...chairs[0], id: `c${i}` })) };
    const before = blank();
    expect(() => moveToTake(before, delta(["A", big], ["A", big]), ALL, newId)).toThrow("That makes 101 lines. An estimate holds 100.");
    expect(() => moveToTake(before, delta(["A", sceneA()], ["A", sceneA()]), ["equipment"], newId)).toThrow("no piece of that kind");
    expect(before).toEqual(blank());
  });

  it("needs a price on the day of the decision", () => {
    const start = moveToTake(blank(), delta(["A", sceneA()], ["A", sceneA()]), ALL, newId).estimate;
    expect(approvalProblem(start, "2026-01-01")).toBe("5 lines have no current price: Chair 0 (unquoted), Chair 1 (unquoted), Chair 2 (unquoted) and 2 more.");
    const quoted = priced(start, "2026-02-01");
    expect(approvalProblem(quoted, "2026-02-01")).toBeNull();
    expect(approvalProblem(quoted, "2026-02-02")).toContain("(quote expired)");
  });
});

describe("saving tied estimates and deciding on them (#572)", () => {
  async function setup() {
    await resetDatabase();
    const owner = await registerUser("cost-owner@example.test"), other = await registerUser("cost-other@example.test");
    const make = async (user: TestUser) => {
      const project = ((await (await requestAs(user, "/api/projects", json("POST", { title: "Foyer", category: "stage-design", chatType: "concept" }))).json()) as { id: string }).id;
      const scene = (await (await requestAs(user, `/api/projects/${project}/scenes`, json("POST", { title: "Foyer", bounds: { width: 24, depth: 18, height: 12 } }))).json()) as Scene;
      const res = await requestAs(user, `/api/scenes/${scene.id}/ops`, json("POST", { baseRevision: scene.revision, ops: [
        { type: "set scene setting", key: PARTS_MATERIALS_KEY, value: palette }, ...chairs.map((c) => ({ type: "add", object: bare(c) }))] }));
      expect(res.status, await res.clone().text()).toBe(200);
      const take = (await (await requestAs(user, `/api/scenes/${scene.id}/takes`, json("POST", { name: "A" }))).json()) as { id: string };
      return { project, scene: scene.id, take: take.id, endpoint: `/api/projects/${project}/estimates` };
    };
    return { owner, other, make };
  }
  const tied = (at: { scene: string; take: string }): ProjectEstimate => priced({ ...blank(), take: { sceneId: at.scene, takeId: at.take },
    lines: chairs.map((c, i) => ({ ...blank().lines[0], id: `l${i}`, label: c.name, componentId: c.id })) });

  it("accepts only real pieces of a take in the same project and account", async () => {
    const { owner, other, make } = await setup();
    const mine = await make(owner), second = await make(owner), theirs = await make(other);
    const save = (value: unknown) => requestAs(owner, mine.endpoint, json("POST", value));
    expect((await save(tied(mine))).status).toBe(201);
    expect((await save(tied(second))).status).toBe(400);
    expect((await save(tied(theirs))).status).toBe(404);
    expect((await save({ ...tied(mine), take: { sceneId: second.scene, takeId: mine.take } })).status).toBe(400);
    const wrong = tied(mine);
    wrong.lines[1].componentId = "chair-99";
    expect(await (await save(wrong)).text()).toContain("has no such piece: Chair 1");
    wrong.lines[1].componentId = "chair-0";
    expect((await save(wrong)).status).toBe(400);
    const { take: _take, ...loose } = tied(mine);
    expect((await save(loose)).status).toBe(400);
  });

  it("records decisions in order, once each, on the version decided on, and keeps them private", async () => {
    const { owner, other, make } = await setup(), at = await make(owner);
    const save = async (value: ProjectEstimate) => (await (await requestAs(owner, at.endpoint, json("POST", value))).json()) as EstimateVersion;
    const a = await save(tied(at)), url = `${at.endpoint}/${a.id}/decisions`;
    const decide = (body: unknown, user = owner, to = url) => requestAs(user, to, json("POST", body));
    expect((await decide({ number: 1, decision: "returned", note: " " })).status).toBe(400);
    expect((await decide({ number: 2, decision: "approved", note: "" })).status).toBe(409);
    // Two tabs at once: one is kept.
    const both = await Promise.all([decide({ number: 1, decision: "approved", note: "" }), decide({ number: 1, decision: "returned", note: "Cheaper chairs" })]);
    expect(both.map((res) => res.status).sort()).toEqual([201, 409]);
    expect((await decide({ number: 2, decision: "approved", note: "Go, internally" })).status).toBe(201);
    const list = async (to: string) => ((await (await requestAs(owner, to)).json()) as { decisions: EstimateDecision[] }).decisions;
    expect((await list(url)).map((d) => d.number)).toEqual([1, 2]);
    expect((await list(url))[1]).toMatchObject({ estimateId: a.id, decision: "approved", total: "500.00", currency: "CAD", delta: null });

    const dearer = { ...tied(at), previousId: a.id };
    dearer.lines[2].quote!.unitCost = "130";
    const b = await save(dearer), next = `${at.endpoint}/${b.id}/decisions`;
    expect(await list(next)).toEqual([]);
    await decide({ number: 1, decision: "approved", note: "" }, owner, next);
    expect((await list(next))[0]).toMatchObject({ total: "530.00", delta: "30.00", previousId: a.id });

    const open = tied(at);
    open.lines[0].quote = null;
    const c = await save(open), refused = await decide({ number: 1, decision: "approved", note: "" }, owner, `${at.endpoint}/${c.id}/decisions`);
    expect([refused.status, await refused.text()]).toEqual([409, expect.stringContaining("Chair 0 (unquoted)")]);

    for (const res of [await requestAs(other, url), await decide({ number: 3, decision: "approved", note: "" }, other)]) expect(res.status).toBe(404);
    // Nothing of the take or the decision reaches the client file, or the list of versions.
    const csv = await (await requestAs(owner, `${at.endpoint}/${a.id}/handoff/csv`)).text();
    expect(csv).toBe(clientEstimateCsv(clientEstimate(a.estimate)));
    expect(csv).not.toMatch(new RegExp(`internally|Approved|chair-0|Secret|${at.take}`, "i"));
    expect(((await (await requestAs(owner, at.endpoint)).json()) as { versions: { id: string }[] }).versions.map((v) => v.id).sort()).toEqual([a.id, b.id, c.id].sort());
  });

  it("removes the decisions when the project goes for good", async () => {
    const { owner, make } = await setup(), at = await make(owner);
    const { id } = (await (await requestAs(owner, at.endpoint, json("POST", tied(at)))).json()) as EstimateVersion;
    await requestAs(owner, `${at.endpoint}/${id}/decisions`, json("POST", { number: 1, decision: "approved", note: "" }));
    const { deleteProjectEstimates, decisionPrefix } = await import("../services/project-estimate-files");
    const kept = async () => (await env.BUCKET.list({ prefix: decisionPrefix(owner.id, at.project) })).objects.length;
    expect(await kept()).toBe(1);
    await deleteProjectEstimates(env, owner.id, at.project);
    expect(await kept()).toBe(0);
  });
});
