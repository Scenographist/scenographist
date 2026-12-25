/**
 * #47 / #140 closure: the four Experience deliverables from one frozen take,
 * through the normal pack flow (export request → queue → R2), read back from
 * storage independently of the writers. Synthetic fixture only; no receiving
 * application, site or device is involved.
 *
 * - Stand drawing PDF: units and the source take's revision.
 * - Graphics schedule CSV: saved row order, names that need CSV quoting and
 *   formula neutralising.
 * - Visitor route sheet: saved stop order with a repeated zone.
 * - Power/AV schedule: measured, assumed and missing evidence. The projector's
 *   throw is measured through the saved AV set-up (#224); everything else
 *   stays assumed or missing.
 *
 * Each file is compared with readiness (source take, exact/proxy objects,
 * assumptions). The live scene is then edited, and the take deleted: the
 * stored files, their links and readiness still identify the frozen take.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "cloudflare:test";
import { json, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";
import { writeScene } from "../services/scene";
import { handleQueueBatch, type QueueBody } from "../queue";
import type { PackageReadiness } from "../services/export/readiness";
import { parseCsv } from "../services/export/csv";
import { experienceOf, experienceOp, reorderExperienceStops } from "../../shared/lens/experience/saved";
import { GRAPHICS_HEADER, ROUTE_HEADER } from "../../shared/lens/experience/packs";
import { POWER_AV_HEADER, relevantDevices } from "../../shared/lens/experience/power-av";
import { AV_COMPARISON_KEY, avOp, bindAvObject, emptyAv, type SavedAv } from "../../shared/lens/experience/av-scene";
import type { Scene, SceneObjectInput } from "../../shared/scene";
import { powerAvObjectInputs, powerAvPlan } from "../../tests/fixtures/experience/power-av";
import { projectionComparison } from "../../tests/fixtures/experience/av";
import { primitive } from "./scene-fixtures";
import { pdfText } from "./pdf-text";

const FILES = {
  pdf: "experience/stand-drawing.pdf",
  graphics: "experience/graphics-schedule.csv",
  route: "experience/visitor-route.csv",
  av: "experience/power-av-schedule.csv",
} as const;
/** A graphic whose name needs CSV quoting: a comma and embedded double quotes. */
const QUOTED = 'Wall graphic, 2 m "hero"';

let user: TestUser, scene: Scene, sent: { body: QueueBody }[], measured: SavedAv;
type Take = { id: string; number: number; name: string };

beforeEach(async () => {
  await resetDatabase();
  user = await registerUser("closure@example.invalid");
  const p = await requestAs(user, "/api/projects", json("POST", { title: "Closure", category: "stage-design", chatType: "concept" }));
  const projectId = ((await p.json()) as { id: string }).id;
  scene = (await (await requestAs(user, `/api/projects/${projectId}/scenes`, json("POST", { title: "Synthetic stand", bounds: { width: 20, depth: 12, height: 8 } }))).json()) as Scene;
  const objects: SceneObjectInput[] = powerAvObjectInputs().map((o) => (o.id === "wall-graphic" ? { ...o, name: QUOTED } : o));
  await setOps(objects.map((object) => ({ type: "add", object })));
  // A generated mesh: the one visual proxy readiness must report.
  const meshKey = `users/${user.id}/models/job-closure.glb`;
  await env.BUCKET.put(meshKey, new Uint8Array([0x67, 0x6c, 0x54, 0x46, 2, 0, 0, 0, 12, 0, 0, 0]));
  const generated = await writeScene(env, user.id, scene.id,
    { baseRevision: scene.revision, ops: [{ type: "add", object: primitive("box", "chair", { name: "Chair", group: "props", position: { x: 2, y: 0.5, z: 2 }, asset: meshKey }) }] },
    "test", "generated asset");
  expect(generated.status).toBe(200);
  scene = await current();
  await setOps([experienceOp(powerAvPlan(scene))]);
  // Saved AV set-up: screen and projector bound, geometry and throw ratio measured by a synthetic survey.
  let setup = bindAvObject(bindAvObject(emptyAv(), scene, "screen", "projection-screen"), scene, "lens", "projector-main");
  for (const key of ["screenWidthM", "screenHeightM", "screenPlacement", "lensPosition"] as const) {
    const v = setup.input[key];
    if (v.state !== "missing") Reflect.set(setup.input, key, { ...v, state: "measured", source: "survey", reference: "Synthetic survey, not a real venue" });
  }
  setup = { ...setup, input: { ...setup.input, lensThrowRatio: { state: "measured", value: { min: 1.2, max: 1.5 }, source: "survey", reference: "Synthetic lens label" } } };
  await setOps([avOp(setup)]);
  measured = setup;
  sent = [];
  vi.spyOn(env.GENERATION_QUEUE as unknown as Queue<QueueBody>, "sendBatch").mockImplementation(async (messages) => {
    sent.push(...([...messages] as { body: QueueBody }[]));
    return {} as QueueSendBatchResponse;
  });
});
afterEach(() => vi.restoreAllMocks());

const current = async () => (await (await requestAs(user, `/api/scenes/${scene.id}`)).json()) as Scene;
async function setOps(ops: unknown[]) {
  const res = await requestAs(user, `/api/scenes/${scene.id}/ops`, json("POST", { baseRevision: scene.revision, ops }));
  expect(res.status, await res.clone().text()).toBe(200);
  scene = await current();
}
function batch(bodies: QueueBody[]) {
  const messages = bodies.map((body, i) => ({ id: `m${i}`, timestamp: new Date(), body, attempts: 1, ack() {}, retry() {} }));
  return { queue: "scenographist-generation", messages, ackAll() {}, retryAll() {} } as unknown as MessageBatch<QueueBody>;
}
async function exportTake(take: Take) {
  sent = [];
  const res = await requestAs(user, `/api/scenes/${scene.id}/exports`, json("POST", { kind: "stage", options: { takeId: take.id } }));
  expect(res.status).toBe(202);
  const { id } = (await res.json()) as { id: string };
  await handleQueueBatch(batch(sent.map((m) => m.body)), env);
  return id;
}
const readiness = async (id: string) => (await (await requestAs(user, `/api/exports/${id}/readiness`)).json()) as PackageReadiness;
/** Stored bytes, read from R2 directly rather than through the writers. */
async function stored(id: string) {
  const out = {} as Record<keyof typeof FILES, Uint8Array>;
  for (const [k, path] of Object.entries(FILES) as [keyof typeof FILES, string][]) {
    const object = await env.BUCKET.get(`users/${user.id}/exports/${id}/${path}`);
    expect(object, path).not.toBeNull();
    out[k] = new Uint8Array(await object!.arrayBuffer());
  }
  return out;
}
const text = (b: Uint8Array) => new TextDecoder().decode(b);
function table(bytes: Uint8Array, header: string[]) {
  const [head, ...rows] = parseCsv(text(bytes));
  expect(head).toEqual(header);
  expect(rows.every((r) => r.length === header.length)).toBe(true);
  return { rows, col: (name: string) => rows.map((r) => r[header.indexOf(name)]) };
}

describe("Experience deliverables from one frozen take (#47, #140)", () => {
  it("reads all four stored files back against readiness, then survives a live edit and a deleted take", async () => {
    const takeRes = await requestAs(user, `/api/scenes/${scene.id}/takes`, json("POST", { name: "Frozen pass" }));
    expect(takeRes.status).toBe(201);
    const take = (await takeRes.json()) as Take;
    const frozen = scene;
    const label = `take ${take.number} "Frozen pass", scene revision ${frozen.revision}`;
    const id = await exportTake(take);

    const r = await readiness(id);
    expect(r.ready).toBe(true);
    expect(r.blockers).toEqual([]);
    expect(r.source.take).toEqual({ id: take.id, number: take.number, name: "Frozen pass", revision: frozen.revision, available: true });
    expect(r.source.revision).toBe(frozen.revision);
    for (const path of Object.values(FILES)) expect(r.files.find((f) => f.path === path), path).toMatchObject({ state: "ready", fidelity: "exact" });
    // Exact/proxy split: the generated chair is the only proxy, and the assumptions say so.
    expect(r.objects.proxies.map((p) => p.id)).toEqual(["chair"]);
    expect(r.objects.exact).toBe(r.objects.drawn - 1);
    expect(r.assumptions).toContain("1 generated object is written as nominal bounding boxes marked visual only; no generated mesh is written");
    const files = await stored(id);

    // Stand drawing PDF: units and the frozen take's revision.
    const { text: pdf } = await pdfText(files.pdf);
    expect(pdf).toContain("Units: metres");
    expect(pdf).toContain(label);

    // Graphics schedule: saved order, the comma/quote name quoted, the formula-like name neutralised.
    const graphics = table(files.graphics, GRAPHICS_HEADER);
    expect(graphics.col("Surface ID")).toEqual(["eq-lit-sign", "eq-wall-graphic"]);
    expect(graphics.col("Surface")).toEqual(["'=Lit sign", QUOTED]);
    expect(text(files.graphics)).toContain('"Wall graphic, 2 m ""hero"""');
    expect(graphics.col("Provenance").every((p) => p === "exact")).toBe(true);
    expect(new Set(graphics.col("Source"))).toEqual(new Set([label]));

    // Visitor route sheet: saved stop order, with the entry zone visited twice.
    const route = table(files.route, ROUTE_HEADER);
    expect(route.col("Stop ID")).toEqual(["stop-arrival", "stop-immersive", "stop-return"]);
    expect(route.col("Zone ID")).toEqual(["zone-entry", "zone-immersive-exit", "zone-entry"]);
    expect(route.col("Stop")).toEqual(["1", "2", "3"]);
    expect(route.col("Revisit")).toEqual(["no", "no", "yes"]);
    expect(new Set(route.col("Source"))).toEqual(new Set([label]));

    // Power/AV schedule: one row per relevant device; measured only where the saved set-up measured it.
    const av = table(files.av, POWER_AV_HEADER);
    expect(av.col("Device ID")).toEqual(relevantDevices(experienceOf(frozen)!).map((e) => e.id));
    const evidence = [...av.col("Location evidence"), ...av.col("Power evidence"), ...av.col("Throw/range evidence")].filter(Boolean);
    expect(evidence).toContain("assumed");
    expect(evidence).toContain("missing");
    expect(evidence).toContain("measured");
    expect(new Set(evidence)).toEqual(new Set(["measured", "assumed", "missing", "not applicable"]));
    const rowOf = (device: string) => av.rows.find((row) => row[0] === device)!;
    const at = (row: string[], name: string) => row[POWER_AV_HEADER.indexOf(name)];
    expect(at(rowOf("eq-speaker"), "Power evidence")).toBe("missing");
    const projector = rowOf("eq-projector");
    expect([at(projector, "Throw/range min (m)"), at(projector, "Throw/range max (m)"), at(projector, "Throw/range evidence"), at(projector, "Within throw range")])
      .toEqual(["3.84", "4.8", "measured", "yes (measured)"]);
    // AV evidence never promotes location or power; the unbound LED wall stays missing with a question.
    expect([at(projector, "Location evidence"), at(projector, "Power evidence")]).toEqual(["assumed", "assumed"]);
    expect(at(rowOf("eq-led"), "Throw/range evidence")).toBe("missing");
    expect(at(rowOf("eq-led"), "Unresolved questions")).toMatch(/Bind LED wall/);
    expect(av.col("Throw/range evidence").filter((e) => e === "measured")).toHaveLength(1);
    expect(new Set(av.col("Source"))).toEqual(new Set([label]));

    // Live edits after the export: rename, move and reorder.
    scene = await current();
    await setOps([
      { type: "rename", id: "wall-graphic", name: "Renamed live" },
      { type: "move", id: "lit-sign", position: { x: 0, y: 2.5, z: -3.95 } },
      // The screen moves after its survey: live evidence goes stale, the frozen file stays measured.
      { type: "move", id: "projection-screen", position: { x: 6, y: 2.3, z: -3.9 } },
    ]);
    const live = scene;
    await setOps([experienceOp(reorderExperienceStops(powerAvPlan(live), "route-journey", ["stop-return", "stop-arrival", "stop-immersive"]))]);
    expect(scene.revision).toBeGreaterThan(frozen.revision);

    const after = await stored(id);
    for (const k of Object.keys(FILES) as (keyof typeof FILES)[]) expect(after[k], k).toEqual(files[k]);
    const again = await readiness(id);
    expect(again.source).toEqual(r.source);
    expect(again.files.map((f) => [f.path, f.state])).toEqual(r.files.map((f) => [f.path, f.state]));
    // The package's links serve the archived bytes, not the live scene.
    const pkg = (await (await requestAs(user, `/api/exports/${id}`)).json()) as { files: { path: string; url: string | null }[] };
    const link = pkg.files.find((f) => f.path === FILES.graphics)!.url!;
    expect(link).toBe(`/api/exports/${id}/files/${FILES.graphics}`);
    const download = await requestAs(user, link);
    expect(download.status).toBe(200);
    expect(new Uint8Array(await download.arrayBuffer())).toEqual(files.graphics);
    expect(text(files.graphics)).not.toContain("Renamed live");
    // Control: a new export of the live scene does carry the edits, so the comparison above is not vacuous.
    sent = [];
    const liveRes = await requestAs(user, `/api/scenes/${scene.id}/exports`, json("POST", { kind: "stage", options: {} }));
    expect(liveRes.status).toBe(202);
    const liveId = ((await liveRes.json()) as { id: string }).id;
    await handleQueueBatch(batch(sent.map((m) => m.body)), env);
    const liveFiles = await stored(liveId);
    expect(table(liveFiles.graphics, GRAPHICS_HEADER).col("Surface")).toContain("Renamed live");
    expect(table(liveFiles.route, ROUTE_HEADER).col("Stop ID")).toEqual(["stop-return", "stop-arrival", "stop-immersive"]);
    const liveAv = table(liveFiles.av, POWER_AV_HEADER);
    expect(new Set(liveAv.col("Source"))).toEqual(new Set([`live scene, revision ${scene.revision}`]));
    const liveProjector = liveAv.rows.find((row) => row[0] === "eq-projector")!;
    // Throw range still rests on measured width and ratio; the moved screen makes the in-range check unknown and asks for a re-measure.
    const liveCell = (name: string) => liveProjector[POWER_AV_HEADER.indexOf(name)];
    expect(liveCell("Throw/range evidence")).toBe("measured");
    expect(liveCell("Within throw range")).not.toBe("yes (measured)");
    expect(liveCell("Unresolved questions")).toMatch(/Screen placement .* changed in the scene since it was measured; re-measure on site/);
    expect(at(projector, "Unresolved questions")).toBe("");

    // The take row removed (there is no delete route; as in export-readiness.test): readiness says so,
    // the stored files still name the take, and nothing else changes.
    await env.DB.prepare("DELETE FROM takes WHERE id = ?").bind(take.id).run();
    const orphan = await readiness(id);
    expect(orphan.source.take).toMatchObject({ id: take.id, available: false });
    expect(orphan.blockers).toEqual(["The source take has been deleted; the frozen snapshot is still the source."]);
    expect(orphan.files.filter((f) => Object.values(FILES).includes(f.path as never)).every((f) => f.state === "ready")).toBe(true);
    const { text: pdfAfter } = await pdfText((await stored(id)).pdf);
    expect(pdfAfter).toContain(label);
  });

  /** The stored power/AV schedule of a fresh live export, read from R2. */
  async function storedAv() {
    sent = [];
    const res = await requestAs(user, `/api/scenes/${scene.id}/exports`, json("POST", { kind: "stage", options: {} }));
    expect(res.status).toBe(202);
    const { id } = (await res.json()) as { id: string };
    await handleQueueBatch(batch(sent.map((m) => m.body)), env);
    expect((await readiness(id)).files.find((f) => f.path === FILES.av)).toMatchObject({ state: "ready", units: "metres and watts" });
    const av = table((await stored(id)).av, POWER_AV_HEADER);
    const row = (device: string) => {
      const r = av.rows.find((x) => x[0] === device)!;
      return (name: string) => r[POWER_AV_HEADER.indexOf(name)];
    };
    return { av, row };
  }
  // Units survive in the stored header whatever the evidence: metres and watts.
  const UNIT_COLUMNS = ["X (m)", "Y (m)", "Z (m)", "Rated power (W)", "Throw/range min (m)", "Throw/range max (m)"];

  it("exports two independent saved throw ranges from a take and blocks a live replacement lens", async () => {
    const fixture = projectionComparison();
    const plan = powerAvPlan(scene);
    const main = plan.equipment.find(device => device.id === "eq-projector")!;
    const second = plan.equipment.find(device => device.id === "eq-preview")!;
    main.objectId = "lens";
    second.objectId = "comparison-lens";
    plan.equipment.push({ ...second, id: "eq-replacement", objectId: "unknown-lens", zoneId: null });
    await setOps([
      ...fixture.objects.map(({ provenance, ...object }) => ({ type: "add", object })),
      experienceOp(plan), avOp(fixture.primary), avOp(fixture.comparison, AV_COMPARISON_KEY),
    ]);
    const takeResponse = await requestAs(user, `/api/scenes/${scene.id}/takes`, json("POST", { name: "Both projection setups" }));
    expect(takeResponse.status).toBe(201);
    const take = (await takeResponse.json()) as Take;

    scene = await current();
    // Simulate a raw client changing the lens ID and leaving its predecessor's evidence in place.
    await setOps([avOp({ ...fixture.comparison, lensObjectId: "unknown-lens" }, AV_COMPARISON_KEY)]);
    const columns = ["Throw/range min (m)", "Throw/range max (m)", "Throw/range evidence"];
    const live = await storedAv();
    expect(columns.map(live.row("eq-projector"))).toEqual(["4.8", "6", "measured"]);
    expect(columns.map(live.row("eq-replacement"))).toEqual(["", "", "missing"]);
    expect(live.row("eq-replacement")("Unresolved questions")).toContain("Lens throw ratio (ratio) is missing");

    const frozen = table((await stored(await exportTake(take))).av, POWER_AV_HEADER);
    const values = (id: string) => columns.map(name => frozen.rows.find(row => row[0] === id)![POWER_AV_HEADER.indexOf(name)]);
    expect(values("eq-projector")).toEqual(["4.8", "6", "measured"]);
    expect(values("eq-preview")).toEqual(["2.4", "3", "measured"]);
  });

  it("a lens rebound by a direct op, not bindAvObject, loses its measured throw in the stored schedule (#135, S04)", async () => {
    // Control: the measured set-up reads measured.
    expect((await storedAv()).row("eq-projector")("Within throw range")).toBe("yes (measured)");
    // The raw record now names another projector, with the old evidence and evidenceObjectIds left as they were.
    await setOps([avOp({ ...measured, lensObjectId: "preview-projector" })]);
    const { av, row } = await storedAv();
    for (const h of UNIT_COLUMNS) expect(POWER_AV_HEADER).toContain(h);
    expect(av.col("Throw/range evidence")).not.toContain("measured");
    expect(av.col("Within throw range").some((v) => v.includes("measured"))).toBe(false);
    // The previously measured projector is no longer bound: missing, with a bind question.
    const old = row("eq-projector");
    expect([old("Throw/range evidence"), old("Throw/range min (m)"), old("Throw/range max (m)")]).toEqual(["missing", "", ""]);
    expect(old("Unresolved questions")).toMatch(/Bind Main projector/);
    // The newly bound projector has no ratio measured for it: missing, with a measure question.
    const rebound = row("eq-preview");
    expect(rebound("Throw/range evidence")).toBe("missing");
    expect(rebound("Unresolved questions")).toContain("Lens throw ratio (ratio) is missing");
    // The screen binding did not change, so its measured width still stands.
    expect(rebound("Throw/range basis")).toBe("Screen width: measured (survey); Lens throw ratio: missing");
  });

  it("a legacy set-up without evidenceObjectIds never reads measured in the stored schedule (#135, S04)", async () => {
    const { evidenceObjectIds: _dropped, ...legacy } = measured;
    await setOps([avOp(legacy as SavedAv)]);
    const { av, row } = await storedAv();
    expect([...av.col("Location evidence"), ...av.col("Power evidence"), ...av.col("Throw/range evidence")]).not.toContain("measured");
    expect(av.col("Within throw range").some((v) => v.includes("measured"))).toBe(false);
    const p = row("eq-projector");
    // No record of which objects were measured: nothing historical is inferred.
    expect([p("Throw/range evidence"), p("Throw/range basis"), p("Unresolved questions")])
      .toEqual(["missing", "Screen width: assumed (drawing); Lens throw ratio: missing", "Lens throw ratio (ratio) is missing"]);
    expect(p("Source")).toBe(`live scene, revision ${scene.revision}`);
  });
});
