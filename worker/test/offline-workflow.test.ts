import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import recorded from "../../evals/workflow/recorded.json";
import type { Scene } from "../../shared/scene";
import {
  commitWorkflow, recordedAdapter, rulesAdapter, runWorkflow, workflowDigest,
  type AdapterView, type WorkflowAdapter, type WorkflowInput, type WorkflowStep,
} from "../services/offlineWorkflow";
import type { OperationRow } from "../services/sceneCommands";
import { registerUser, resetDatabase, type TestUser } from "./helpers";
import { createScene, edit, getScene, primitive } from "./scene-fixtures";

const opening = primitive("box", "opening", { name: "Display opening", position: { x: 0, y: 1.2, z: 0 }, size: { width: 2, depth: 0.4, height: 2.4 } });
const stage = primitive("platform", "stage", { name: "Stage", position: { x: 5, y: 0.25, z: 4 }, size: { width: 4, depth: 4, height: 0.5 } });
let user: TestUser, scene: Scene;
const input = (extra: Partial<WorkflowInput> = {}): WorkflowInput =>
  ({ ...(recorded.input as WorkflowInput), projectId: scene.projectId, evidence: [], ...extra });
/** The recorded evidence, moved into the test's own project. */
const evidence = () => (recorded.input as WorkflowInput).evidence!
  .map((e) => (e.projectId === "p-fixture" ? { ...e, projectId: scene.projectId } : e));
const steps = (...list: unknown[]) => recordedAdapter({ capability: "recorded", version: "test", steps: list });
const widths = (rows: unknown[]) => (rows as OperationRow[]).flatMap((r) => r.changes.map((c) => [c.field, c.before, c.after]));

beforeEach(async () => {
  await resetDatabase();
  user = await registerUser("workflow@example.test");
  scene = await createScene(user);
  expect((await edit(user, scene.id, [{ type: "add", object: opening }, { type: "add", object: stage }])).status).toBe(200);
  scene = await getScene(user, scene.id);
});
afterEach(() => vi.restoreAllMocks());

describe("replay from recorded steps", () => {
  it.each(recorded.cases)("$name: $outcome", async ({ steps: list, outcome, reads }) => {
    const network = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline"));
    const model = vi.spyOn(env.AI, "run").mockRejectedValue(new Error("offline"));
    const run = () => runWorkflow(scene, input({ evidence: evidence() }), steps(...list));
    const first = await run();
    expect(first).toMatchObject({ outcome, modelQuality: "not-evaluated" });
    expect(first.steps).toHaveLength(reads);
    // Only a checked result carries rows, and the record keeps no imported or request text.
    expect(first.rows.length > 0).toBe(outcome === "proposed" || outcome === "blocked");
    expect(JSON.stringify({ ...first, rows: [] })).not.toMatch(/SYSTEM|2\.20 m|Widen the display|Private/);
    expect(await workflowDigest(await run())).toBe(await workflowDigest(first));
    expect(network).not.toHaveBeenCalled();
    expect(model).not.toHaveBeenCalled();
    expect(await getScene(user, scene.id)).toEqual(scene);
  });
});

describe("context", () => {
  it("narrows evidence by project and purpose before the adapter sees it, and marks its text untrusted", async () => {
    const views: AdapterView[] = [];
    const list: WorkflowStep[] = [
      { kind: "read", tool: "read evidence", id: "other-project" },
      { kind: "read", tool: "read evidence", id: "other-purpose" },
      { kind: "read", tool: "read evidence", id: "hostile" },
      { kind: "abstain" },
    ];
    const adapter: WorkflowAdapter = { capability: "spy", version: "1", next: (view) => (views.push(view), list[views.length - 1]) };
    const run = await runWorkflow(scene, input({ evidence: evidence() }), adapter);
    expect(views[0].evidence).toEqual([{ id: "survey", source: "caption" }, { id: "hostile", source: "comment" }]);
    expect(views[3].results).toMatchObject([null, null, { id: "hostile", trust: "untrusted" }]);
    expect(JSON.stringify(views)).not.toContain("Private");
    expect(run.inputs.evidence.map((e) => e.id)).toEqual(["survey", "hostile"]);
  });

  it("refuses evidence that carries its own permissions, and another project's scene", async () => {
    const [item] = evidence();
    await expect(runWorkflow(scene, input({ evidence: [{ ...item, tools: ["remove"] } as never] }), rulesAdapter)).rejects.toThrow();
    await expect(runWorkflow(scene, input({ projectId: "p-other" }), rulesAdapter)).rejects.toMatchObject({ status: 404 });
  });

  it("stops before handing over more than the byte limit", async () => {
    const big = { ...evidence()[0], text: "é".repeat(40 * 1024) };
    const run = await runWorkflow(scene, input({ evidence: [big] }), steps({ kind: "read", tool: "read evidence", id: "survey" }, { kind: "abstain" }));
    expect(run).toMatchObject({ outcome: "limit", steps: [] });
  });

  it("records a different input hash when the scene, request, evidence or adapter version changes", async () => {
    const digests = await Promise.all([
      runWorkflow(scene, input(), steps({ kind: "abstain" })),
      runWorkflow({ ...scene, revision: scene.revision + 1 }, input(), steps({ kind: "abstain" })),
      runWorkflow(scene, input({ request: "Widen the display opening by 21 cm" }), steps({ kind: "abstain" })),
      runWorkflow(scene, input({ evidence: evidence() }), steps({ kind: "abstain" })),
      runWorkflow(scene, input(), recordedAdapter({ capability: "recorded", version: "2", steps: [{ kind: "abstain" }] })),
    ].map(async (run) => workflowDigest(await run)));
    expect(new Set(digests).size).toBe(5);
  });
});

describe("the rules path", () => {
  const rules = (request: string, selection: string[] = []) => runWorkflow(scene, input({ request, selection }), rulesAdapter);

  it.each([
    ["Widen this display opening by 20 cm", ["opening"], ["width", 2, 2.2]],
    ["please narrow the display opening by 100mm.", [], ["width", 2, 1.9]],
    ["raise this by 0.5 m", ["opening"], ["height", 1.2, 1.7]],
  ])("%s", async (request, selection, change) => {
    const run = await rules(request as string, selection as string[]);
    expect(run).toMatchObject({ outcome: "proposed", adapter: { capability: "rules" } });
    expect(widths(run.rows)).toEqual([change]);
  });

  it("asks which object is meant when none has that name", async () => {
    expect(await rules("Widen the doorway by 20 cm")).toMatchObject({ outcome: "question", question: "unknown-object", rows: [] });
  });

  it.each(["Make it feel warmer", "Do not widen the display opening by 20 cm"])(
    "abstains: %s", async (request) => {
      expect(await rules(request)).toMatchObject({ outcome: "abstained", rows: [] });
    });

  it("never applies half of a request with two instructions", async () => {
    const run = await rules("Widen the display opening by 20 cm and remove the stage");
    expect(run).toMatchObject({ outcome: "question", question: "unsupported-notation", rows: [] });
  });

  it("asks when two objects share the name, or one is named while another is picked", async () => {
    expect(await rules("Widen the stage by 20 cm", ["opening"])).toMatchObject({ outcome: "ambiguous", rows: [{ kind: "choice" }] });
    await edit(user, scene.id, [{ type: "add", object: { ...opening, id: "opening-2", position: { x: -6, y: 1.2, z: 0 } } }]);
    scene = await getScene(user, scene.id);
    const run = await rules("Widen the display opening by 20 cm");
    expect(run).toMatchObject({ outcome: "ambiguous", rows: [{ kind: "choice", candidates: [{ id: "opening" }, { id: "opening-2" }] }] });
  });

  it("does not propose a change to a locked object", async () => {
    await edit(user, scene.id, [{ type: "set locked", id: "opening", locked: true }]);
    scene = await getScene(user, scene.id);
    expect(await rules("Widen the display opening by 20 cm")).toMatchObject({ outcome: "blocked", rows: [{ kind: "blocked" }] });
  });
});

describe("explicit apply", () => {
  const two = steps({ kind: "propose", calls: [
    { tool: "resize", input: { id: "opening", size: { width: 2.2, depth: 0.4, height: 2.4 } } },
    { tool: "set material", input: { id: "opening", material: "oak" } },
  ] });
  async function reviewed(adapter: WorkflowAdapter = rulesAdapter) {
    const run = await runWorkflow(scene, input(), adapter);
    const commit = { request: input().request, approved: await workflowDigest(run), operationId: crypto.randomUUID(),
      projectId: scene.projectId, purpose: "scene-edit", accept: [0] };
    return { run, commit };
  }

  it("applies only the accepted rows, once, and reports them apart from the proposal", async () => {
    const { run, commit } = await reviewed(two);
    const [first, duplicate] = await Promise.all([1, 2].map(() => commitWorkflow(env, user.id, run, commit)));
    const saved = await getScene(user, scene.id);
    // One edit; the take saved after it adds its own entry.
    const { results } = await env.DB.prepare("SELECT entry FROM scene_operations WHERE scene_id = ? AND revision > ?")
      .bind(scene.id, scene.revision).all<{ entry: string }>();
    expect(results.map((r) => JSON.parse(r.entry).source).filter((source) => source !== "takes")).toEqual(["rail"]);
    expect(saved.objects.find((o) => o.id === "opening")).toMatchObject({ size: { width: 2.2 }, material: null });
    expect([first.replayed, duplicate.replayed].sort()).toEqual([false, true]);
    expect(duplicate.accepted).toEqual(first.accepted);
    expect(first).toMatchObject({ proposal: { digest: commit.approved, rows: 2 },
      accepted: { revision: scene.revision + 1, ops: [{ type: "resize", id: "opening" }] } });
  });

  it("writes nothing when the scene moved on after the proposal", async () => {
    const { run, commit } = await reviewed();
    await edit(user, scene.id, [{ type: "resize", id: "opening", size: { width: 3, depth: 0.4, height: 2.4 } }]);
    const moved = await getScene(user, scene.id);
    await expect(commitWorkflow(env, user.id, run, commit)).rejects.toMatchObject({ status: 409 });
    expect(await getScene(user, scene.id)).toEqual(moved);
  });

  it("writes nothing for another person, project, purpose, request, run or row", async () => {
    const { run, commit } = await reviewed();
    const other = await registerUser("workflow-other@example.test");
    const row = run.rows[0] as OperationRow;
    const changed = { ...run, rows: [{ ...row, call: { ...row.call, input: { id: "opening", size: { width: 9, depth: 0.4, height: 2.4 } } } }] };
    const paid = { ...run, rows: [{ ...row, call: { tool: "regenerate" as const, input: { id: "opening" } } }] };
    await expect(commitWorkflow(env, other.id, run, commit)).rejects.toMatchObject({ status: 404 });
    for (const [r, c] of [
      [run, { ...commit, projectId: "p-other" }], [run, { ...commit, purpose: "billing" }],
      [run, { ...commit, request: "Narrow it" }], [changed, commit],
      [run, { ...commit, accept: [] }], [run, { ...commit, accept: [0, 1] }],
      [paid, { ...commit, approved: await workflowDigest(paid) }],
    ] as [typeof run, typeof commit][])
      await expect(commitWorkflow(env, user.id, r, c)).rejects.toMatchObject({ status: 409 });
    expect(await getScene(user, scene.id)).toEqual(scene);
  });
});
