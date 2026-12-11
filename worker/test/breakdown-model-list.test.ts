/**
 * Assistance model list (#6, #132): only listed, unretired, policy-allowed
 * Workers AI model ids are dispatched. Everything here uses a fake AI binding
 * that counts calls; Workers AI is never reached and no credit is spent.
 */
import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import breakdownSource from "../services/breakdown.ts?raw";
import { createApp } from "../index";
import {
  ASSISTANCE_MODEL_LIST_VERSION,
  assistanceModel,
  assistanceModelDecision,
  assistanceModels,
  assistanceReadiness,
  overrideAssistanceModel,
  overrideRuntimePolicy,
} from "../services/assistanceModels";
import { BREAKDOWN_MODEL, BREAKDOWN_VISION_MODEL, defaultBreakdownModel } from "../services/breakdown";
import { evaluateCapabilities } from "../services/capabilities";
import type { Env } from "../env";
import type { Breakdown } from "../../shared/breakdown";
import cases from "../../evals/breakdown/cases.json";
import { registerUser, requestAs, json, resetDatabase, type TestUser } from "./helpers";

const app = createApp();
const brief =
  "INT. ORBITAL OPERA HOUSE, NIGHT. A circular stage under a floating ring truss. Stepped platforms rise toward a proscenium of brushed steel.";
const fixture: Breakdown = {
  id: "fixture", projectId: "fixture", sceneId: null, brief: cases[0].brief, discipline: "stage",
  fixedDimensions: cases[0].fixedDimensions, referenceKeys: [], header: cases[0].response.header, rows: [],
  status: "working", modelId: BREAKDOWN_MODEL, durationMs: null, error: null, quotedCredits: 1, createdAt: "", updatedAt: "", proposal: null,
};
const counting = () => {
  const calls: unknown[][] = [];
  const target = { ...env, AI: { run: async (...args: unknown[]) => { calls.push(args); return { response: JSON.stringify(cases[0].response) }; } } } as unknown as typeof env;
  return { calls, target };
};
const approved = () => overrideAssistanceModel({ ...assistanceModel(BREAKDOWN_MODEL)!, status: "available", retiredOn: null });
let restore: (() => void)[] = [];
afterEach(() => { restore.forEach((r) => r()); restore = []; });

describe("the versioned list", () => {
  it("is versioned and every entry carries dated catalog evidence from official pages", () => {
    expect(ASSISTANCE_MODEL_LIST_VERSION).toMatch(/^\d{4}-\d{2}-\d{2}\.\d+$/);
    for (const m of assistanceModels) {
      expect(m.evidence.checkedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(m.evidence.sources.length).toBeGreaterThan(0);
      for (const s of m.evidence.sources) expect(s).toMatch(/^https:\/\/developers\.cloudflare\.com\//);
      expect(m.status === "retired").toBe(m.retiredOn !== null);
    }
  });

  it("lists every Workers AI model id the breakdown can send to the binding", () => {
    // Static scan, so a new model constant cannot bypass the list.
    const ids = [...breakdownSource.matchAll(/"(@cf\/[^"]+)"/g)].map((m) => m[1]);
    expect(ids.sort()).toEqual([BREAKDOWN_MODEL, BREAKDOWN_VISION_MODEL].sort());
    for (const id of ids) expect(assistanceModel(id), id).toBeDefined();
  });

  it("records the configured text model as retired and the vision model as available", () => {
    expect(assistanceModelDecision(BREAKDOWN_MODEL, "structured-text")).toMatchObject({ ok: false, reason: "model_retired" });
    expect(assistanceModelDecision(BREAKDOWN_VISION_MODEL, "vision")).toMatchObject({ ok: true });
  });

  it("fails closed on an unknown id, a role mismatch and a host the runtime policy denies", () => {
    expect(assistanceModelDecision("@cf/unknown/model", "structured-text")).toMatchObject({ ok: false, reason: "model_not_allowed" });
    expect(assistanceModelDecision(BREAKDOWN_VISION_MODEL, "structured-text")).toMatchObject({ ok: false, reason: "model_not_allowed" });
    restore.push(overrideRuntimePolicy({ version: "deny-all", allowsHost: () => false }));
    expect(assistanceModelDecision(BREAKDOWN_VISION_MODEL, "vision")).toMatchObject({ ok: false, reason: "model_not_allowed" });
  });
});

describe("dispatch guard", () => {
  it("never calls the binding with a retired, unknown or role-mismatched id", async () => {
    const { calls, target } = counting();
    await expect(defaultBreakdownModel(target as unknown as Env, fixture, { model: BREAKDOWN_MODEL, images: [] }))
      .rejects.toMatchObject({ status: 503, details: { capability: "analysis.breakdown", reason: "model_retired" } });
    await expect(defaultBreakdownModel(target as unknown as Env, fixture, { model: "@cf/unknown/model", images: ["data:image/png;base64,x"] }))
      .rejects.toMatchObject({ details: { reason: "model_not_allowed" } });
    restore.push(overrideRuntimePolicy({ version: "deny-all", allowsHost: () => false }));
    await expect(defaultBreakdownModel(target as unknown as Env, fixture, { model: BREAKDOWN_VISION_MODEL, images: ["data:image/png;base64,x"] }))
      .rejects.toMatchObject({ details: { reason: "model_not_allowed" } });
    expect(calls).toHaveLength(0);
  });

  it("dispatches once the list records the model as available", async () => {
    restore.push(approved());
    const { calls, target } = counting();
    expect(await defaultBreakdownModel(target as unknown as Env, fixture, { model: BREAKDOWN_MODEL, images: [] })).toEqual(cases[0].response);
    expect(calls).toHaveLength(1);
    expect(calls[0][0]).toBe(BREAKDOWN_MODEL);
  });
});

describe("routes and capabilities", () => {
  let user: TestUser, projectId: string;
  const count = async () => (await env.DB.prepare("SELECT COUNT(*) AS n FROM breakdowns").first<{ n: number }>())!.n;
  async function call(target: typeof env, path: string, init: RequestInit = {}) {
    const headers = new Headers(init.headers);
    headers.set("Cookie", user.cookie);
    headers.set("cf-connecting-ip", `203.0.113.10-${crypto.randomUUID()}`);
    return app.fetch(new Request(`https://example.com${path}`, { ...init, headers }), target);
  }
  beforeEach(async () => {
    await resetDatabase();
    user = await registerUser("model-list@example.test");
    const p = await requestAs(user, "/api/projects", json("POST", { title: "Opera", category: "stage-design", chatType: "concept" }));
    projectId = ((await p.json()) as { id: string }).id;
  });

  it("refuses a retired model before storing, quoting or dispatching a run, with the capability's reason", async () => {
    const { calls, target } = counting();
    const res = await call(target, "/api/breakdowns", json("POST", { projectId, brief, discipline: "stage" }));
    expect(res.status).toBe(503);
    const body = (await res.json()) as { error: string; details: unknown };
    expect(body.error).toBe("Brief breakdown's model has been retired; no run was started");
    expect(body.details).toEqual({ capability: "analysis.breakdown", reason: "model_retired" });
    expect(await count()).toBe(0);
    expect(calls).toHaveLength(0);
    const caps = evaluateCapabilities(target as unknown as Env).capabilities;
    expect(caps.find((c) => c.id === "analysis.breakdown")).toMatchObject({ state: "disabled", reason: "model_retired" });
  });

  it("keeps an absent binding apart from a model refusal", async () => {
    const withoutAI = { ...env, AI: undefined } as unknown as typeof env;
    const res = await call(withoutAI, "/api/breakdowns", json("POST", { projectId, brief, discipline: "stage" }));
    expect(((await res.json()) as { details: unknown }).details).toEqual({ capability: "analysis.breakdown", reason: "binding_missing" });
    expect(evaluateCapabilities(withoutAI as unknown as Env).capabilities.find((c) => c.id === "analysis.breakdown"))
      .toMatchObject({ state: "unconfigured", reason: "binding_missing" });
    expect(assistanceReadiness(withoutAI, BREAKDOWN_MODEL, "structured-text")).toMatchObject({
      binding: "absent", model: { ok: false, reason: "model_retired" }, quote: { state: "unavailable", reason: "model_retired" },
    });
  });

  it("refuses the retry of a failed run once its model is retired, leaving the run unchanged", async () => {
    const stop = approved();
    const failing = { ...env, AI: { run: async () => { throw new Error("provider down"); } } } as unknown as typeof env;
    const created = await call(failing, "/api/breakdowns", json("POST", { projectId, brief, discipline: "stage" }));
    const id = ((await created.json()) as { details: { breakdownId: string } }).details.breakdownId;
    const before = (await (await call(failing, `/api/breakdowns/${id}`)).json()) as { status: string; updatedAt: string };
    expect(before.status).toBe("failed");
    stop();
    const { calls, target } = counting();
    const retry = await call(target, `/api/breakdowns/${id}/retry`, json("POST", {}));
    expect(retry.status).toBe(503);
    expect(((await retry.json()) as { details: unknown }).details).toEqual({ capability: "analysis.breakdown", reason: "model_retired" });
    const after = (await (await call(target, `/api/breakdowns/${id}`)).json()) as { status: string; updatedAt: string };
    expect(after).toMatchObject({ status: "failed", updatedAt: before.updatedAt });
    expect(calls).toHaveLength(0);
  });

  it("reads the quote through the price table only for an allowed model", () => {
    restore.push(approved());
    expect(assistanceReadiness({ AI: {} }, BREAKDOWN_MODEL, "structured-text")).toMatchObject({
      binding: "present", model: { ok: true }, quote: { state: "known", credits: 1 },
    });
    expect(assistanceReadiness({ AI: {} }, BREAKDOWN_VISION_MODEL, "vision").quote).toEqual({ state: "known", credits: 2 });
    restore.push(overrideAssistanceModel({ ...assistanceModel(BREAKDOWN_VISION_MODEL)!, id: "@cf/example/unpriced", provider: "sam3d" }));
    expect(assistanceReadiness({ AI: {} }, "@cf/example/unpriced", "vision").quote).toEqual({ state: "unavailable", reason: "price_missing" });
  });

  it("reports an allowed model with the binding present as available", () => {
    restore.push(approved());
    expect(evaluateCapabilities({ ...env, AI: {} } as unknown as Env).capabilities.find((c) => c.id === "analysis.breakdown"))
      .toMatchObject({ state: "available", reason: "ok" });
  });
});
