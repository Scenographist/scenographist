/**
 * Offline brief compatibility (#6): unit-consistent dimensions, absent or
 * ambiguous venue fields, malformed or interrupted output, and retry without
 * spend. Every response is an authored recording passed through the same
 * decoder the Workers AI path uses; no AI binding is invoked.
 */
import { env } from "cloudflare:test";
import { beforeEach, expect, it } from "vitest";
import compatibility from "../../evals/breakdown/compatibility.json";
import { createApp } from "../index";
import { decodeBreakdownResponse, STALE_WORKING_MS } from "../services/breakdown";
import { compatibilityMismatches, evaluateBreakdownRecording, type CompatibilityRecording } from "../../shared/breakdown-evaluation";
import { validateScene, type Scene } from "../../shared/scene";
import type { Breakdown } from "../../shared/breakdown";
import { json, registerUser, resetDatabase, type TestUser } from "./helpers";

const cases = compatibility as unknown as CompatibilityRecording[];
const accepted = cases.find((c) => c.id === "venue-absent")!;
let user: TestUser, projectId: string;
beforeEach(async () => {
  await resetDatabase();
  user = await registerUser("compatibility@example.test");
  const project = await call(createApp(), "/api/projects", json("POST", { title: "Compatibility", category: "stage-design", chatType: "concept" }));
  projectId = ((await project.json()) as { id: string }).id;
});
function call(app: ReturnType<typeof createApp>, path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set("Cookie", user.cookie);
  return app.fetch(new Request(`https://example.com${path}`, { ...init, headers }), env);
}
/** A recorded model that counts calls; strings go through the production decoder. */
function recorded(responses: unknown[]) {
  const state = { calls: 0 };
  const app = createApp(async () => {
    const next = responses[Math.min(state.calls, responses.length - 1)];
    state.calls++;
    if (next instanceof Error) throw next;
    return decodeBreakdownResponse(structuredClone(next));
  });
  return { app, state };
}
const body = (fixture: CompatibilityRecording, brief = fixture.brief) => ({
  projectId, brief, discipline: fixture.discipline,
  ...(fixture.fixedDimensions !== undefined ? { fixedDimensions: fixture.fixedDimensions } : {}),
});
const count = async (table: string) => (await env.DB.prepare(`SELECT count(*) AS n FROM ${table}`).first<{ n: number }>())!.n;
const stored = (id: string) => env.DB.prepare("SELECT status, rows, error, quoted_credits FROM breakdowns WHERE id=?").bind(id)
  .first<{ status: string; rows: string; error: string | null; quoted_credits: number | null }>();

it("covers each compatibility group and every recording reaches its authored verdict offline", () => {
  expect(new Set(cases.map((c) => c.group))).toEqual(new Set(["units", "venue", "output"]));
  expect(cases.every((c) => c.responseOrigin.includes("not a live model result"))).toBe(true);
  for (const fixture of cases)
    expect(compatibilityMismatches(evaluateBreakdownRecording(fixture, fixture.labels), fixture.expected), fixture.id).toEqual([]);
});

it("names a corrupted expectation instead of passing it", () => {
  const fixture = cases.find((c) => c.id === "ambiguous-approximate")!;
  const result = evaluateBreakdownRecording(fixture, fixture.labels);
  expect(compatibilityMismatches(result, { ...fixture.expected, dimensionallyConsistent: true })).toEqual([
    "dimensionallyConsistent: expected true, got false",
  ]);
  // Without labels the evaluator does not claim consistency either way.
  expect(evaluateBreakdownRecording(fixture)).toMatchObject({ acceptedByValidator: true, dimensionallyConsistent: null });
});

it.each(cases)("$group/$id through the breakdown route: $note", async (fixture) => {
  const { app, state } = recorded([fixture.response]);
  const response = await call(app, "/api/breakdowns", json("POST", body(fixture)));
  const { expected } = fixture;
  const offline = evaluateBreakdownRecording(fixture, fixture.labels);
  if (expected.inputValid === false) {
    // Refused at the boundary: no row, no model call, nothing to retry or charge.
    expect(response.status).toBe(400);
    expect(state.calls).toBe(0);
    expect(await count("breakdowns")).toBe(0);
    return;
  }
  expect(state.calls).toBe(1);
  if (expected.acceptedByValidator) {
    expect(response.status).toBe(201);
    const breakdown = (await response.json()) as Breakdown;
    expect(breakdown.status).toBe("draft");
    expect(breakdown.rows.filter((row) => row.assumed)).toHaveLength(expected.assumedRows ?? 0);
    for (const row of breakdown.rows.filter((row) => !row.assumed))
      expect(fixture.brief.slice(row.source!.start, row.source!.end)).toBe(row.sourcePhrase);
    // Canonical metres are stored as returned; display units never rewrite them.
    expect(breakdown.rows.map((r) => r.size)).toEqual((fixture.response as { rows: { size: unknown }[] }).rows.map((r) => r.size));
    const confirm = await call(createApp(), `/api/breakdowns/${breakdown.id}/confirm`, json("POST", {}));
    expect(confirm.status).toBe(200);
    const scene = (await confirm.json()) as Scene;
    expect(scene.objects).toHaveLength(fixture.expectedObjectCount);
    expect(validateScene(scene)).toEqual([]);
    if (fixture.fixedDimensions) expect(scene.bounds).toEqual(fixture.fixedDimensions);
    // Only prose that cannot establish a unit or an axis reaches a draft with a
    // wrong size; the authored labels catch it and a designer must inspect it.
    expect(offline.unitConflicts).toEqual([]);
    if (expected.dimensionallyConsistent === false) expect(fixture.id.startsWith("ambiguous-")).toBe(true);
    return;
  }
  const error = (await response.json()) as { error: string; details: { breakdownId: string } };
  expect(response.status).toBe(expected.structuredValid === false ? 502 : fixture.response && (fixture.response as { missing?: string[] }).missing?.length ? 422 : 502);
  expect(error.error.length).toBeGreaterThan(0);
  // The route and the offline evaluator agree on an explicit-unit contradiction.
  expect(error.error.startsWith("Breakdown model sizes contradict units stated in the brief: ")).toBe(offline.unitConflicts.length > 0);
  if (offline.unitConflicts.length) expect(error.error).toContain(offline.unitConflicts[0]);
  expect(await stored(error.details.breakdownId)).toMatchObject({ status: "failed", rows: "[]", error: error.error });
  expect(await count("scenes")).toBe(0);
});

it("names the missing venue information it was given and drafts nothing", async () => {
  const fixture = cases.find((c) => c.id === "venue-flagged-missing")!;
  const response = await call(recorded([fixture.response]).app, "/api/breakdowns", json("POST", body(fixture)));
  expect(response.status).toBe(422);
  expect(((await response.json()) as { error: string }).error).toBe("Brief is missing: venue dimensions");
});

it("names the explicit unit a model size contradicts and keeps a designer's later edit", async () => {
  const fixture = cases.find((c) => c.id === "units-mixed-axis-in-bounds")!;
  const failed = await call(recorded([fixture.response]).app, "/api/breakdowns", json("POST", body(fixture)));
  expect(failed.status).toBe(502);
  expect(((await failed.json()) as { error: string }).error).toBe(
    'Breakdown model sizes contradict units stated in the brief: Bench depth is 4.5 m but the brief states "45 cm deep" (0.45 m): off by a factor of ten',
  );
  // A correct draft, then a deliberate designer change away from the brief, is not refused.
  const good = cases.find((c) => c.id === "units-centimetres")!;
  const draft = (await (await call(recorded([good.response]).app, "/api/breakdowns", json("POST", body(good)))).json()) as Breakdown;
  const rows = draft.rows.map(({ source, assumed, ...row }, i) => (i === 0 ? { ...row, size: { ...row.size, depth: 0.6 } } : row));
  const patched = await call(createApp(), `/api/breakdowns/${draft.id}`, json("PATCH", { rows }));
  expect(patched.status).toBe(200);
  expect(((await patched.json()) as Breakdown).rows[0].size.depth).toBe(0.6);
});

it("never retries a too-short brief through the model", async () => {
  const { app, state } = recorded([accepted.response]);
  const failed = await call(app, "/api/breakdowns", json("POST", body(accepted, "A dark room.")));
  expect(failed.status).toBe(422);
  const id = ((await failed.json()) as { details: { breakdownId: string } }).details.breakdownId;
  const retried = await call(app, `/api/breakdowns/${id}/retry`, json("POST", {}));
  expect(retried.status).toBe(422);
  expect(state.calls).toBe(0);
  expect(await stored(id)).toMatchObject({ status: "failed", rows: "[]" });
});

it("refuses a brief over the input limit by name, without the model or a charge, and takes the longest ordinary one", async () => {
  const { app, state } = recorded([accepted.response]);
  const words = `${accepted.brief} `, long = words.repeat(200).slice(0, 20_000);
  const refused = await call(app, "/api/breakdowns", json("POST", body(accepted, words + "舞台".repeat((20_000 - words.length) / 2))));
  expect(refused.status).toBe(422);
  const { error, details } = (await refused.json()) as { error: string; details: { breakdownId: string } };
  expect(error).toContain("too long");
  expect(await stored(details.breakdownId)).toMatchObject({ status: "failed", error: expect.stringContaining("too long") });
  expect(await count("workspace_credit_reservations")).toBe(0);
  expect(state.calls).toBe(0);
  await call(app, "/api/breakdowns", json("POST", body(accepted, long)));
  expect(state.calls).toBe(1);
});

it("retries interrupted or malformed output once each, keeping a single run quote", async () => {
  const truncated = cases.find((c) => c.id === "output-truncated-mid-string")!.response;
  const abort = new DOMException("The provider stream was interrupted", "AbortError");
  const { app, state } = recorded([abort, truncated, accepted.response]);
  const first = await call(app, "/api/breakdowns", json("POST", body(accepted)));
  expect(first.status).toBe(503);
  const id = ((await first.json()) as { details: { breakdownId: string } }).details.breakdownId;
  const quote = (await stored(id))!.quoted_credits;
  expect(quote).toBe(1);
  const second = await call(app, `/api/breakdowns/${id}/retry`, json("POST", {}));
  expect(second.status).toBe(502);
  expect(await stored(id)).toMatchObject({ status: "failed", rows: "[]", quoted_credits: quote });
  const third = await call(app, `/api/breakdowns/${id}/retry`, json("POST", {}));
  expect(third.status).toBe(200);
  expect(state.calls).toBe(3);
  // The quote is per run, not accumulated across retries.
  expect(await stored(id)).toMatchObject({ status: "draft", error: null, quoted_credits: quote });
  // A draft is not run again.
  expect((await call(app, `/api/breakdowns/${id}/retry`, json("POST", {}))).status).toBe(409);
  expect(state.calls).toBe(3);
});

it("lets only one of two simultaneous retries reach the model", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let calls = 0, fail = true;
  const app = createApp(async () => {
    calls++;
    if (fail) { fail = false; throw new Error("provider down"); }
    await gate;
    return structuredClone(accepted.response);
  });
  const first = await call(app, "/api/breakdowns", json("POST", body(accepted)));
  const id = ((await first.json()) as { details: { breakdownId: string } }).details.breakdownId;
  const a = call(app, `/api/breakdowns/${id}/retry`, json("POST", {}));
  const b = call(app, `/api/breakdowns/${id}/retry`, json("POST", {}));
  const loser = await Promise.race([a, b]);
  expect(loser.status).toBe(409);
  release();
  expect((await Promise.all([a, b])).map((r) => r.status).sort()).toEqual([200, 409]);
  expect(calls).toBe(2);
});

it("recovers a stalled run on read without calling the model, then retries once", async () => {
  const { app, state } = recorded([accepted.response]);
  const created = (await (await call(app, "/api/breakdowns", json("POST", body(accepted)))).json()) as Breakdown;
  await env.DB.prepare("UPDATE breakdowns SET status='working', rows='[]', updated_at=? WHERE id=?")
    .bind(new Date(Date.now() - STALE_WORKING_MS - 1000).toISOString(), created.id).run();
  const read = (await (await call(app, `/api/breakdowns/${created.id}`)).json()) as Breakdown;
  expect(read).toMatchObject({ status: "failed", rows: [] });
  expect(state.calls).toBe(1);
  expect((await call(app, `/api/breakdowns/${created.id}/retry`, json("POST", {}))).status).toBe(200);
  expect(state.calls).toBe(2);
});
