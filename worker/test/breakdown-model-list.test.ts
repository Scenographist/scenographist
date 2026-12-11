/**
 * Assistance model list and runtime policy (#6, #132, #372): only listed,
 * unretired model ids on a host the runtime policy allows are dispatched, and
 * the default policy (the #372 draft of 2026-12-12) allows no hosted host.
 * Everything here uses a fake AI binding that counts calls; Workers AI is never
 * reached and no credit is spent.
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
  localRuntimePolicy,
  MANUAL_NEXT_STEP,
  overrideAssistanceModel,
  overrideRuntimePolicy,
  workersAiAllowedPolicy,
  type AssistanceModelEntry,
} from "../services/assistanceModels";
import { createCatalog, type RateCard } from "../../shared/pricing/rate-catalog";
import { canSubmit, publicQuote, quote } from "../../shared/pricing/quote";
import contract from "../../docs/contracts/capabilities.v1.json";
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
/** An approved text model on a host the policy allows: the only way the binding is reached. */
const approved = () => {
  const m = overrideAssistanceModel({ ...assistanceModel(BREAKDOWN_MODEL)!, status: "available", retiredOn: null });
  const p = overrideRuntimePolicy(workersAiAllowedPolicy);
  return () => { m(); p(); };
};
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

  it("records the configured text model as retired and the vision model as available, once a policy allows the host", () => {
    restore.push(overrideRuntimePolicy(workersAiAllowedPolicy));
    expect(assistanceModelDecision(BREAKDOWN_MODEL, "structured-text")).toMatchObject({ ok: false, reason: "model_retired" });
    expect(assistanceModelDecision(BREAKDOWN_VISION_MODEL, "vision")).toMatchObject({ ok: true });
  });

  it("refuses every hosted model under the default policy (#372 draft, 2026-12-12)", () => {
    expect(localRuntimePolicy.version).toMatch(/^local-adapter\/2 /);
    for (const m of assistanceModels)
      expect(assistanceModelDecision(m.id, m.role), m.id).toMatchObject({ ok: false, reason: "runtime_not_permitted" });
  });

  it("fails closed on an unknown id and a role mismatch", () => {
    restore.push(overrideRuntimePolicy(workersAiAllowedPolicy));
    expect(assistanceModelDecision("@cf/unknown/model", "structured-text")).toMatchObject({ ok: false, reason: "model_not_allowed" });
    expect(assistanceModelDecision(BREAKDOWN_VISION_MODEL, "structured-text")).toMatchObject({ ok: false, reason: "model_not_allowed" });
  });

  it("fails closed on a list record of unexpected shape (stub entries)", () => {
    restore.push(overrideRuntimePolicy(workersAiAllowedPolicy));
    const stub = (patch: Record<string, unknown>) => {
      const entry = { ...assistanceModel(BREAKDOWN_VISION_MODEL)!, id: `@cf/stub/${crypto.randomUUID()}`, ...patch } as unknown as AssistanceModelEntry;
      restore.push(overrideAssistanceModel(entry));
      return assistanceModelDecision(entry.id, "vision");
    };
    expect(stub({ status: "preview" })).toMatchObject({ ok: false, reason: "model_not_allowed", detail: 'unrecognised catalog status "preview"' });
    expect(stub({ status: undefined })).toMatchObject({ ok: false, reason: "model_not_allowed" });
    expect(stub({ host: "local-recipe" })).toMatchObject({ ok: false, reason: "runtime_not_permitted" });
    expect(stub({ host: undefined })).toMatchObject({ ok: false, reason: "runtime_not_permitted" });
    expect(stub({ role: "audio" })).toMatchObject({ ok: false, reason: "model_not_allowed" });
  });

  it("keeps an unknown or broken runtime configuration unavailable", () => {
    restore.push(approved());
    const cases: unknown[] = [
      { version: "unknown", allowsHost: () => "yes" },
      { version: "unknown", allowsHost: () => 1 },
      { version: "throws", allowsHost: () => { throw new Error("config unreadable"); } },
      { version: "missing" },
    ];
    for (const policy of cases) {
      const back = overrideRuntimePolicy(policy as never);
      expect(assistanceModelDecision(BREAKDOWN_MODEL, "structured-text"), JSON.stringify(policy)).toMatchObject({ ok: false, reason: "runtime_not_permitted" });
      expect(assistanceReadiness({ AI: {} }, BREAKDOWN_MODEL, "structured-text").quote).toEqual({ state: "unavailable", reason: "runtime_not_permitted" });
      back();
    }
  });
});

describe("dispatch guard", () => {
  it("makes zero model calls with a configured binding under the default policy, even for an available model", async () => {
    restore.push(overrideAssistanceModel({ ...assistanceModel(BREAKDOWN_MODEL)!, status: "available", retiredOn: null }));
    const { calls, target } = counting();
    for (const run of [{ model: BREAKDOWN_MODEL, images: [] }, { model: BREAKDOWN_VISION_MODEL, images: ["data:image/png;base64,x"] }])
      await expect(defaultBreakdownModel(target as unknown as Env, fixture, run))
        .rejects.toMatchObject({ status: 503, details: { capability: "analysis.breakdown", reason: "runtime_not_permitted" } });
    expect(calls).toHaveLength(0);
  });

  it("never calls the binding with a retired, unknown or role-mismatched id", async () => {
    restore.push(overrideRuntimePolicy(workersAiAllowedPolicy));
    const { calls, target } = counting();
    await expect(defaultBreakdownModel(target as unknown as Env, fixture, { model: BREAKDOWN_MODEL, images: [] }))
      .rejects.toMatchObject({ status: 503, details: { capability: "analysis.breakdown", reason: "model_retired" } });
    await expect(defaultBreakdownModel(target as unknown as Env, fixture, { model: "@cf/unknown/model", images: ["data:image/png;base64,x"] }))
      .rejects.toMatchObject({ details: { reason: "model_not_allowed" } });
    expect(calls).toHaveLength(0);
  });

  it("dispatches only once the list records the model as available and a policy allows its host", async () => {
    restore.push(approved());
    const { calls, target } = counting();
    expect(await defaultBreakdownModel(target as unknown as Env, fixture, { model: BREAKDOWN_MODEL, images: [] })).toEqual(cases[0].response);
    expect(calls).toHaveLength(1);
    expect(calls[0][0]).toBe(BREAKDOWN_MODEL);
  });

  it("ends every refusal with the same manual next step, naming no setting", async () => {
    const { target } = counting();
    const messages: string[] = [];
    const record = async () => {
      try { await defaultBreakdownModel(target as unknown as Env, fixture, { model: BREAKDOWN_MODEL, images: [] }); }
      catch (e) { messages.push((e as Error).message); }
    };
    await record(); // runtime_not_permitted
    restore.push(overrideRuntimePolicy(workersAiAllowedPolicy));
    await record(); // model_retired
    expect(messages).toEqual([
      `Brief breakdown does not run a hosted model here; no run was started. ${MANUAL_NEXT_STEP}`,
      `Brief breakdown's model has been retired; no run was started. ${MANUAL_NEXT_STEP}`,
    ]);
    for (const m of messages) expect(m).not.toMatch(/AI\b|binding|@cf\//);
  });
});

describe("routes and capabilities", () => {
  let user: TestUser, projectId: string;
  const count = async () => (await env.DB.prepare("SELECT COUNT(*) AS n FROM breakdowns").first<{ n: number }>())!.n;
  async function call(target: typeof env, path: string, init: RequestInit = {}, via = app) {
    const headers = new Headers(init.headers);
    headers.set("Cookie", user.cookie);
    headers.set("cf-connecting-ip", `203.0.113.10-${crypto.randomUUID()}`);
    return via.fetch(new Request(`https://example.com${path}`, { ...init, headers }), target);
  }
  beforeEach(async () => {
    await resetDatabase();
    user = await registerUser("model-list@example.test");
    const p = await requestAs(user, "/api/projects", json("POST", { title: "Opera", category: "stage-design", chatType: "concept" }));
    projectId = ((await p.json()) as { id: string }).id;
  });

  it("refuses hosted inference before storing, quoting or dispatching a run, with the capability's reason", async () => {
    const { calls, target } = counting();
    const res = await call(target, "/api/breakdowns", json("POST", { projectId, brief, discipline: "stage" }));
    expect(res.status).toBe(503);
    const body = (await res.json()) as { error: string; details: unknown };
    expect(body.error).toBe(`Brief breakdown does not run a hosted model here; no run was started. ${MANUAL_NEXT_STEP}`);
    expect(body.details).toEqual({ capability: "analysis.breakdown", reason: "runtime_not_permitted" });
    expect(await count()).toBe(0);
    expect(calls).toHaveLength(0);
    const caps = evaluateCapabilities(target as unknown as Env).capabilities;
    expect(caps.find((c) => c.id === "analysis.breakdown")).toMatchObject({
      state: "disabled", reason: "runtime_not_permitted", message: "Brief breakdown does not run here. You can still write it by hand.",
    });
  });

  it("refuses a retired model the same way when a policy allows the host", async () => {
    restore.push(overrideRuntimePolicy(workersAiAllowedPolicy));
    const { calls, target } = counting();
    const res = await call(target, "/api/breakdowns", json("POST", { projectId, brief, discipline: "stage" }));
    expect(res.status).toBe(503);
    const body = (await res.json()) as { error: string; details: unknown };
    expect(body.error).toBe(`Brief breakdown's model has been retired; no run was started. ${MANUAL_NEXT_STEP}`);
    expect(body.details).toEqual({ capability: "analysis.breakdown", reason: "model_retired" });
    expect(await count()).toBe(0);
    expect(calls).toHaveLength(0);
  });

  it("refuses a model retired while a prepared request is in flight, without calling the binding", async () => {
    const stop = approved();
    const { calls, target } = counting();
    // The route's check passes; the catalog then records the retirement before dispatch.
    const retiringApp = createApp(async (e, b, run) => { stop(); restore.push(overrideRuntimePolicy(workersAiAllowedPolicy)); return defaultBreakdownModel(e, b, run); });
    const res = await call(target, "/api/breakdowns", json("POST", { projectId, brief, discipline: "stage" }), retiringApp);
    expect(res.status).toBe(503);
    const body = (await res.json()) as { error: string; details: { breakdownId: string; capability: string; reason: string } };
    expect(body.error).toBe(`Brief breakdown's model has been retired; no run was started. ${MANUAL_NEXT_STEP}`);
    expect(body.details).toMatchObject({ capability: "analysis.breakdown", reason: "model_retired" });
    expect(calls).toHaveLength(0);
    const row = await env.DB.prepare("SELECT status, error, rows FROM breakdowns WHERE id=?").bind(body.details.breakdownId).first<{ status: string; error: string; rows: string }>();
    expect(row).toMatchObject({ status: "failed", error: body.error });
    expect(JSON.parse(row!.rows)).toEqual([]);
  });

  it("keeps an absent binding apart from a model refusal", async () => {
    const withoutAI = { ...env, AI: undefined } as unknown as typeof env;
    const res = await call(withoutAI, "/api/breakdowns", json("POST", { projectId, brief, discipline: "stage" }));
    expect(((await res.json()) as { details: unknown }).details).toEqual({ capability: "analysis.breakdown", reason: "binding_missing" });
    expect(evaluateCapabilities(withoutAI as unknown as Env).capabilities.find((c) => c.id === "analysis.breakdown"))
      .toMatchObject({ state: "unconfigured", reason: "binding_missing" });
    expect(assistanceReadiness(withoutAI, BREAKDOWN_MODEL, "structured-text")).toMatchObject({
      binding: "absent", model: { ok: false, reason: "runtime_not_permitted" }, quote: { state: "unavailable", reason: "runtime_not_permitted" },
    });
  });

  it("refuses the retry of a failed run once the policy no longer allows its host, leaving the run unchanged", async () => {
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
    expect(((await retry.json()) as { details: unknown }).details).toEqual({ capability: "analysis.breakdown", reason: "runtime_not_permitted" });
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

describe("public status and quotes", () => {
  it("exposes the same reason and fixed message as the committed capability contract in every environment", () => {
    for (const [name, inv] of Object.entries(contract.environments) as [string, { capabilities: { id: string; state: string; reason: string; message: string }[] }][]) {
      const row = inv.capabilities.find((c) => c.id === "analysis.breakdown")!;
      expect(["runtime_not_permitted", "binding_missing", "setting_missing"], name).toContain(row.reason);
      if (row.reason === "runtime_not_permitted") {
        expect(row).toMatchObject({ state: "disabled", message: "Brief breakdown does not run here. You can still write it by hand." });
        expect(assistanceModelDecision(BREAKDOWN_MODEL, "structured-text")).toMatchObject({ reason: row.reason });
      }
    }
  });

  it("keeps the quote unavailable, never free, when the rate catalog has no rate for the model (fake cards)", () => {
    const card = (entries: RateCard["entries"]): RateCard => ({
      version: "fake-2026-12-12", kind: "fixture", effectiveFrom: "2026-01-01T00:00:00Z", currency: "USD",
      source: { url: "https://example.invalid/rates", docsSource: "fixture", retrievedAt: "2026-12-12T00:00:00Z", sha256: "0".repeat(64) },
      freeNeuronsPerDay: 0, entries,
    });
    const ask = (c: RateCard, model: string) => publicQuote(quote(createCatalog([c]), {
      rateVersion: c.version, allowFixtures: true, balanceCredits: 100, conversionVersion: "none",
      lines: [{ model, unit: "input-token", quantity: 1000, basis: "estimated" }],
    }));
    // A card that prices another model only, and a card with the model but not the unit.
    const other = ask(card([{ model: "@cf/example/other", hosting: "cloudflare-workers-ai", unit: "input-token", per: 1_000_000, currency: "USD", cost: "0.10" }]), BREAKDOWN_VISION_MODEL);
    const unit = ask(card([{ model: BREAKDOWN_VISION_MODEL, hosting: "cloudflare-workers-ai", unit: "output-token", per: 1_000_000, currency: "USD", cost: "0.555" }]), BREAKDOWN_VISION_MODEL);
    expect(other).toMatchObject({ status: "unavailable", reason: "unknown-model" });
    expect(unit).toMatchObject({ status: "unavailable", reason: "unknown-unit" });
    for (const q of [other, unit]) expect(canSubmit(q)).toMatchObject({ ok: false, reason: "unavailable" });
    // The breakdown readiness never shows a quote for a refused model, whatever a catalog says.
    expect(assistanceReadiness({ AI: {} }, BREAKDOWN_VISION_MODEL, "vision").quote).toEqual({ state: "unavailable", reason: "runtime_not_permitted" });
  });
});
