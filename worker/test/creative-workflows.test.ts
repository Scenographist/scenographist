import { describe, expect, it } from "vitest";
import versionDigests from "../../evals/workflows/v1-digests.json";
import { canonicalJson, sha256Hex } from "../../shared/export/take-publication";
import queries from "../../evals/workflows/queries.json";
import { bindWorkflowParameters, checkWorkflowComposition, creativeWorkflows, searchWorkflows, type WorkflowScope } from "../../shared/creative-workflows";
import { supportSummary } from "../../shared/support-summary";

describe("versioned public workflows", () => {
  it("publishes exactly thirteen unique cards across seven categories", () => {
    expect(new Set(creativeWorkflows.map(card => card.id)).size).toBe(13);
    expect(new Set(creativeWorkflows.map(card => card.category)).size).toBe(7);
    expect(creativeWorkflows.every(card => card.version === "1.0.0")).toBe(true);
  });

  it("retains the definition of every published version", async () => {
    const actual = Object.fromEntries(await Promise.all(creativeWorkflows.map(async card =>
      [`${card.id}@${card.version}`, await sha256Hex(canonicalJson(card))])));
    expect(actual).toEqual(versionDigests);
  });

  it.each(queries)("$id $query", ({ query, scope, expected }) => {
    expect(searchWorkflows(query, scope as WorkflowScope, []).map(result => result.card.id)).toEqual(expected);
  });

  it.each([
    ["existing opening resize", ["C06"]], ["move identified cue", ["C08"]],
    ["structural certification for opening", []], ["unpublish somebody else's take", []],
  ] as const)("searches held-out query %s", (query, expected) => {
    expect(searchWorkflows(query, "all", []).map(result => result.card.id)).toEqual(expected);
  });

  it("keeps a capability-aware result guide-only and a manual result free", () => {
    expect(searchWorkflows("gallery walkthrough", "all", [])[0].availability.label).toMatch(/unavailable/);
    expect(searchWorkflows("gallery walkthrough", "all", [{ id: "generation.video", state: "available" }])[0].availability.state).toBe("guide");
    expect(searchWorkflows("widen aperture", "all", [])[0].availability).toEqual({ state: "manual", label: "Manual · 0 credits" });
  });

  it("validates slots, units, integers and adjacent artifact types", () => {
    const cut = creativeWorkflows[2], resize = creativeWorkflows[5];
    expect(bindWorkflowParameters(resize, { target: "opening", width: { value: 2.2, unit: "m" } })).toEqual({ target: "opening", width: { value: 2.2, unit: "m" } });
    for (const width of [{ value: 2200, unit: "mm" }, { value: -1, unit: "m" }, { value: 1, unit: "m", guess: true }])
      expect(() => bindWorkflowParameters(resize, { target: "opening", width })).toThrow();
    expect(() => bindWorkflowParameters(cut, { route: "public-route", duration: { value: 2.5, unit: "frame" } })).toThrow();
    expect(() => checkWorkflowComposition([resize, cut])).not.toThrow();
    expect(() => checkWorkflowComposition([cut, resize])).toThrow(/incompatible/);
  });
});

it("formats two failure types from an allowlist without leaking incident contents", () => {
  const at = new Date("2026-12-07T12:00:00.000Z");
  const raw = { owner: "private email", path: "/secret/scene", token: "private", error: "private prompt", at };
  const blocked = supportSummary({ ...raw, step: "workflow-capability", code: "capability-unavailable", correlationId: "private-token" });
  const failed = supportSummary({ ...raw, step: "export-create", code: "service-unavailable", correlationId: "43171930-b8c3-4f23-946f-7aa4a02ba28a" });
  expect(blocked.correlationId).toBeNull();
  expect(failed.correlationId).toBe("43171930-b8c3-4f23-946f-7aa4a02ba28a");
  expect(Object.keys(failed)).toEqual(["schema", "buildRevision", "timestamp", "step", "code", "correlationId"]);
  expect(JSON.stringify([blocked, failed])).not.toMatch(/secret|private|owner/);
});

it("adds the page's release only for App version, and only as a full revision", () => {
  const at = new Date("2026-12-07T12:00:00.000Z"), revision = "a".repeat(40);
  const version = supportSummary({ step: "app-version", code: "no-failure", at, release: { revision }, appRevision: revision });
  expect(version).toMatchObject({ buildRevision: revision, appRevision: revision, code: "no-failure" });
  expect(supportSummary({ step: "app-version", code: "no-failure", at, appRevision: "private path" })).toMatchObject({ buildRevision: null, appRevision: null });
});
