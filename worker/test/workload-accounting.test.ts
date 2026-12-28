import { env } from "cloudflare:test";
import { expect, it } from "vitest";
import { projectWorkloadCost, type ProjectWorkload } from "../../shared/pricing/project-workload";
import { reconcileWorkspaceJob, reserveWorkspaceCredits, workspaceCreditBalance } from "../services/workspace-credits";
import { json, registerUser, requestAs, resetDatabase } from "./helpers";

const terminalAt = "2026-01-01T11:00:00.000Z";
const quote = { id: "fixture-quote", version: "fixture-v2", capMicrocredits: 4_000_000 };
const accepted = { kind: "accepted", providerOperationId: "fixture-provider", finishedAt: terminalAt, actualMicrocredits: 2_000_000 } as const;

it("charges only a current accepted terminal job with observed usage, once", async () => {
  await resetDatabase();
  const user = await registerUser("terminal-accounting@example.test");
  await env.DB.prepare("INSERT INTO workspace_credit_wallets VALUES (?, ?)").bind(user.id, quote.capMicrocredits).run();
  await env.DB.prepare("INSERT INTO generation_jobs (id,user_id,kind,prompt,status) VALUES (?, ?, 'dress', 'Fixture', 'running')").bind("job", user.id).run();
  expect(await reserveWorkspaceCredits(env.DB, user.id, "job", quote)).toBe("reserved");
  expect(await reserveWorkspaceCredits(env.DB, user.id, "other-job", quote)).toBe("insufficient");
  expect(await reconcileWorkspaceJob(env.DB, user.id, "job", "event", quote, accepted)).toBe("stale-evidence");
  await env.DB.prepare("UPDATE generation_jobs SET status='succeeded',provider_job_id=?,finished_at=?,r2_key=? WHERE id=? AND status='running'")
    .bind(accepted.providerOperationId, terminalAt, "fixture-admitted", "job").run();
  expect(await reconcileWorkspaceJob(env.DB, user.id, "job", "event", quote, { kind: "usage-pending" })).toBe("pending");
  expect(await workspaceCreditBalance(env.DB, user.id)).toEqual({ available: 0, reserved: quote.capMicrocredits, spent: 0 });
  expect(await reconcileWorkspaceJob(env.DB, user.id, "job", "event", quote, { ...accepted, providerOperationId: "late-attempt" })).toBe("stale-evidence");
  const concurrent = await Promise.all([1, 2].map(() => reconcileWorkspaceJob(env.DB, user.id, "job", "event", quote, accepted)));
  expect(concurrent.sort()).toEqual(["settled", "unchanged"]);
  expect(await reconcileWorkspaceJob(env.DB, user.id, "job", "event", quote, accepted)).toBe("unchanged");
  expect(await reconcileWorkspaceJob(env.DB, user.id, "job", "event", { ...quote, version: "changed" }, accepted)).toBe("conflict");
  expect(await workspaceCreditBalance(env.DB, user.id)).toEqual({ available: 2_000_000, reserved: 0, spent: 2_000_000 });
  const refused = await requestAs(user, "/api/jobs/job/cancel", json("POST", {}));
  expect(refused.status).toBe(409);
});

it("requires cancellation evidence even when the provider ID and start time are absent", async () => {
  await resetDatabase();
  const user = await registerUser("cancel-accounting@example.test");
  await env.DB.prepare("INSERT INTO workspace_credit_wallets VALUES (?, 12000000)").bind(user.id).run();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO generation_jobs (id,user_id,kind,prompt,status) VALUES ('queued', ?, 'dress', 'Fixture', 'queued')").bind(user.id),
    env.DB.prepare("INSERT INTO generation_jobs (id,user_id,kind,prompt,status) VALUES ('running', ?, 'dress', 'Fixture', 'running')").bind(user.id),
    env.DB.prepare("INSERT INTO generation_jobs (id,user_id,kind,prompt,status,finished_at) VALUES ('historical', ?, 'dress', 'Fixture', 'cancelled', ?)").bind(user.id, terminalAt),
  ]);
  for (const id of ["queued", "running", "historical"]) {
    expect(await reserveWorkspaceCredits(env.DB, user.id, id, quote)).toBe("reserved");
    const res = await requestAs(user, `/api/jobs/${id}/cancel`, json("POST", {}));
    expect(res.status).toBe(200);
    const row = await env.DB.prepare("SELECT finished_at FROM generation_jobs WHERE id=?").bind(id).first<{ finished_at: string }>();
    expect(await reconcileWorkspaceJob(env.DB, user.id, id, `event-${id}`, quote, {
      kind: "cancelled-before-start", finishedAt: row!.finished_at,
    })).toBe(id === "queued" ? "conflict" : "stale-evidence"); // cancelling the queued one already settled it
    expect(await reconcileWorkspaceJob(env.DB, user.id, id, "late-accepted", quote, { ...accepted, finishedAt: row!.finished_at })).not.toBe("settled");
  }
  expect(await workspaceCreditBalance(env.DB, user.id)).toEqual({ available: 4_000_000, reserved: 8_000_000, spent: 0 });
});

const units = ["worker-cpu-ms", "worker-subrequest", "d1-row", "r2-byte-day", "r2-operation", "egress-byte",
  "repair-minute", "support-minute", "refund-cent"] as const;
const workload: ProjectWorkload = {
  fixture: "fixture-project-v1", projectRevision: 4, objects: 300, environment: "synthetic", authority: "synthetic",
  sampledOn: "2026-01-03", metrics: { browserFrameMs: 20, r2Operations: 60, workerCpuMs: null },
  tariff: { version: "fixture-usd-v1", datedOn: "2026-01-02", kind: "fixture", rates: units.map(unit => ({ unit, usdPerUnit: "0.01", source: "synthetic" })) },
  attempts: ["normal", "burst", "backlog", "interrupted"].map((scenario, i) => ({
    id: `attempt-${i}`, scenario: scenario as ProjectWorkload["attempts"][number]["scenario"],
    outcome: i < 2 ? "accepted" : i === 2 ? "failed" : "interrupted",
    usage: units.map(unit => ({ unit, quantity: 1 })),
  })),
};

it("costs failed and interrupted starts, keeps refunds separate and names unmeasured quantities", () => {
  const report = projectWorkloadCost(workload);
  expect(report).toMatchObject({ evidence: "synthetic", tariffVersion: "fixture-usd-v1", started: 4, accepted: 2,
    knownOperatingUsd: "0.32", knownRefundsUsd: "0.04", knownUnsuccessfulUsd: "0.16",
    cashImpactPerStartedUsd: "0.09", cashImpactPerAcceptedUsd: "0.18",
  });
  expect(report.unmeasured).toContain("workerCpuMs");
  const incomplete = structuredClone(workload);
  incomplete.attempts[3].usage[0].quantity = null;
  expect(projectWorkloadCost(incomplete)).toMatchObject({
    cashImpactPerAcceptedUsd: null, cashImpactPerStartedUsd: null,
    unpriced: [{ attempt: "attempt-3", unit: "worker-cpu-ms" }],
  });
});

it("accounts for refusal overhead without treating it as a started job", () => {
  const refused = structuredClone(workload);
  refused.attempts = [{ ...refused.attempts[0], outcome: "rejected" }];
  expect(projectWorkloadCost(refused)).toMatchObject({
    requested: 1, started: 0, accepted: 0, knownOperatingUsd: "0.08",
    cashImpactPerStartedUsd: null, cashImpactPerAcceptedUsd: null,
  });
});
