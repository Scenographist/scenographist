/**
 * #361 (12 December scope) and #415: infrastructure cost attribution and the
 * pilot approval gate, on synthetic fixtures only. Every amount, offer and
 * device here is invented; none is a quoted or billed price.
 */
import { describe, expect, it } from "vitest";
import {
  acceleratedEvidence,
  admitNextAttempt,
  offerFingerprint,
  pilotGate,
  privateFields,
  shareableSummary,
  summarizeCost,
  type AttemptOutcome,
  type CostLine,
  type PilotApproval,
  type PilotOffer,
} from "../../shared/pricing/infrastructure-cost";
import { quote } from "../../shared/pricing/quote";
import { CLOUDFLARE_WORKERS_AI_2026_12_11 } from "../../shared/pricing/cloudflare-rates";
import { createCatalog } from "../../shared/pricing/rate-catalog";

const FIXTURE_RATE = { kind: "fixture" as const, ref: "synthetic-offer-1", datedOn: "2026-12-12" };
const line = (attempt: number, component: CostLine["component"], amountUsd: string | null, over: Partial<CostLine> = {}): CostLine => ({
  environment: "pilot-synthetic", workload: "reference-still", node: "node-synthetic-1", attempt, component, currency: "USD", amountUsd,
  window: { from: "2026-12-12T10:00:00Z", to: "2026-12-12T11:00:00Z" }, rate: FIXTURE_RATE, ...over,
});

// Attempt 1 is interrupted after boot; attempt 2 is retried and accepts two stills (preview and final).
const LINES: CostLine[] = [
  line(1, "boot", "0.40"),
  line(1, "failed-attempt", "1.10"),
  line(2, "boot", "0.40"),
  line(2, "warm-compute", "2.25"),
  line(2, "idle", "0.35"),
  line(2, "storage", "0.06"),
  line(2, "transfer", "0.09"),
  line(2, "teardown", "0.05"),
];
const ATTEMPTS: AttemptOutcome[] = [
  { attempt: 1, accepted: 0, status: "interrupted" },
  { attempt: 2, accepted: 2, status: "accepted" },
];

describe("infrastructure cost record (#361, #415 tasks 81–90)", () => {
  it("attributes every component, including the failed attempt, over accepted stills only", () => {
    const s = summarizeCost(LINES, ATTEMPTS);
    expect(s.problems).toEqual([]);
    expect(s.knownTotalUsd).toBe("4.7");
    expect(s.unsuccessfulAttemptsUsd).toBe("1.5");
    expect(s.byComponent).toMatchObject({ boot: "0.8", "failed-attempt": "1.1", idle: "0.35", storage: "0.06", transfer: "0.09" });
    // The denominator is two accepted stills, not two attempts or eight lines.
    expect(s.acceptedDeliverables).toBe(2);
    expect(s.unitCost).toEqual({ status: "defined", usd: "2.35" });
  });

  it("keeps storage and transfer in the record and in the total", () => {
    const s = summarizeCost(LINES.filter((l) => l.component !== "storage" && l.component !== "transfer"), ATTEMPTS);
    expect(s.knownTotalUsd).toBe("4.55");
    expect(summarizeCost(LINES, ATTEMPTS).knownTotalUsd).toBe("4.7");
  });

  it("with zero accepted deliverables the unit cost is undefined, not zero or infinite", () => {
    const s = summarizeCost(LINES.filter((l) => l.attempt === 1), [ATTEMPTS[0]]);
    expect(s.unitCost).toEqual({ status: "undefined-zero-accepted" });
    expect(s.knownTotalUsd).toBe("1.5");
  });

  it("an unknown amount stays visible and blocks a unit cost", () => {
    const s = summarizeCost([...LINES, line(2, "transfer", null)], ATTEMPTS);
    expect(s.unknownLines).toBe(1);
    expect(s.unitCost).toEqual({ status: "incomplete", unknownLines: 1 });
  });

  it("live cost stays pending until every line comes from a dated bill", () => {
    expect(summarizeCost(LINES, ATTEMPTS).billStatus).toBe("pending-bill");
    const billed = LINES.map((l) => ({ ...l, rate: { kind: "dated-bill" as const, ref: "bill-synthetic-2026-12", datedOn: "2026-12-31" } }));
    expect(summarizeCost(billed, ATTEMPTS).billStatus).toBe("reconciled");
    // One unbilled line keeps the whole record pending.
    expect(summarizeCost([...billed.slice(1), LINES[0]], ATTEMPTS).billStatus).toBe("pending-bill");
  });

  it("malformed lines and outcomes are reported, never silently zeroed", () => {
    const s = summarizeCost(
      [line(1, "boot", "-1"), line(1, "boot", "abc"), line(0, "idle", "1"), line(3, "idle", "1"), { ...line(1, "boot", "1"), currency: "EUR" as "USD" }],
      [{ attempt: 1, accepted: 1, status: "failed" }, { attempt: 1, accepted: 0, status: "failed" }],
    );
    expect(s.problems.join("\n")).toMatch(/negative amount/);
    expect(s.problems.join("\n")).toMatch(/not a decimal/);
    expect(s.problems.join("\n")).toMatch(/attempt must be a positive integer/);
    expect(s.problems.join("\n")).toMatch(/attempt 3 has no recorded outcome/);
    expect(s.problems.join("\n")).toMatch(/unsupported currency EUR/);
    expect(s.problems.join("\n")).toMatch(/failed attempt cannot release accepted deliverables/);
    expect(s.problems.join("\n")).toMatch(/attempt 1 reported twice/);
  });

  it("is independent of line order", () => {
    const a = summarizeCost(LINES, ATTEMPTS);
    const b = summarizeCost(LINES.slice().reverse(), ATTEMPTS.slice().reverse());
    expect(b).toEqual(a);
  });
});

const OFFER: PilotOffer = {
  offerRef: "synthetic-gpu-offer", region: "synthetic-region-1", hardware: { accelerator: "synthetic-gpu-24gb", driver: "synthetic-driver-1" },
  datedOn: "2026-12-12", computePerHourUsd: "1.20", storageBoundUsd: "0.50", transferBoundUsd: "0.30", maxHours: 4, shutdownBy: "2026-12-12T18:00:00Z",
  imageDigest: "a".repeat(64), inputDigests: ["b".repeat(64)],
};
const APPROVED: PilotApproval = { offerFingerprint: offerFingerprint(OFFER), capUsd: "6.00", approvedBy: "owner (synthetic)" };

describe("pilot approval gate (#415)", () => {
  it("admits only an approved, fully estimated offer within the cap", () => {
    expect(pilotGate(OFFER, APPROVED)).toEqual({ estimateUsd: "5.6", admitted: true, nextUnmet: null, unmet: [] });
  });

  it("an offer whose tariff cannot be estimated blocks the approval record", () => {
    const g = pilotGate({ ...OFFER, computePerHourUsd: null }, APPROVED);
    expect(g).toMatchObject({ admitted: false, estimateUsd: null, nextUnmet: "estimate-compute" });
  });

  it("storage and transfer must be bounded before approval", () => {
    expect(pilotGate({ ...OFFER, storageBoundUsd: null }, APPROVED).nextUnmet).toBe("estimate-storage");
    expect(pilotGate({ ...OFFER, transferBoundUsd: null }, APPROVED).nextUnmet).toBe("estimate-transfer");
    // A cap that covers compute alone (4.80) but not storage and transfer (5.60) does not admit.
    expect(pilotGate(OFFER, { ...APPROVED, capUsd: "5.00" })).toMatchObject({ admitted: false, nextUnmet: "cap-covers-estimate" });
  });

  it("tooling never records an owner approval itself", () => {
    expect(pilotGate(OFFER, null).nextUnmet).toBe("owner-approval");
    expect(pilotGate(OFFER, { ...APPROVED, approvedBy: null }).nextUnmet).toBe("owner-approval");
  });

  it("a prior approved cap does not carry over to a materially changed offer", () => {
    for (const changed of [
      { ...OFFER, region: "synthetic-region-2" },
      { ...OFFER, hardware: { ...OFFER.hardware, driver: "synthetic-driver-2" } },
      { ...OFFER, computePerHourUsd: "1.21" },
      { ...OFFER, maxHours: 5 },
      { ...OFFER, imageDigest: "c".repeat(64) },
      { ...OFFER, inputDigests: ["d".repeat(64)] },
    ]) expect(pilotGate(changed, APPROVED)).toMatchObject({ admitted: false, nextUnmet: "offer-unchanged" });
    // Reordering inputs is not a material change.
    const two = { ...OFFER, inputDigests: ["b".repeat(64), "e".repeat(64)] };
    expect(offerFingerprint(two)).toBe(offerFingerprint({ ...two, inputDigests: two.inputDigests.slice().reverse() }));
  });

  it("one failing step names the next unmet step, in a fixed order", () => {
    const g = pilotGate({ ...OFFER, storageBoundUsd: null, region: "elsewhere" }, { ...APPROVED, approvedBy: null });
    expect(g.unmet).toEqual(["estimate-storage", "owner-approval", "offer-unchanged", "cap-covers-estimate"]);
    expect(g.nextUnmet).toBe("estimate-storage");
  });

  it("the running guard stops admitting work when the remaining cap is insufficient", () => {
    expect(admitNextAttempt("6.00", "4.70", 0, "1.30")).toEqual({ admit: true, reason: "within cap" });
    expect(admitNextAttempt("6.00", "4.70", 0, "1.31").admit).toBe(false);
    expect(admitNextAttempt("6.00", "1.00", 1, "0.01").reason).toMatch(/unknown/);
  });
});

describe("evidence boundaries (#415)", () => {
  it("CPU evidence cannot pass an accelerated target", () => {
    expect(acceleratedEvidence({ requested: "gpu", actual: "cuda", deviceName: "synthetic-gpu-24gb" }).counts).toBe(true);
    // A GPU VM running the CPU recipe, a silent software fallback, and an unrecorded backend all fail.
    expect(acceleratedEvidence({ requested: "cpu", actual: "cuda", deviceName: "synthetic-gpu-24gb" }).counts).toBe(false);
    expect(acceleratedEvidence({ requested: "gpu", actual: "llvmpipe", deviceName: "synthetic-gpu-24gb" }).counts).toBe(false);
    expect(acceleratedEvidence({ requested: "gpu", actual: "CPU", deviceName: null }).counts).toBe(false);
    expect(acceleratedEvidence({ requested: "gpu", actual: null, deviceName: "synthetic-gpu-24gb" }).counts).toBe(false);
    expect(acceleratedEvidence({ requested: "gpu", actual: "vulkan", deviceName: null }).counts).toBe(false);
  });

  it("the shareable summary carries no account, credential or node fields", () => {
    const shared = shareableSummary(summarizeCost(LINES, ATTEMPTS));
    expect(privateFields(shared)).toEqual([]);
    expect(JSON.stringify(shared)).not.toContain("node-synthetic-1");
    expect(privateFields({ run: { accountId: "x", nodes: [{ sshKey: "y", apiToken: "z" }] }, ok: 1 })).toEqual([
      "$.run.accountId", "$.run.nodes[0].sshKey", "$.run.nodes[0].apiToken",
    ]);
  });

  it("the hosted-model 25% margin never prices infrastructure", () => {
    // Retail exists only for catalog model units; the cost record has no retail field at all.
    const s = summarizeCost(LINES, ATTEMPTS) as unknown as Record<string, unknown>;
    expect(Object.keys(s).some((k) => /retail|price|margin/i.test(k))).toBe(false);
    const catalog = createCatalog([CLOUDFLARE_WORKERS_AI_2026_12_11]);
    const q = quote(catalog, { rateVersion: CLOUDFLARE_WORKERS_AI_2026_12_11.version, lines: [{ model: "synthetic-gpu-render", unit: "hour", quantity: 1, basis: "metered" }] });
    expect(q.public).toMatchObject({ status: "unavailable", reason: "unknown-model" });
  });
});
