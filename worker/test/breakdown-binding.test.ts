/**
 * Breakdown on a deployment without the AI binding (#6). Named environments
 * omit AI until the owner approves one. Create and retry must refuse before a
 * run is stored or quoted, with the reason GET /api/capabilities reports, and
 * a provider error with the binding present still records a failed run.
 * No model is injected here and Workers AI is never reached: the test setup's
 * stub throws, and the binding-less env has no AI at all.
 */
import { env } from "cloudflare:test";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createApp } from "../index";
import { assistanceModel, overrideAssistanceModel, overrideRuntimePolicy, workersAiAllowedPolicy } from "../services/assistanceModels";
import { BREAKDOWN_MODEL } from "../services/breakdown";
import { registerUser, requestAs, json, resetDatabase, type TestUser } from "./helpers";

const app = createApp();
const withoutAI = { ...env, AI: undefined } as unknown as typeof env;
const brief =
  "INT. ORBITAL OPERA HOUSE, NIGHT. A circular stage under a floating ring truss. Stepped platforms rise toward a proscenium of brushed steel.";
let user: TestUser, projectId: string;
async function call(target: typeof env, path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set("Cookie", user.cookie);
  headers.set("cf-connecting-ip", `203.0.113.9-${crypto.randomUUID()}`);
  return app.fetch(new Request(`https://example.com${path}`, { ...init, headers }), target);
}
const count = async () =>
  (await env.DB.prepare("SELECT COUNT(*) AS n FROM breakdowns").first<{ n: number }>())!.n;

// These cases are about the binding, not the model list: stand in an approved
// text model and a policy that allows its host, so neither refuses first. The
// policy and retired-model refusals are covered by breakdown-model-list.test.ts.
let restoreModel: () => void;
afterEach(() => restoreModel());
beforeEach(async () => {
  const model = overrideAssistanceModel({ ...assistanceModel(BREAKDOWN_MODEL)!, status: "available", retiredOn: null });
  const policy = overrideRuntimePolicy(workersAiAllowedPolicy);
  restoreModel = () => { model(); policy(); };
  await resetDatabase();
  user = await registerUser("binding@example.test");
  const p = await requestAs(user, "/api/projects", json("POST", { title: "Opera", category: "stage-design", chatType: "concept" }));
  projectId = ((await p.json()) as { id: string }).id;
});

it("refuses a breakdown without the AI binding before storing or quoting a run, with the capability reason", async () => {
  const caps = (await (await call(withoutAI, "/api/capabilities")).json()) as { capabilities: { id: string; state: string; reason: string }[] };
  expect(caps.capabilities.find((c) => c.id === "analysis.breakdown")).toMatchObject({ state: "unconfigured", reason: "binding_missing" });

  const res = await call(withoutAI, "/api/breakdowns", json("POST", { projectId, brief, discipline: "stage" }));
  expect(res.status).toBe(503);
  const body = (await res.json()) as { error: string; details: Record<string, unknown> };
  expect(body.error).toBe("Brief breakdown is not configured on this deployment; no run was started");
  expect(body.details).toEqual({ capability: "analysis.breakdown", reason: "binding_missing" });
  expect(await count()).toBe(0);
});

it("records a provider error as a failed run when the binding is present, and refuses its retry once the binding is gone", async () => {
  // The binding exists but the provider call fails (for example a quota or a disabled model).
  const created = await call(env, "/api/breakdowns", json("POST", { projectId, brief, discipline: "stage" }));
  expect(created.status).toBe(503);
  const failure = (await created.json()) as { error: string; details: { breakdownId: string } };
  expect(failure.error).toBe("Breakdown model is unavailable; retry the brief");
  const id = failure.details.breakdownId;
  const before = await (await call(env, `/api/breakdowns/${id}`)).json() as { status: string; quotedCredits: number; updatedAt: string };
  expect(before).toMatchObject({ status: "failed", quotedCredits: 1 });

  const retry = await call(withoutAI, `/api/breakdowns/${id}/retry`, json("POST", {}));
  expect(retry.status).toBe(503);
  expect(((await retry.json()) as { details: unknown }).details).toEqual({ capability: "analysis.breakdown", reason: "binding_missing" });
  // Not claimed, re-quoted or re-run: the failed run is exactly as it was.
  const after = await (await call(env, `/api/breakdowns/${id}`)).json() as { status: string; updatedAt: string; error: string };
  expect(after).toMatchObject({ status: "failed", updatedAt: before.updatedAt, error: failure.error });
  expect(await count()).toBe(1);
});

it("tells a validation refusal apart from a missing binding, and an empty or blank brief never reaches the provider", async () => {
  let calls = 0;
  const counting = { ...env, AI: { run: async () => { calls++; throw new Error("provider call"); } } } as unknown as typeof env;
  // Empty brief: a 400 validation refusal on either deployment, before any binding check, with no capability reason and no row.
  for (const target of [counting, withoutAI]) {
    const res = await call(target, "/api/breakdowns", json("POST", { projectId, brief: "", discipline: "stage" }));
    expect(res.status).toBe(400);
    const body = (await res.json()) as { details?: { reason?: string; breakdownId?: string } };
    expect(body.details?.reason).toBeUndefined();
    expect(body.details?.breakdownId).toBeUndefined();
  }
  expect(await count()).toBe(0);
  // Blank brief without a binding: the deployment refusal, still no row.
  const blankNoBinding = await call(withoutAI, "/api/breakdowns", json("POST", { projectId, brief: "   \n\t ", discipline: "stage" }));
  expect(blankNoBinding.status).toBe(503);
  expect(((await blankNoBinding.json()) as { details: unknown }).details).toEqual({ capability: "analysis.breakdown", reason: "binding_missing" });
  expect(await count()).toBe(0);
  // Blank brief with a binding: the firm 422 structure refusal is recorded as a failed run, and its
  // retry refuses the same way; the provider is never called for either.
  const blank = await call(counting, "/api/breakdowns", json("POST", { projectId, brief: "   \n\t ", discipline: "stage" }));
  expect(blank.status).toBe(422);
  const refused = (await blank.json()) as { error: string; details: { breakdownId: string } };
  expect(refused.error).toBe("Too short to break down: 0 words, and at least 12 are needed. Add a place and the objects or spatial details.");
  const retry = await call(counting, `/api/breakdowns/${refused.details.breakdownId}/retry`, json("POST", {}));
  expect(retry.status).toBe(422);
  expect(((await (await call(counting, `/api/breakdowns/${refused.details.breakdownId}`)).json()) as { status: string }).status).toBe("failed");
  expect(calls).toBe(0);
  expect(await count()).toBe(1);
});
