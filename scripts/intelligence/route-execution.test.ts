import assert from "node:assert/strict";
import { test } from "node:test";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { buildRouteExecution, validateRouteExecution, type RawRun, type RouteEvent } from "./route-execution";
import { recordRoutes } from "./route-execution.recorder";

const SHA = "a".repeat(40), INVENTORY = "scripts/intelligence/route-execution.inventory.ts";
const A = "worker/test/a.test.ts", B = "worker/test/b.test.ts";
const ROUTES = ["DELETE /api/x/:id", "GET /api/x", "GET /api/y", "POST /api/x"];
const event = (route: string, reached: RouteEvent["reached"], test: string | null = "t1"): RouteEvent => ({ test, route, reached });
const file = (name: string, events: RouteEvent[] | null, tests = [{ id: "t1", state: "passed" }]) => ({ file: name, ok: tests.every((t) => t.state === "passed"), tests, events, inventory: null });
const run = (...files: RawRun["files"]): RawRun => ({
  unhandledErrors: 0,
  files: [{ file: INVENTORY, ok: true, tests: [{ id: "i", state: "passed" }], events: [], inventory: [...ROUTES] }, ...files],
});
const usual = () => run(
  file(A, [event("GET /api/x", "requested"), event("GET /api/x", "succeeded"), event("POST /api/x", "requested"), event("POST /api/x", "refused")]),
  file(B, [event("DELETE /api/x/:id", "requested")]),
);
const row = (raw: RawRun, route: string) => buildRouteExecution(raw, [A, B], SHA).routes.find((r) => r.route === route)!;

test("a route is executed only when its handler ran; stopped and unasked routes are kept apart", () => {
  const doc = buildRouteExecution(usual(), [A, B], SHA);
  assert.deepEqual(doc.summary, { routes: 4, succeeded: 1, onlyRefusedOrFailed: 1, stoppedBeforeHandler: 1, neverRequested: 1 });
  assert.equal(doc.complete, true);
  assert.deepEqual(validateRouteExecution(doc), []);
  assert.deepEqual(row(usual(), "GET /api/x").succeeded, [A]);
});

test("repeated events do not add evidence", () => {
  const raw = usual(), again = usual();
  again.files[1].events!.push(...again.files[1].events!, ...again.files[1].events!);
  assert.equal(buildRouteExecution(again, [A, B], SHA).digest, buildRouteExecution(raw, [A, B], SHA).digest);
});

test("what ran in a failed or skipped test, in setup, or in another app is discarded and counted", () => {
  for (const [state, name] of [["failed", "t1"], ["skipped", "t1"], ["passed", null]] as const) {
    const raw = run(file(A, [event("GET /api/x", "succeeded", name)], [{ id: "t1", state }]), file(B, []));
    const doc = buildRouteExecution(raw, [A, B], SHA);
    assert.deepEqual([doc.summary.succeeded, doc.run.discardedEvents], [0, 1], `${state} ${name}`);
  }
  const other = buildRouteExecution(run(file(A, [event("GET /api/elsewhere", "succeeded")]), file(B, [])), [A, B], SHA);
  assert.deepEqual([other.run.discardedEvents, other.routes.length], [1, 4]);
});

test("a missing, empty, failed, unrecorded or untracked file makes the report partial", () => {
  const cases: [RawRun, string[], RegExp][] = [
    [run(file(A, [])), [A, B], /b\.test\.ts: not in this run/],
    [run(file(A, [], []), file(B, [])), [A, B], /a\.test\.ts: no test ran/],
    [run({ ...file(A, [], [{ id: "t1", state: "skipped" }]), ok: true }, file(B, [])), [A, B], /a\.test\.ts: no test ran/],
    [run(file(A, [], [{ id: "t1", state: "failed" }]), file(B, [])), [A, B], /a\.test\.ts: failed/],
    [run(file(A, null), file(B, [])), [A, B], /a\.test\.ts: no record/],
    [usual(), [A], /b\.test\.ts: not a tracked/],
    [{ ...usual(), unhandledErrors: 2 }, [A, B], /2 unhandled errors/],
  ];
  for (const [raw, expected, problem] of cases) {
    const doc = buildRouteExecution(raw, expected, SHA);
    assert.equal(doc.complete, false);
    assert.match(doc.problems.join("\n"), problem);
  }
});

test("a run with no inventory or tests, a repeated file or test, or an event from an unknown test is refused", () => {
  const cases: [RawRun, RegExp][] = [
    [{ ...usual(), files: usual().files.slice(1) }, /no route inventory/],
    [run(), /no test file/],
    [run(file(A, []), file(A, [])), /recorded twice/],
    [run(file(A, [], [{ id: "t1", state: "passed" }, { id: "t1", state: "passed" }])), /a test twice/],
    [run(file(A, [event("GET /api/x", "succeeded", "ghost")])), /did not run/],
    [run(file(A, [event("GET /api/x", "imagined" as any)])), /unknown event/],
  ];
  for (const [raw, message] of cases) assert.throws(() => buildRouteExecution(raw, [A, B], SHA), message);
  assert.throws(() => buildRouteExecution(usual(), [A, B], "main"), /testedSha/);
});

test("an altered report is refused, even with the summary or digest left as it was", () => {
  const cases: [(doc: any) => void, RegExp][] = [
    [(d) => { d.routes[1].succeeded = []; }, /summary/],
    [(d) => { d.summary.succeeded = 4; }, /summary/],
    [(d) => { d.routes.pop(); }, /summary/],
    [(d) => { d.routes[1].succeeded.push(A); }, /routes/],
    [(d) => { d.routes[2].succeeded = [A]; }, /never requested/],
    [(d) => { d.complete = false; }, /complete/],
    [(d) => { d.run.tests = 0; }, /run/],
    [(d) => { d.claim = "correct"; }, /claim/],
    [(d) => { d.verified = true; }, /fields/],
    [(d) => { d.testedSha = "b".repeat(40); }, /digest/],
  ];
  for (const [change, problem] of cases) {
    const doc = structuredClone(buildRouteExecution(usual(), [A, B], SHA));
    change(doc);
    assert.match(validateRouteExecution(doc).join(), problem);
  }
});

test("a report of another commit is refused when the commit is named", () => {
  const doc = buildRouteExecution(usual(), [A, B], SHA);
  assert.deepEqual(validateRouteExecution(doc, SHA), []);
  for (const other of ["b".repeat(40), SHA.slice(0, 7), ""]) assert.deepEqual(validateRouteExecution(doc, other), ["another commit"]);
});

test("the recorder credits the handler that ran, in a real app", async () => {
  const seen: string[] = [], stop = recordRoutes((route, reached) => seen.push(`${reached} ${route}`));
  try {
    const inner = new Hono(), app = new Hono();
    inner.get("/x/price", (c) => c.text("price"));
    inner.get("/x/:id", (c) => (c.req.param("id") === "none" ? c.notFound() : c.text("one")));
    app.use("*", async (c, next) => (c.req.query("out") ? c.text("no", 401) : next()));
    app.route("/api", inner);
    app.post("/api/x", async (c, next) => (c.req.query("limit") ? c.text("no", 429) : next()), (c) => c.text("made", 201));
    app.get("/api/throws", () => { throw new HTTPException(409); });
    app.get("/api/breaks", () => { throw new Error("broken"); });
    app.on(["GET", "HEAD"], "/api/file", (c) => c.text("file"));
    app.onError((error, c) => c.text("error", error instanceof HTTPException ? error.status : 500));
    const cases: [string, string, string[]][] = [
      // Both routes match this path. Only the first one answers.
      ["GET", "/api/x/price", ["requested GET /api/x/price", "succeeded GET /api/x/price"]],
      ["GET", "/api/x/7", ["requested GET /api/x/:id", "succeeded GET /api/x/:id"]],
      ["GET", "/api/x/none", ["refused GET /api/x/:id", "requested GET /api/x/:id"]],
      ["GET", "/api/x/price?out=1", ["requested GET /api/x/price"]],
      ["POST", "/api/x?limit=1", ["requested POST /api/x"]],
      ["POST", "/api/x", ["requested POST /api/x", "succeeded POST /api/x"]],
      ["GET", "/api/throws", ["refused GET /api/throws", "requested GET /api/throws"]],
      ["GET", "/api/breaks", ["failed GET /api/breaks", "requested GET /api/breaks"]],
      ["HEAD", "/api/file", ["requested HEAD /api/file", "succeeded HEAD /api/file"]],
      ["GET", "/api/absent", []],
    ];
    for (const [method, path, expected] of cases) {
      seen.length = 0;
      await app.request(path, { method });
      assert.deepEqual([...new Set(seen)].sort(), expected, `${method} ${path}`);
    }
  } finally { stop(); }
});
