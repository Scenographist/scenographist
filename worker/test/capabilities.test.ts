/**
 * #132: environment capability inventory. Synthetic settings only; the marker
 * values below exist so a test can prove no setting value reaches a response.
 */
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import app from "../index";
import contract from "../../docs/contracts/capabilities.v1.json";
import {
  CAPABILITY_CONTRACT,
  evaluateCapabilities,
  failingProviders,
  publicInventory,
  type CapabilityDetail,
  type ProviderRun,
} from "../services/capabilities";
import { overrideProvider } from "../services/providers";
import { quoteJob } from "../services/jobs";
import { assistanceModel, overrideAssistanceModel, overrideRuntimePolicy, workersAiAllowedPolicy } from "../services/assistanceModels";
import { BREAKDOWN_MODEL } from "../services/breakdown";
import { makeSuperAdmin, registerUser, request, requestAs, resetDatabase } from "./helpers";
import { buildOverview } from "../services/admin/overview";
import { createScene } from "./scene-fixtures";

const MARK = "SYNTHETIC-VALUE-MUST-NOT-LEAK";
const AT = new Date("2026-12-09T12:00:00.000Z");

/** Three deployments, each set up differently. All values are synthetic. */
const environments = {
  development: {
    ENVIRONMENT: "development",
    MESHY_API_KEY: `${MARK}-meshy`,
    TRIPO_API_KEY: `${MARK}-tripo`,
    GOOGLE_CLIENT_ID: `${MARK}-gid`,
    GOOGLE_CLIENT_SECRET: `${MARK}-gsecret`,
    STRIPE_SECRET_KEY: undefined,
    STRIPE_WEBHOOK_SECRET: undefined,
  },
  staging: {
    ENVIRONMENT: "staging",
    STRIPE_SECRET_KEY: `sk_test_${MARK}`,
    STRIPE_WEBHOOK_SECRET: `whsec_${MARK}`,
    WORLDLABS_API_KEY: `${MARK}-world`,
    MESHY_API_KEY: undefined,
  },
  production: {
    ENVIRONMENT: "production",
    STRIPE_SECRET_KEY: undefined,
    STRIPE_WEBHOOK_SECRET: undefined,
    MESHY_API_KEY: `${MARK}-meshy`,
    SAM3D_ENDPOINT: `https://${MARK}.example.test`,
    SAM3D_API_KEY: `${MARK}-sam`,
    PUBLIC_ORIGIN: "https://studio.example.test",
    X_CLIENT_ID: `${MARK}-xid`,
    X_CLIENT_SECRET: `${MARK}-xsecret`,
  },
} as const;
type EnvName = keyof typeof environments;
const envFor = (name: EnvName) => ({ ...env, AI: {}, ...environments[name] }) as unknown as typeof env;
const byId = (caps: CapabilityDetail[]) => Object.fromEntries(caps.map((c) => [c.id, c]));
const states = (name: EnvName, runs: ProviderRun[] = []) =>
  Object.fromEntries(evaluateCapabilities(envFor(name), runs, AT).capabilities.map((c) => [c.id, `${c.state}:${c.reason}`]));

describe("evaluation per environment", () => {
  it("separates disabled, unconfigured and available for each deployment's settings", () => {
    expect(states("development")).toMatchObject({
      "billing.checkout": "unconfigured:setting_missing",
      "billing.webhook": "unconfigured:setting_missing",
      "generation.object.meshy": "available:ok",
      "generation.object.tripo": "available:ok",
      "generation.world.worldlabs": "unconfigured:setting_missing",
      "sign-in.google": "available:ok",
      "sign-in.x": "unconfigured:setting_missing",
    });
    expect(states("staging")).toMatchObject({
      "billing.checkout": "available:ok",
      "billing.webhook": "available:ok",
      "generation.object.meshy": "unconfigured:setting_missing",
      "generation.world.worldlabs": "available:ok",
      "sign-in.google": "unconfigured:setting_missing",
    });
    expect(states("production")).toMatchObject({
      "billing.checkout": "unconfigured:setting_missing",
      "generation.object.meshy": "available:ok",
      "sign-in.x": "available:ok",
    });
    // Product decisions hold in every environment, configured or not.
    for (const name of Object.keys(environments) as EnvName[])
      expect(states(name)).toMatchObject({
        "generation.image_layout.sam3d": "disabled:terms_unconfirmed",
        "generation.video": "disabled:not_offered",
        // No approved price (#838), so neither is offered whatever is configured.
        "generation.image": "disabled:price_missing",
        "generation.prompt.meshy": "disabled:price_missing",
        "analysis.reference-images": "disabled:terms_unconfirmed",
        // The binding is present; the configured text model is retired (assistanceModels.ts).
        "analysis.breakdown": "disabled:runtime_not_permitted",
        // Read by fixed rules, so no binding, model or policy decides it.
        "analysis.commands": "available:ok",
        // None of these has a machine to run on (#1143).
        "inference.first-party": "disabled:no_machine",
        "render.still": "disabled:no_machine",
        "render.sequence": "disabled:no_machine",
        "render.machine": "disabled:no_machine",
      });
  });

  it("reports a missing binding separately from a missing setting", () => {
    const caps = byId(evaluateCapabilities({ ...envFor("staging"), AI: undefined } as unknown as typeof env, [], AT).capabilities);
    expect(caps["analysis.breakdown"]).toMatchObject({ state: "unconfigured", reason: "binding_missing", missing: ["AI"] });
  });

  it("follows the provider register: blocked, and a missing price once terms are confirmed", () => {
    const restoreTripo = overrideProvider("tripo", { termsStatus: "blocked", checkedOn: "2026-12-09", doc: "Tripo" });
    const restoreSam = overrideProvider("sam3d", { termsStatus: "confirmed", checkedOn: "2026-12-09", doc: "SAM 3D Objects" });
    try {
      const caps = byId(evaluateCapabilities(envFor("development"), [], AT).capabilities);
      expect(caps["generation.object.tripo"]).toMatchObject({ state: "disabled", reason: "terms_blocked", since: "2026-12-09" });
      expect(caps["generation.segmentation.tripo"]).toMatchObject({ state: "disabled", reason: "terms_blocked" });
      expect(byId(evaluateCapabilities(envFor("production"), [], AT).capabilities)["generation.image_layout.sam3d"]).toMatchObject({
        state: "disabled",
        reason: "price_missing",
        since: null,
      });
    } finally {
      restoreTripo();
      restoreSam();
    }
    expect(byId(evaluateCapabilities(envFor("development"), [], AT).capabilities)["generation.object.tripo"].state).toBe("available");
  });

  it("marks a configured provider unavailable after consecutive recent failures, with when it began", () => {
    const run = (status: "succeeded" | "failed", minutesAgo: number): ProviderRun => ({
      provider: "meshy",
      status,
      finishedAt: new Date(AT.getTime() - minutesAgo * 60_000).toISOString(),
    });
    const failing = [run("failed", 1), run("failed", 4), run("failed", 9), run("succeeded", 20)];
    const caps = byId(evaluateCapabilities(envFor("production"), failing, AT).capabilities);
    expect(caps["generation.object.meshy"]).toMatchObject({
      state: "unavailable",
      reason: "provider_failing",
      since: run("failed", 9).finishedAt,
      message: "Object generation (Meshy) is temporarily unavailable. Try again later.",
    });
    // Unconfigured wins over failing: the setting is the thing to fix.
    expect(byId(evaluateCapabilities(envFor("staging"), failing, AT).capabilities)["generation.object.meshy"].state).toBe("unconfigured");
    // A success among the last three, too few runs, or old failures: still available.
    expect(failingProviders([run("failed", 1), run("succeeded", 2), run("failed", 3)], AT.getTime()).size).toBe(0);
    expect(failingProviders([run("failed", 1), run("failed", 2)], AT.getTime()).size).toBe(0);
    expect(failingProviders([run("failed", 31), run("failed", 40), run("failed", 50)], AT.getTime()).size).toBe(0);
  });
});

describe("first-party rows (#1143)", () => {
  const row = (id: string, over: Record<string, unknown> = {}) =>
    byId(evaluateCapabilities({ ...envFor("staging"), ...over } as unknown as typeof env, [], AT).capabilities)[id];

  it("gives a capability that asks a model each reason in turn: policy, binding, retired model, then available", () => {
    const breakdown = (over?: Record<string, unknown>) => row("analysis.breakdown", over), manual = "You can still write it by hand.";
    expect(breakdown({ EXECUTION_POLICY: "first-party-only", AI: undefined })).toMatchObject({ state: "disabled", reason: "runtime_not_permitted" });
    expect(breakdown({ AI: undefined })).toMatchObject({ state: "unconfigured", reason: "binding_missing", missing: ["AI"] });
    const restorePolicy = overrideRuntimePolicy(workersAiAllowedPolicy);
    try {
      expect(breakdown()).toMatchObject({ state: "disabled", reason: "model_retired", message: `Brief breakdown is not offered yet. ${manual}` });
      const restoreModel = overrideAssistanceModel({ ...assistanceModel(BREAKDOWN_MODEL)!, status: "available", retiredOn: null });
      try {
        expect(breakdown()).toMatchObject({ state: "available", reason: "ok" });
      } finally {
        restoreModel();
      }
    } finally {
      restorePolicy();
    }
    expect(breakdown()).toMatchObject({ reason: "runtime_not_permitted", message: `Brief breakdown does not run here. ${manual}` });
  });

  it("offers written changes with no binding and hosted work refused, and says only what the rules do", () => {
    expect(row("analysis.commands", { EXECUTION_POLICY: "first-party-only", AI: undefined }))
      .toMatchObject({ state: "available", reason: "ok", message: "Reading simple written changes is available." });
  });

  it("names the missing machine first; with one ready, stills are still not offered", () => {
    const rows = (machine: boolean) => byId(evaluateCapabilities(envFor("staging"), [], AT, machine).capabilities);
    expect(rows(false)["render.still"].message).toBe("Rendering a still needs a machine we run, and none is ready here. You can still frame the shot in the manual preview.");
    expect(rows(true)["render.machine"]).toMatchObject({ state: "available", reason: "ok" });
    for (const id of ["render.still", "render.sequence", "inference.first-party"]) expect(rows(true)[id], id).toMatchObject({ state: "disabled", reason: "not_offered" });
  });
});

describe("responses", () => {
  it("never carries a setting's value; the public view carries no setting or provider names either", () => {
    for (const name of Object.keys(environments) as EnvName[]) {
      const detail = evaluateCapabilities(envFor(name), [], AT);
      const detailText = JSON.stringify(detail);
      expect(detailText).not.toContain(MARK);
      const pub = JSON.stringify(publicInventory(detail));
      expect(pub).not.toContain(MARK);
      for (const word of ["STRIPE", "MESHY", "API_KEY", "SECRET", "CLIENT_ID", "PUBLIC_ORIGIN", "AUTH_EMAIL", "SAM3D", "\"requires\"", "\"missing\""])
        expect(pub, `${name}: ${word}`).not.toContain(word);
    }
  });

  it("matches the committed v1 contract fixture (docs/contracts/capabilities.v1.json)", () => {
    expect(contract.contract).toBe(CAPABILITY_CONTRACT);
    for (const [name, expected] of Object.entries(contract.environments))
      expect(publicInventory(evaluateCapabilities(envFor(name as EnvName), [], AT)), name).toEqual(expected);
  });

  it("serves the public inventory without a session, cacheable briefly", async () => {
    const res = await app.fetch(
      new Request("https://example.com/api/capabilities", { headers: { "cf-connecting-ip": "198.51.100.32" } }),
      envFor("production"),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("public, max-age=30");
    const body = (await res.json()) as { contract: string; environment: string; checkedAt: string; capabilities: { id: string }[] };
    expect(body.contract).toBe(CAPABILITY_CONTRACT);
    expect(body.environment).toBe("production");
    expect(Number.isNaN(Date.parse(body.checkedAt))).toBe(false);
    expect(JSON.stringify(body)).not.toContain(MARK);
  });

  it("reads failures from finished jobs without exposing users, prompts or errors", async () => {
    await resetDatabase();
    const user = await registerUser("capabilities@example.test");
    await createScene(user);
    const finished = new Date(Date.now() - 60_000).toISOString();
    for (let i = 0; i < 3; i++)
      await env.DB.prepare(
        "INSERT INTO generation_jobs (id, user_id, kind, mode, status, prompt, provider, error, finished_at, created_at, updated_at) VALUES (?, ?, 'prompt', '3D', 'failed', ?, 'meshy', ?, ?, ?, ?)",
      )
        .bind(`job_cap_${i}`, user.id, "synthetic prompt text", "synthetic provider error", finished, finished, finished)
        .run();
    const res = await app.fetch(
      new Request("https://example.com/api/capabilities", { headers: { "cf-connecting-ip": "198.51.100.33" } }),
      envFor("production"),
    );
    const text = await res.text();
    const body = JSON.parse(text) as { capabilities: { id: string; state: string; since: string }[] };
    expect(body.capabilities.find((c) => c.id === "generation.object.meshy")).toMatchObject({ state: "unavailable", since: finished });
    for (const leak of [user.id, "synthetic prompt text", "synthetic provider error", "job_cap_"]) expect(text).not.toContain(leak);
    // 3D from a prompt has no approved price, so the route refuses it.
    const generate = await requestAs(user, "/api/generate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "3D", prompt: "a chair" }),
    });
    expect(generate.status).toBe(503);
  });
});

describe("a provider with an end date (#1111)", () => {
  const world = (at: string) => byId(evaluateCapabilities(envFor("staging"), [], new Date(at)).capabilities)["generation.world.worldlabs"];
  it("is offered until that day and then names the alternative", () => {
    expect(world("2027-01-07T23:59:59.999Z")).toMatchObject({ state: "available", reason: "ok" });
    expect(world("2027-01-08T00:00:00.000Z")).toMatchObject({
      state: "disabled", reason: "provider_ended", since: "2027-01-08", message: "World generation has ended. You can still add a scan of your own.",
    });
  });
  it("refuses a new world and a retry's quote, and writes nothing", async () => {
    await resetDatabase();
    const user = await registerUser("world-ended@example.test"), scene = await createScene(user);
    const restore = overrideProvider("worldlabs", { termsStatus: "confirmed", checkedOn: "2026-12-04", doc: "World Labs World API", endsOn: "2020-01-01" });
    try {
      const staging = envFor("staging");
      const res = await app.fetch(new Request(`https://example.com/api/scenes/${scene.id}/worlds`, {
        method: "POST", headers: { "Content-Type": "application/json", Cookie: user.cookie }, body: JSON.stringify({ source: "text", prompt: "a hall", quality: "draft" }),
      }), staging);
      expect(res.status).toBe(503);
      expect(((await res.json()) as { details: unknown }).details).toEqual({ capability: "generation.world.worldlabs", reason: "provider_ended" });
      expect(() => quoteJob(staging, { kind: "world", provider: "worldlabs", quality: "draft" } as never)).toThrow(/has ended/);
      expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM generation_jobs").first("n")).toBe(0);
    } finally {
      restore();
    }
  });
});

describe("route refusals carry the inventory's capability and reason", () => {
  const call = (name: EnvName, path: string, init: RequestInit = {}, cookie?: string) => {
    const headers = new Headers(init.headers);
    headers.set("cf-connecting-ip", `198.51.100.${Math.floor(Math.random() * 200) + 1}`);
    if (cookie) headers.set("Cookie", cookie);
    return app.fetch(new Request(`https://example.com${path}`, { ...init, headers }), envFor(name));
  };
  const inventoryReason = (name: EnvName, id: string) =>
    byId(evaluateCapabilities(envFor(name), [], AT).capabilities)[id];

  it("matches for billing and video, keeping the existing message", async () => {
    await resetDatabase();
    const user = await registerUser("capability-refusals@example.test");
    const cases: [EnvName, string, RequestInit, string, string][] = [
      ["production", "/api/stripe/prices", {}, "billing.checkout", "Billing is not configured"],
      ["production", "/api/stripe/webhook", { method: "POST", body: "{}" }, "billing.webhook", "Billing is not configured"],
      ["staging", "/api/animate", { method: "POST" }, "generation.video", ""],
      ["staging", "/api/generate", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mode: "3D", prompt: "a chair" }) }, "generation.prompt.meshy", "3D generation from a prompt is not offered yet. Nothing was sent or charged."],
    ];
    for (const [name, path, init, capability, message] of cases) {
      const res = await call(name, path, init, user.cookie);
      expect(res.status, path).toBe(503);
      const body = (await res.json()) as { error: string; details: { capability: string; reason: string } };
      if (message) expect(body.error, path).toBe(message);
      const listed = inventoryReason(name, capability);
      expect(body.details, path).toEqual({ capability, reason: listed.reason });
      expect(listed.state, path).not.toBe("available");
      expect(JSON.stringify(body)).not.toContain(MARK);
    }
  });

  // Opened as pages, so the refusal is a return to the form (#1120).
  it.each([
    ["staging", "google", "sign-in.google"],
    ["development", "twitter", "sign-in.x"],
  ] as const)("in %s sends an unconfigured %s sign-in back to the form", async (name, provider, capability) => {
    for (const path of ["", "/callback?code=c&state=s"]) {
      const res = await call(name, `/api/auth/${provider}${path}`);
      expect([res.status, res.headers.get("Location")], path).toEqual([302, `/login?error=${provider}_unavailable`]);
      expect(await res.text(), path).toBe("");
    }
    expect(inventoryReason(name, capability)).toMatchObject({ state: "unconfigured", reason: "setting_missing" });
  });

  it("names the job capability when the provider register refuses it", async () => {
    const restore = overrideProvider("meshy", { termsStatus: "blocked", checkedOn: "2026-12-09", doc: "Meshy" });
    try {
      await resetDatabase();
      const user = await registerUser("capability-terms@example.test");
      const res = await call("production", "/api/generate", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mode: "3D", prompt: "a chair" }) }, user.cookie);
      expect(res.status).toBe(503);
      expect(((await res.json()) as { details: unknown }).details).toEqual({ capability: "generation.prompt.meshy", reason: "terms_blocked" });
      expect(inventoryReason("production", "generation.prompt.meshy")).toMatchObject({ state: "disabled", reason: "terms_blocked" });
    } finally {
      restore();
    }
  });
});

describe("admin overview: environment readiness section", () => {
  const NOW = Date.now();
  const insertRuns = async (status: "failed" | "succeeded", n: number, provider = "meshy") => {
    const user = await registerUser(`cap-admin-${crypto.randomUUID()}@example.test`);
    await createScene(user);
    const finished = new Date(NOW - 60_000).toISOString();
    for (let i = 0; i < n; i++)
      await env.DB.prepare(
        "INSERT INTO generation_jobs (id, user_id, kind, mode, status, prompt, provider, error, finished_at, created_at, updated_at) VALUES (?, ?, 'prompt', '3D', ?, ?, ?, ?, ?, ?, ?)",
      )
        .bind(`job_adm_${crypto.randomUUID()}`, user.id, status, "synthetic prompt text", provider, "synthetic provider error", finished, finished, finished)
        .run();
    return { user, finished };
  };
  const capSection = async (name: EnvName, over: Record<string, unknown> = {}) =>
    (await buildOverview({ ...envFor(name), ...over } as unknown as typeof env, NOW)).sections.capabilities;

  it("is served to a super admin only, next to the other sections", async () => {
    await resetDatabase();
    const admin = await makeSuperAdmin(await registerUser("cap-admin@example.test"), "sub-cap-admin");
    const body = (await (await requestAs(admin, "/api/admin/overview")).json()) as { sections: Record<string, { status: string }> };
    expect(Object.keys(body.sections)).toContain("capabilities");
    expect(["ok", "degraded"]).toContain(body.sections.capabilities.status);
    const plain = await registerUser("cap-plain@example.test");
    expect((await requestAs(plain, "/api/admin/overview")).status).toBe(403);
  });

  it("synthetic Stripe: configured is available, unconfigured names the missing setting and degrades", async () => {
    await resetDatabase();
    const staging = await capSection("staging");
    const byIdS = byId(staging.data!.capabilities);
    expect(byIdS["billing.checkout"]).toMatchObject({ state: "available", missing: [] });
    expect(byIdS["billing.webhook"]).toMatchObject({ state: "available", missing: [] });

    const production = await capSection("production");
    const byIdP = byId(production.data!.capabilities);
    expect(byIdP["billing.checkout"]).toMatchObject({ state: "unconfigured", reason: "setting_missing", missing: ["STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET"] });
    expect(byIdP["billing.webhook"]).toMatchObject({ state: "unconfigured", missing: ["STRIPE_WEBHOOK_SECRET"] });
    expect(production.status).toBe("degraded");
    expect(production.reason).toMatch(/not configured in this environment/);
    expect(production.data!.counts.unconfigured).toBeGreaterThanOrEqual(2);
  });

  it("disabled is a decision and never degrades; unavailable is a failing provider and does", async () => {
    await resetDatabase();
    // Everything this environment needs is set, so only decisions remain off.
    const all = {
      STRIPE_SECRET_KEY: `sk_test_${MARK}`, STRIPE_WEBHOOK_SECRET: `whsec_${MARK}`,
      GOOGLE_CLIENT_ID: `${MARK}-gid`, GOOGLE_CLIENT_SECRET: `${MARK}-gs`, X_CLIENT_ID: `${MARK}-xid`, X_CLIENT_SECRET: `${MARK}-xs`,
      MESHY_API_KEY: `${MARK}-m`, TRIPO_API_KEY: `${MARK}-t`, WORLDLABS_API_KEY: `${MARK}-w`,
      SAM3D_ENDPOINT: `https://${MARK}.example.test`, SAM3D_API_KEY: `${MARK}-s`,
      PUBLIC_ORIGIN: "https://studio.example.test", SESSION_SECRET: `${MARK}-session`,
      AUTH_EMAIL: {}, AUTH_EMAIL_FROM: `${MARK}@example.test`,
    };
    const full = await capSection("production", all);
    const unconfigured = full.data!.capabilities.filter((c) => c.state === "unconfigured").map((c) => `${c.id}:${c.missing}`);
    expect(unconfigured).toEqual([]);
    expect(full.data!.counts.disabled).toBeGreaterThan(0);
    expect(full.status).toBe("ok");
    expect(full.reason).toBeNull();
    // No run in the window: freshness says so rather than inventing a time.
    expect(full.sourceAsOf).toBeNull();

    const { finished, user } = await insertRuns("failed", 3);
    const failing = await capSection("production", all);
    expect(byId(failing.data!.capabilities)["generation.object.meshy"]).toMatchObject({ state: "unavailable", reason: "provider_failing", since: finished });
    expect(failing.status).toBe("degraded");
    expect(failing.reason).toMatch(/provider failing/);
    expect(failing.sourceAsOf).toBe(finished);
    const text = JSON.stringify(failing);
    for (const leak of [MARK, user.id, "synthetic prompt text", "synthetic provider error", "job_adm_"]) expect(text).not.toContain(leak);
  });

  it("keeps settings states when provider runs cannot be read, and says failures are not shown", async () => {
    await resetDatabase();
    const broken = {
      prepare: () => {
        throw new Error("synthetic D1 outage");
      },
    };
    const section = await capSection("staging", { DB: broken });
    expect(section.status).toBe("degraded");
    expect(section.data!.providerRunsRead).toBe(false);
    expect(section.reason).toMatch(/provider failures are not shown/);
    expect(byId(section.data!.capabilities)["billing.checkout"].state).toBe("available");
    expect(section.data!.counts.unavailable).toBe(0);
  });

  it("never carries a setting value in any environment", async () => {
    await resetDatabase();
    for (const name of Object.keys(environments) as EnvName[]) {
      const text = JSON.stringify(await capSection(name));
      expect(text, name).not.toContain(MARK);
      expect(text, name).not.toContain("studio.example.test");
    }
  });
});

describe("admin readiness: configured is not verified (billing)", () => {
  const NOW = Date.now();
  // The test bindings' webhook secret; the payloads below are synthetic.
  const sign = async (payload: string) => {
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode("whsec_test_secret"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const t = Math.floor(Date.now() / 1000);
    const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${t}.${payload}`));
    return `t=${t},v1=${[...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
  };
  const deliver = async (id: string, type: string, object: Record<string, unknown> = {}) => {
    const payload = JSON.stringify({ livemode: false, id, type, created: Math.floor(NOW / 1000), data: { object } });
    const res = await request("/api/stripe/webhook", { method: "POST", headers: { "Content-Type": "application/json", "stripe-signature": await sign(payload) }, body: payload });
    expect(res.status).toBe(200);
  };
  const billingRows = async (over: Record<string, unknown> = {}) => {
    const section = (await buildOverview({ ...env, AI: {}, STRIPE_SECRET_KEY: `sk_test_${MARK}`, ...over } as unknown as typeof env, Date.now())).sections.capabilities;
    return { section, rows: byId(section.data!.capabilities) as Record<string, CapabilityDetail & { verifiedAt?: string | null }> };
  };

  it("says available-but-unverified when Stripe has never reached this deployment", async () => {
    await resetDatabase();
    const { section, rows } = await billingRows();
    expect(rows["billing.checkout"]).toMatchObject({ state: "available", verifiedAt: null });
    expect(rows["billing.webhook"]).toMatchObject({ state: "available", verifiedAt: null });
    expect(section.data!.unverified).toEqual(["billing.checkout", "billing.webhook"]);
    expect(section.data!.billingEvidenceRead).toBe(true);
    // Only billing carries verification; elsewhere it is not tracked, so absent.
    expect("verifiedAt" in rows["sign-in.google"]).toBe(false);
    expect(JSON.stringify(section)).not.toContain(MARK);
  });

  it("dates the webhook from a signed event, and checkout only from a completed checkout", async () => {
    await resetDatabase();
    await deliver("evt_synthetic_sub_1", "customer.subscription.updated", { customer: "cus_synthetic", status: "active", items: { data: [] } });
    let { section, rows } = await billingRows();
    expect(rows["billing.webhook"].verifiedAt).toEqual(expect.any(String));
    expect(rows["billing.checkout"].verifiedAt).toBeNull();
    expect(section.data!.unverified).toEqual(["billing.checkout"]);

    // A replay of the same event is acknowledged but recorded once: the observed time stays.
    const firstSeen = rows["billing.webhook"].verifiedAt;
    await new Promise((r) => setTimeout(r, 5));
    await deliver("evt_synthetic_sub_1", "customer.subscription.updated", { customer: "cus_synthetic", status: "active", items: { data: [] } });
    ({ section, rows } = await billingRows());
    expect(rows["billing.webhook"].verifiedAt).toBe(firstSeen);
    expect(section.data!.unverified).toEqual(["billing.checkout"]);

    await deliver("evt_synthetic_checkout_1", "checkout.session.completed", { customer: "cus_synthetic", metadata: {} });
    ({ section, rows } = await billingRows());
    expect(rows["billing.checkout"].verifiedAt).toEqual(expect.any(String));
    expect(section.data!.unverified).toEqual([]);
    // Event ids and customers stay out of the admin view.
    for (const leak of ["evt_synthetic", "cus_synthetic"]) expect(JSON.stringify(section)).not.toContain(leak);
  });

  it("an ignored event is verified delivery, not a verified plan change", async () => {
    await resetDatabase();
    await registerUser("ignored-events@example.test");
    const users = async () => (await env.DB.prepare("SELECT * FROM users ORDER BY id").all()).results;
    const before = await users();
    expect(before).toHaveLength(1);
    // A type with no handler moves only the webhook time.
    await deliver("evt_synthetic_other_1", "invoice.paid", { customer: "cus_synthetic" });
    let { rows } = await billingRows();
    expect(rows["billing.webhook"].verifiedAt).toEqual(expect.any(String));
    expect(rows["billing.checkout"].verifiedAt).toBeNull();
    // A completed checkout this app did not start (no userId, as from a CLI trigger) still dates
    // billing.checkout, yet changes no user: verifiedAt proves a signed delivery, never a plan change.
    await deliver("evt_synthetic_checkout_2", "checkout.session.completed", { customer: "cus_synthetic", metadata: {} });
    ({ rows } = await billingRows());
    expect(rows["billing.checkout"].verifiedAt).toEqual(expect.any(String));
    expect(await users()).toEqual(before);
  });

  it("does not claim unverified when the event ledger cannot be read", async () => {
    await resetDatabase();
    const ledgerDown = new Proxy(env.DB, {
      get(target, prop) {
        if (prop === "prepare")
          return (sql: string) => {
            if (sql.includes("stripe_events")) throw new Error("synthetic ledger outage");
            return target.prepare(sql);
          };
        const value = (target as unknown as Record<string | symbol, unknown>)[prop];
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const { section, rows } = await billingRows({ DB: ledgerDown });
    expect(section.data!.billingEvidenceRead).toBe(false);
    expect(section.data!.unverified).toEqual([]);
    expect("verifiedAt" in rows["billing.checkout"]).toBe(false);
    expect(rows["billing.checkout"].state).toBe("available");
  });
});
