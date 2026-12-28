/** Calls to a first-party model (#1169, #1170). Every answer here is scripted; no model runs. */
import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import contractText from "../../docs/contracts/model-service.v1.json?raw";
import casesText from "../../docs/contracts/model-service-cases.v1.json?raw";
import { createApp } from "../index";
import {
  MODEL_CASES_SHA256,
  MODEL_CONTRACT_SHA256,
  MODEL_HEADERS,
  modelRequestSchema,
  modelSignatureMatches,
  readModelRequest,
  readModelResponse,
  signModelMessage,
  type ModelRequest,
  type ModelResponse,
} from "../services/modelContract";
import { callSceneTool, type FrozenScene } from "../services/modelSceneTools";
import { firstPartyBreakdownModel, firstPartyCommandModel, type ModelService } from "../services/modelService";
import { MODEL_INPUT_BYTES } from "../services/model-input";
import type { PlanRow } from "../services/sceneCommands";
import { sha256Hex } from "../../shared/export/take-publication";
import type { Breakdown } from "../../shared/breakdown";
import type { Scene } from "../../shared/scene";
import { json, registerUser, resetDatabase, type TestUser } from "./helpers";
import { createScene, edit, getScene, primitive } from "./scene-fixtures";

type Change = { path: string; value?: unknown; remove?: boolean };
type Case = { name: string; changes: Change[]; code: string | null };
const cases = JSON.parse(casesText) as {
  request: { text: string; sha256: string; cases: Case[] };
  response: { text: string; cases: Case[] };
  tools: { cases: { tool: ModelRequest["tools"][number]; input: unknown; result: string | null }[] };
  signature: { keyHex: string; path: string; keyId: string; timestampMs: string; nonce: string; body: string; request: string; response: string };
};
const apply = (text: string, changes: Change[]) => {
  const doc = JSON.parse(text);
  for (const { path, value, remove } of changes) {
    const keys = path.slice(1).split("/");
    const last = keys.pop()!;
    const at = keys.reduce((o, k) => o[k], doc);
    if (remove) delete at[last];
    else at[last] = value;
  }
  return doc;
};

describe("the contract shared with the model repository", () => {
  it("is the pinned document with the pinned cases", async () => {
    expect(await sha256Hex(contractText)).toBe(MODEL_CONTRACT_SHA256);
    expect(await sha256Hex(casesText)).toBe(MODEL_CASES_SHA256);
    expect(await sha256Hex(cases.request.text)).toBe(cases.request.sha256);
  });
  it.each(cases.request.cases)("request: $name", async ({ changes, code }) => {
    expect(await readModelRequest(apply(cases.request.text, changes))).toBe(code);
  });
  it.each(cases.response.cases)("response: $name", async ({ changes, code }) => {
    const request = modelRequestSchema.parse(JSON.parse(cases.request.text));
    expect((await readModelResponse(apply(cases.response.text, changes), request, cases.request.text)).problem).toBe(code);
  });
  it.each(cases.tools.cases)("answers $tool the same way", ({ tool, input, result }) => {
    const scene = JSON.parse(JSON.parse(cases.request.text).context[1].text) as FrozenScene;
    expect(callSceneTool(scene, tool, input)).toBe(result);
  });
  it("signs the same way, and each signature fits one direction, path and body", async () => {
    const s = cases.signature;
    const key = Uint8Array.from(s.keyHex.match(/../g)!, (h) => parseInt(h, 16));
    expect(await signModelMessage(key, "request", s.path, s, s.body)).toBe(s.request);
    expect(await signModelMessage(key, "response", s.path, s, s.body)).toBe(s.response);
    expect(await modelSignatureMatches(key, "request", s.path, s, s.body, s.request)).toBe(true);
    expect(await modelSignatureMatches(key, "response", s.path, s, s.body, s.request)).toBe(false);
    expect(await modelSignatureMatches(key, "request", "/v1/cancellations", s, s.body, s.request)).toBe(false);
    expect(await modelSignatureMatches(key, "request", s.path, s, "{ }", s.request)).toBe(false);
    await expect(signModelMessage(new Uint8Array(31), "request", s.path, s, "")).rejects.toThrow("32 bytes");
  });
});

const KEY = new Uint8Array(32).fill(7);
const model = { id: "fixture-planner", revision: "a".repeat(64) };
let answer: string;
let change: (r: ModelResponse) => unknown;
let raw: ((r: Request) => Promise<Response>) | null;
let requests: ModelRequest[];
let cancelled: string[];

/** Stands in for the service: checks what it is sent, then says what the test scripted. */
const service: ModelService = {
  keyId: "k1",
  key: KEY,
  model,
  accepts: "fixture",
  budget: { maxInputTokens: 100_000, maxOutputTokens: 2048, maxWallMs: 5000, maxMemoryBytes: 2 ** 30 },
  async fetch(request) {
    const path = new URL(request.url).pathname;
    const body = await request.clone().text();
    const h = (n: string) => request.headers.get(n)!;
    const e = { keyId: h(MODEL_HEADERS.keyId), timestampMs: h(MODEL_HEADERS.timestampMs), nonce: h(MODEL_HEADERS.nonce) };
    expect(await modelSignatureMatches(KEY, "request", path, e, body, h(MODEL_HEADERS.signature))).toBe(true);
    if (path === "/v1/cancellations") {
      cancelled.push(JSON.parse(body).cancellationId);
      return new Response("{}");
    }
    const sent = JSON.parse(body);
    expect(await readModelRequest(sent)).toBeNull();
    requests.push(sent);
    if (raw) return raw(request);
    const response: ModelResponse = {
      contract: "scenographist.model-service/v1", kind: "response", requestId: sent.requestId, requestSha256: await sha256Hex(body),
      status: "completed", output: { text: answer, sha256: await sha256Hex(answer) }, error: null, model,
      usage: { inputTokens: 10, outputTokens: 5, wallMs: 1, toolCalls: 0 },
      evidence: { kind: "fixture", runtime: { name: "fixture-runtime", version: "1" }, profileSha256: "b".repeat(64), contextSha256: sent.context.map((c: { sha256: string }) => c.sha256), tools: [] },
    };
    const text = JSON.stringify(change(response));
    return new Response(text, { headers: { [MODEL_HEADERS.signature]: await signModelMessage(KEY, "response", path, e, text) } });
  },
};

let user: TestUser, scene: Scene;
const lower = { tool: "move", input: { id: "truss", position: { x: 0, y: 7.5, z: 0 } } };
beforeEach(async () => {
  answer = JSON.stringify({ calls: [lower] });
  change = (r) => r;
  raw = null;
  requests = [];
  cancelled = [];
});

describe("the command rail with a first-party model", () => {
  const propose = async (given: Partial<ModelService> = {}, signal?: AbortSignal) => {
    const app = createApp(undefined, {}, firstPartyCommandModel({ ...service, ...given }));
    // Fixed rules read simple changes first, so the model is asked for one that they do not read.
    const init = json("POST", { instruction: "Bring the ring truss to where the riggers can reach it", mentions: ["truss"] });
    const headers = new Headers(init.headers);
    headers.set("Cookie", user.cookie);
    const res = await app.fetch(new Request(`https://example.com/api/scenes/${scene.id}/commands/propose`, { ...init, headers, signal }), env);
    return { status: res.status, body: (await res.json()) as { rows: PlanRow[]; error?: string } };
  };
  beforeEach(async () => {
    await resetDatabase();
    user = await registerUser("model@example.test");
    scene = await createScene(user);
    expect((await edit(user, scene.id, [{ type: "add", object: primitive("platform", "truss", { name: "Ring truss", position: { x: 0, y: 9, z: 0 }, size: { width: 6, depth: 6, height: 0.4 } }) }])).status).toBe(200);
    scene = await getScene(user, scene.id);
  });

  it("is not asked for a simple change, which fixed rules read", async () => {
    const init = json("POST", { instruction: "lower the ring truss by 1.5 m" });
    const headers = new Headers(init.headers);
    headers.set("Cookie", user.cookie);
    const res = await createApp(undefined, {}, firstPartyCommandModel(service)).fetch(new Request(`https://example.com/api/scenes/${scene.id}/commands/propose`, { ...init, headers }), env);
    expect(await res.json()).toMatchObject({ reader: "rules", rows: [{ kind: "operation", objectId: "truss" }] });
    expect(requests).toHaveLength(0);
  });

  it("returns a checked plan and changes nothing", async () => {
    const { status, body } = await propose();
    expect(status).toBe(200);
    expect(body.rows).toMatchObject([{ kind: "operation", objectId: "truss", credits: 0 }]);
    expect((await getScene(user, scene.id)).revision).toBe(scene.revision);
    const [sent] = requests;
    expect(sent.scene).toMatchObject({ sceneId: scene.id, baseRevision: scene.revision });
    expect(sent.tools).toHaveLength(4);
    expect(sent.caller).toEqual({ accountId: expect.any(String), projectId: scene.projectId, sessionId: null });
    expect(sent.context.find((c) => c.ref === "instruction")?.text).toBe("Bring the ring truss to where the riggers can reach it");
    expect(JSON.parse(sent.context.find((c) => c.ref === "scene-tools")!.text).mentions).toEqual(["truss"]);
  });

  it("the plan is checked against the scene, whatever the model claims", async () => {
    answer = JSON.stringify({ calls: [{ tool: "move", input: { id: "truss", position: { x: 0, y: 900, z: 0 } } }, { tool: "move", input: { id: "gone", position: { x: 0, y: 1, z: 0 } } }] });
    expect((await propose()).body.rows.map((r) => r.kind)).toEqual(["blocked", "blocked"]);
  });

  it("shows an object of a large scene in full before it may be changed, within the byte limit", async () => {
    const riser = (i: number) => primitive("platform", `riser-${`${i}`.padStart(40, "0")}`, { name: `Riser ${i}`, position: { x: 1 + (i % 25) / 3, y: 2, z: -3 + Math.floor(i / 25) / 3 }, size: { width: 0.1, depth: 0.1, height: 0.1 } });
    for (let from = 0; from < 300; from += 100)
      expect((await edit(user, scene.id, Array.from({ length: 100 }, (_, i) => ({ type: "add" as const, object: riser(from + i) })))).status).toBe(200);
    scene = await getScene(user, scene.id);
    const target = riser(7).id;
    const guess = JSON.stringify({ calls: [{ tool: "move", input: { id: target, position: { x: 0, y: 1, z: 5 } } }] });
    for (const first of [guess, JSON.stringify({ calls: [], read: [target] })]) {
      requests = [];
      answer = first;
      change = (r) => ((answer = guess), r); // for the second look
      expect(await propose()).toMatchObject({ status: 200, body: { rows: [{ kind: "operation", objectId: target }] } });
      const shown = requests.map((r) => JSON.parse(r.context.find((c) => c.kind === "scene")!.text) as FrozenScene);
      expect(shown.map((s) => s.objects.map((o) => o.id).sort())).toEqual([["truss"], [target, "truss"].sort()]);
      for (const r of requests) {
        expect(r.scene).toMatchObject({ sceneId: scene.id, baseRevision: scene.revision });
        expect(r.caller.projectId).toBe(scene.projectId);
        // Questions about the scene would be answered from the part that was sent.
        expect([r.tools, r.budget.maxToolCalls]).toEqual([[], 0]);
        const texts = [...r.context.map((c) => c.text), r.output.schemaText];
        expect(texts.reduce((sum, t) => sum + new TextEncoder().encode(t).byteLength, 0)).toBeLessThanOrEqual(MODEL_INPUT_BYTES);
      }
    }
  });

  it("accepts a receipt that the scene confirms, and refuses one that it does not", async () => {
    const { bounds, objects } = scene;
    const receipt = async (scene: FrozenScene) => ({ tool: "scene.object" as const, inputText: '{"id":"truss"}', resultSha256: await sha256Hex(callSceneTool(scene, "scene.object", { id: "truss" })!) });
    const using = (r: Awaited<ReturnType<typeof receipt>>) => (change = (x) => ({ ...x, usage: { ...x.usage, toolCalls: 1 }, evidence: { ...x.evidence, tools: [r] } }));
    using(await receipt({ bounds, objects }));
    expect((await propose()).status).toBe(200);
    using(await receipt({ bounds, objects: objects.map((o) => ({ ...o, locked: !o.locked })) }));
    expect((await propose()).status).toBe(502);
  });

  it("refuses an answer that is not JSON, not signed, for something else, or from a fixture", async () => {
    answer = "Done, I moved it.";
    expect((await propose()).status).toBe(502);
    answer = JSON.stringify({ calls: "all" });
    expect((await propose()).status).toBe(503);
    answer = JSON.stringify({ calls: [lower] });
    change = (r) => ({ ...r, requestId: crypto.randomUUID() });
    expect((await propose()).status).toBe(502);
    change = (r) => ({ ...r, model: { ...model, revision: "c".repeat(64) } });
    expect((await propose()).status).toBe(502);
    change = (r) => r;
    expect((await propose({ accepts: "model" })).status).toBe(502);
    raw = async () => new Response("{}");
    expect((await propose()).status).toBe(502);
    raw = async () => new Response("x".repeat(2 * 1024 * 1024 + 1));
    expect((await propose()).status).toBe(502);
  });

  it("says unavailable when the service is down, busy, elsewhere or refuses", async () => {
    for (const status of [401, 409, 500, 503]) {
      raw = async () => new Response("secret detail", { status });
      const { status: got, body } = await propose();
      expect(got).toBe(503);
      expect(JSON.stringify(body)).not.toContain("secret");
    }
    raw = async () => new Response(null, { status: 302, headers: { location: "https://elsewhere.example" } });
    expect((await propose()).status).toBe(503);
    raw = async () => { throw new Error("no route"); };
    expect((await propose()).status).toBe(503);
    raw = null;
    change = (r) => ({ ...r, status: "refused", output: null, error: { code: "MODEL_NOT_SERVED", message: "" } });
    expect((await propose()).status).toBe(503);
  });

  it("stops the run when the person leaves, and spends nothing", async () => {
    const ledger = () => env.DB.prepare("SELECT COUNT(*) n FROM workspace_credit_reservations").first<{ n: number }>();
    const before = await ledger();
    const gone = new AbortController();
    let aborted = false;
    raw = (request) => new Promise((_, reject) => {
      request.signal.addEventListener("abort", () => { aborted = true; reject(new Error("closed")); });
      gone.abort();
    });
    expect((await propose({}, gone.signal)).status).toBe(503);
    expect(aborted).toBe(true);
    expect(cancelled).toEqual([requests[0].cancellationId]);
    expect(await ledger()).toEqual(before);
    expect((await getScene(user, scene.id)).revision).toBe(scene.revision);
  });

  it("gives up after its time budget", async () => {
    raw = (request) => new Promise((_, reject) => request.signal.addEventListener("abort", () => reject(new Error("late"))));
    expect((await propose({ budget: { ...service.budget, maxWallMs: 50 } })).status).toBe(503);
    expect(cancelled).toHaveLength(1);
  });

  it("is not what the product uses by default", async () => {
    const run = vi.fn();
    const init = json("POST", { instruction: "Bring the ring truss to where the riggers can reach it" });
    const headers = new Headers(init.headers);
    headers.set("Cookie", user.cookie);
    const res = await createApp().fetch(new Request(`https://example.com/api/scenes/${scene.id}/commands/propose`, { ...init, headers }), { ...env, AI: { run } } as unknown as typeof env);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ reader: "rules", reason: "not-read", rows: [] });
    expect(run).not.toHaveBeenCalled();
    expect(requests).toHaveLength(0);
  });
});

describe("the brief breakdown with a first-party model", () => {
  const breakdown = { projectId: "project-1", brief: "A bench under a truss", discipline: "stage", fixedDimensions: null } as unknown as Breakdown;
  const run = { model: "unused", images: [], accountId: "user-1" };
  it("returns rows, keeps the brief as data, and asks no scene questions", async () => {
    const rows = { header: { period: "", mood: "", palette: [], performerCount: 0 }, rows: [], missing: ["a place"] };
    answer = JSON.stringify(rows);
    expect(await firstPartyBreakdownModel(service)(env, breakdown, run)).toEqual(rows);
    expect(requests[0]).toMatchObject({ scene: null, tools: [], caller: { accountId: "user-1", projectId: "project-1" }, budget: { maxToolCalls: 0 } });
    expect(requests[0].context.find((c) => c.kind === "instruction")!.text).not.toContain("bench");
  });
  it("refuses malformed output, pictures it cannot read, and a run without an owner", async () => {
    const ask = firstPartyBreakdownModel(service);
    answer = "{";
    await expect(ask(env, breakdown, run)).rejects.toMatchObject({ status: 502 });
    requests = [];
    await expect(ask(env, breakdown, { ...run, images: ["data:image/png;base64,x"] })).rejects.toMatchObject({ status: 503 });
    await expect(ask(env, breakdown, { ...run, accountId: undefined })).rejects.toMatchObject({ status: 503 });
    expect(requests).toHaveLength(0);
  });
});
