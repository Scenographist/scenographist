/**
 * Breakdown on a deployment without the AI binding (#6). Named environments
 * omit AI until the owner approves one. Create and retry must refuse before a
 * run is stored or quoted, with the reason GET /api/capabilities reports, and
 * a provider error with the binding present still records a failed run.
 * No model is injected here and Workers AI is never reached: the test setup's
 * stub throws, and the binding-less env has no AI at all.
 */
import { env } from "cloudflare:test";
import { beforeEach, expect, it } from "vitest";
import { createApp } from "../index";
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

beforeEach(async () => {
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
