import { expect, it } from "vitest";
import { decideProjectMedia, verifyProjectMedia, PROJECT_MEDIA_ACTIONS, type MediaApproval } from "../services/project-media-policy";

const media = { tenantId: "tenant-a", projectId: "project-a", sourceId: "source-a", revision: "v12", digest: "a".repeat(64) };
const approval: MediaApproval = {
  ...media, purpose: "planning", audience: "internal", venue: "gallery", outcome: "approved", expiresAt: 20,
};
const base: Parameters<typeof decideProjectMedia>[0] = {
  grant: { ...media, role: "owner", expiresAt: 30, withdrawn: false }, media,
  verification: { ...media, verdict: "clean", verifier: "synthetic-v1" },
  approvals: [approval], action: "range-read", purpose: "planning", audience: "internal", venue: "gallery", verifier: "synthetic-v1", now: 15,
};

it("checks project and role before exposing names, counts, previews or protected operations", () => {
  expect(decideProjectMedia(base)).toBe("allowed");
  for (const role of ["removed", "anonymous"] as const)
    for (const action of PROJECT_MEDIA_ACTIONS)
      expect(decideProjectMedia({ ...base, action, grant: { ...base.grant, role } })).toBe("not-visible");

  for (const action of PROJECT_MEDIA_ACTIONS)
    expect(decideProjectMedia({ ...base, action, media: { ...media, projectId: "other-project" } })).toBe("not-visible");

  const reviewer = { ...base, purpose: "display" as const, takeId: "take-a",
    approvals: [{ ...approval, purpose: "display" as const }],
    grant: { ...base.grant, role: "reviewer" as const, takeId: "take-a" } };
  expect(decideProjectMedia({ ...reviewer, action: "thumbnail" })).toBe("allowed");
  expect(decideProjectMedia({ ...reviewer, action: "collect" })).toBe("not-visible");
  expect(decideProjectMedia({ ...reviewer, takeId: "take-b" })).toBe("not-visible");
  expect(decideProjectMedia({ ...reviewer, now: 30 })).toBe("not-visible");
  expect(decideProjectMedia({ ...reviewer, grant: { ...reviewer.grant, withdrawn: true } })).toBe("not-visible");
  expect(decideProjectMedia({ ...base, grant: { ...base.grant, role: "editor" }, action: "archive" })).toBe("not-visible");
});

it("rechecks scan, purpose, audience, version and revocation before release", () => {
  for (const verdict of ["pending", "rejected", "unavailable"] as const)
    expect(decideProjectMedia({ ...base, verification: { ...media, verifier: "synthetic-v1", verdict } })).toBe("held");
  expect(decideProjectMedia({ ...base, verifier: "synthetic-v2" })).toBe("held");
  expect(decideProjectMedia({ ...base, purpose: "handoff", action: "export" })).toBe("held");
  expect(decideProjectMedia({ ...base, audience: "guest" })).toBe("held");
  expect(decideProjectMedia({ ...base, venue: "other-venue" })).toBe("held");
  expect(decideProjectMedia({ ...base, media: { ...media, revision: "v13" } })).toBe("held");
  expect(decideProjectMedia({ ...base, approvals: [{ ...approval, outcome: "approved", revision: "v11" }] })).toBe("held");
  expect(decideProjectMedia({ ...base, approvals: [approval, { ...approval, outcome: "changes-requested" }] })).toBe("held");
  expect(decideProjectMedia({ ...base, approvals: [approval, { ...approval, outcome: "withdrawn" }] })).toBe("held");
  expect(decideProjectMedia({ ...base, now: 20 })).toBe("held");
  expect(decideProjectMedia({ ...base, now: 16 })).toBe("allowed");
});

it("only admits exact synthetic bytes checked by the active verifier", async () => {
  const bytes = new TextEncoder().encode("synthetic input");
  const digest = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))]
    .map(byte => byte.toString(16).padStart(2, "0")).join("");
  const probe = { version: { ...media, digest }, bytes, maxBytes: 64, requiredVerifier: "synthetic-v1", timeoutMs: 100 };
  const clean = { verify: async () => ({ contentValid: true, clean: true, verifier: "synthetic-v1" }) };
  expect((await verifyProjectMedia({ ...probe, scanner: clean })).verdict).toBe("clean");
  expect((await verifyProjectMedia(probe)).verdict).toBe("unavailable");
  expect((await verifyProjectMedia({ ...probe, maxBytes: 1, scanner: clean })).verdict).toBe("rejected");
  expect((await verifyProjectMedia({ ...probe, bytes: bytes.slice(0, -1), scanner: clean })).verdict).toBe("rejected");
  expect((await verifyProjectMedia({ ...probe, scanner: { verify: async () => ({ contentValid: true, clean: false, verifier: "synthetic-v1" }) } })).verdict).toBe("rejected");
  expect((await verifyProjectMedia({ ...probe, scanner: { verify: async () => { throw new Error("redacted parser details"); } } })).verdict).toBe("unavailable");
  const timed = await verifyProjectMedia({ ...probe, timeoutMs: 1, scanner: { verify: (_bytes, signal) =>
    new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("timeout")), { once: true })) } });
  expect(timed.verdict).toBe("unavailable");
  expect(JSON.stringify(timed)).not.toContain("synthetic input");
});

it("stores intake privately and verifies only the matching project version", async () => {
  const { env } = await import("cloudflare:test");
  const { stageProjectMedia, inspectStagedProjectMedia } = await import("../services/project-quarantine");
  const bytes = new TextEncoder().encode("synthetic isolated upload");
  const staged = await stageProjectMedia(env, media, bytes, 64);
  expect(staged).not.toBeNull();
  if (!staged) throw new Error("Fixture was not staged");
  expect(staged).toEqual(await stageProjectMedia(env, media, bytes, 64));
  expect(await stageProjectMedia(env, media, bytes, 4)).toBeNull();
  expect(staged).not.toHaveProperty("key");
  const verifier = { requiredVerifier: "fixture-v1", maxBytes: 64, timeoutMs: 100,
    scanner: { verify: async () => ({ contentValid: true, clean: true, verifier: "fixture-v1" }) } };
  expect((await inspectStagedProjectMedia(env, staged, verifier)).verdict).toBe("clean");
  expect((await inspectStagedProjectMedia(env, { ...staged, projectId: "other-project" }, verifier)).verdict).toBe("unavailable");
  expect((await inspectStagedProjectMedia(env, { ...staged, revision: "v13" }, verifier)).verdict).toBe("unavailable");
  expect((await inspectStagedProjectMedia(env, staged, { ...verifier, maxBytes: 4 })).verdict).toBe("rejected");
});
