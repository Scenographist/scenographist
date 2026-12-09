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
import { registerUser, requestAs, resetDatabase } from "./helpers";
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
      "generation.prompt.meshy": "available:ok",
      "generation.object.tripo": "available:ok",
      "generation.world.worldlabs": "unconfigured:setting_missing",
      "sign-in.google": "available:ok",
      "sign-in.x": "unconfigured:setting_missing",
    });
    expect(states("staging")).toMatchObject({
      "billing.checkout": "available:ok",
      "billing.webhook": "available:ok",
      "generation.prompt.meshy": "unconfigured:setting_missing",
      "generation.world.worldlabs": "available:ok",
      "sign-in.google": "unconfigured:setting_missing",
    });
    expect(states("production")).toMatchObject({
      "billing.checkout": "unconfigured:setting_missing",
      "generation.prompt.meshy": "available:ok",
      "sign-in.x": "available:ok",
    });
    // Product decisions hold in every environment, configured or not.
    for (const name of Object.keys(environments) as EnvName[])
      expect(states(name)).toMatchObject({
        "generation.image_layout.sam3d": "disabled:terms_unconfirmed",
        "generation.video": "disabled:not_offered",
        "analysis.reference-images": "disabled:terms_unconfirmed",
        "analysis.breakdown": "available:ok",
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
    expect(caps["generation.prompt.meshy"]).toMatchObject({
      state: "unavailable",
      reason: "provider_failing",
      since: run("failed", 9).finishedAt,
      message: "3D generation from a prompt is temporarily unavailable. Try again later.",
    });
    // Unconfigured wins over failing: the setting is the thing to fix.
    expect(byId(evaluateCapabilities(envFor("staging"), failing, AT).capabilities)["generation.prompt.meshy"].state).toBe("unconfigured");
    // A success among the last three, too few runs, or old failures: still available.
    expect(failingProviders([run("failed", 1), run("succeeded", 2), run("failed", 3)], AT.getTime()).size).toBe(0);
    expect(failingProviders([run("failed", 1), run("failed", 2)], AT.getTime()).size).toBe(0);
    expect(failingProviders([run("failed", 31), run("failed", 40), run("failed", 50)], AT.getTime()).size).toBe(0);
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
      for (const word of ["STRIPE", "MESHY", "API_KEY", "SECRET", "CLIENT_ID", "PUBLIC_ORIGIN", "SAM3D", "\"requires\"", "\"missing\""])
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
    expect(body.capabilities.find((c) => c.id === "generation.prompt.meshy")).toMatchObject({ state: "unavailable", since: finished });
    for (const leak of [user.id, "synthetic prompt text", "synthetic provider error", "job_cap_"]) expect(text).not.toContain(leak);
    // Still informational: the route itself is unchanged (the test env has no Meshy key, so it says so).
    const generate = await requestAs(user, "/api/generate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "3D", prompt: "a chair" }),
    });
    expect(generate.status).toBe(503);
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

  it("matches for billing, sign-in and video, keeping the existing message", async () => {
    await resetDatabase();
    const user = await registerUser("capability-refusals@example.test");
    const cases: [EnvName, string, RequestInit, string, string][] = [
      ["production", "/api/stripe/prices", {}, "billing.checkout", "Billing is not configured"],
      ["production", "/api/stripe/webhook", { method: "POST", body: "{}" }, "billing.webhook", "Billing is not configured"],
      ["staging", "/api/auth/google", {}, "sign-in.google", "Google sign-in is not configured"],
      ["development", "/api/auth/twitter", {}, "sign-in.x", "X sign-in is not configured"],
      ["staging", "/api/animate", { method: "POST" }, "generation.video", ""],
      ["staging", "/api/generate", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mode: "3D", prompt: "a chair" }) }, "generation.prompt.meshy", "3D generation is not configured"],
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
