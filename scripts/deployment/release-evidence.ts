/** Offline receipt qualification. This module performs no network operations. */
import { verifiedJsonMember, type TrustedEvidence, type VerifiedEvidenceOrigin } from "../intelligence/verified-member.mjs";
import {
  canonical, historyAt, identityReceipt, KINDS, MODE, RECEIPT_SCHEMA, receiptDigest, validateReceipt,
  type HealthReceipt, type IdentityReceipt, type Receipt,
} from "./receipt";

const SCHEMA = "sceno.intelligence.release-evidence/v1";
const OBSERVATION = "sceno.intelligence.deployment-observation/v1";
const SHA = /^[0-9a-f]{40}$/;
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const TARGET = { staging: "preview", production: "production" } as const;

type Environment = "staging" | "production";
type Operation = "deploy" | "rollback";
type Health = Pick<HealthReceipt, "outcome" | "code" | "checks" | "releasePair">;
type Build = IdentityReceipt["build"];

/** Separately obtained release metadata. The artifact itself cannot supply these facts. */
export interface TrustedDeployment extends TrustedEvidence {
  environment: Environment;
  operation: Operation;
  deploymentId: string;
  observedAt: string;
  fromCommit: string | null;
  build: Build;
  execution: "observed";
}

export interface ObservedReleaseEvidence {
  schema: typeof SCHEMA;
  evidence: Environment;
  qualification: "verified" | "failed" | "inconclusive";
  target: "preview" | "production";
  operation: Operation;
  deploymentId: string;
  observedAt: string;
  fromCommit: string | null;
  identity: { commit: string; build: Build; migrations: IdentityReceipt["migrations"] };
  health: Health;
  provenance: VerifiedEvidenceOrigin;
  digest: string;
}

function closed(value: unknown, fields: string[]): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === fields.length && fields.every((name) => Object.hasOwn(value, name));
}

/**
 * The existing validator checks only the shared check/result shape here.
 * Fixture provenance is never used for the observed output's classification.
 */
function validHealth(value: unknown, target: string, release: string): boolean {
  return closed(value, ["outcome", "code", "checks", "releasePair"]) &&
    validateReceipt(seal({ schema: RECEIPT_SCHEMA, mode: MODE, kind: "health", release, environment: target, origin: "loopback", ...value })).length === 0 &&
    !(value.outcome === "passed" && value.releasePair === "incompatible");
}

const qualify = (health: Health): ObservedReleaseEvidence["qualification"] =>
  health.outcome === "failed" ? "failed"
    : health.releasePair === "compatible" && health.checks.hydration === "passed" ? "verified" : "inconclusive";

const seal = <T extends Record<string, unknown>>(body: T) => ({ ...body, digest: receiptDigest(body) });

/** A local receipt always remains simulated, even when it used production-like configuration. */
export function simulatedReleaseEvidence(receipt: Receipt) {
  if (validateReceipt(receipt).length) throw new Error("invalid simulation receipt");
  return seal({
    schema: SCHEMA, evidence: "simulated" as const, qualification: "fixture-only" as const,
    kind: receipt.kind, sourceReceipt: receipt.digest,
  });
}

/** Verify an already collected observation against trusted release and CI metadata. */
export function observedReleaseEvidence(
  root: string,
  input: { manifest: unknown; bytes: Uint8Array },
  trusted: TrustedDeployment,
): ObservedReleaseEvidence {
  if (!trusted || trusted.execution !== "observed" ||
    (trusted.environment !== "staging" && trusted.environment !== "production") ||
    (trusted.operation !== "deploy" && trusted.operation !== "rollback") ||
    typeof trusted.deploymentId !== "string" || !ID.test(trusted.deploymentId) ||
    typeof trusted.observedAt !== "string" || !Number.isFinite(Date.parse(trusted.observedAt)) ||
    new Date(trusted.observedAt).toISOString() !== trusted.observedAt ||
    (trusted.operation === "rollback"
      ? typeof trusted.fromCommit !== "string" || !SHA.test(trusted.fromCommit) || trusted.fromCommit === trusted.testedSha
      : trusted.fromCommit !== null)) throw new Error("trusted deployment identity is incomplete");

  const { document, provenance } = verifiedJsonMember(input, trusted);
  const names = ["schema", "repository", "testedSha", "environment", "operation", "deploymentId", "observedAt", "fromCommit", "build", "health"];
  if (!closed(document, names) || document.schema !== OBSERVATION) throw new Error("invalid deployment observation");
  for (const field of ["repository", "testedSha", "environment", "operation", "deploymentId", "observedAt", "fromCommit"] as const)
    if (document[field] !== trusted[field]) throw new Error("deployment observation origin mismatch");
  if (!closed(document.build, ["buildId", "entry", "entrySha256"]) || canonical(document.build) !== canonical(trusted.build))
    throw new Error("deployment build mismatch");
  if (!closed(document.health, ["outcome", "code", "checks", "releasePair"])) throw new Error("invalid deployment health");
  const target = TARGET[trusted.environment];
  const history = historyAt(root, trusted.testedSha, target);
  if (history.commit !== trusted.testedSha) throw new Error("invalid tested release revision");
  if (trusted.fromCommit && historyAt(root, trusted.fromCommit, target).commit !== trusted.fromCommit) throw new Error("invalid previous release revision");
  const { commit, build, migrations, digest } = identityReceipt(history.commit, trusted.build, history);

  if (!validHealth(document.health, target, digest)) throw new Error("invalid deployment health");
  const health = document.health as Health;
  const qualification = qualify(health);
  return seal({
    schema: SCHEMA, evidence: trusted.environment, qualification, target, operation: trusted.operation,
    deploymentId: trusted.deploymentId, observedAt: trusted.observedAt, fromCommit: trusted.fromCommit,
    identity: { commit, build, migrations }, health, provenance,
  } satisfies Omit<ObservedReleaseEvidence, "digest">);
}

const text = (pattern: RegExp, value: unknown): value is string => typeof value === "string" && pattern.test(value);

/**
 * Problem codes for a stored release-evidence document; empty when it is
 * consistent. It recomputes the digest and the qualification, and refuses a
 * simulation that carries observed fields or an observation that lost its
 * provenance. It cannot tell an invented observation from a real one: for
 * that, run observedReleaseEvidence() again on the artifact and trusted metadata.
 */
export function validateReleaseEvidence(value: unknown): string[] {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return ["not-an-object"];
  const v = value as Record<string, unknown>;
  const problems: string[] = [];
  const need = (ok: boolean, code: string) => { if (!ok) problems.push(code); };
  need(v.schema === SCHEMA, "schema");
  need(text(SHA256, v.digest) && receiptDigest(v) === v.digest, "digest");
  if (v.evidence === "simulated") {
    need(closed(v, ["schema", "evidence", "qualification", "kind", "sourceReceipt", "digest"]), "fields");
    need(v.qualification === "fixture-only", "qualification");
    need((KINDS as readonly unknown[]).includes(v.kind), "kind");
    need(text(SHA256, v.sourceReceipt), "source-receipt");
    return problems;
  }
  if (v.evidence !== "staging" && v.evidence !== "production") return [...problems, "evidence"];
  need(closed(v, ["schema", "evidence", "qualification", "target", "operation", "deploymentId", "observedAt", "fromCommit", "identity", "health", "provenance", "digest"]), "fields");
  need(v.target === TARGET[v.evidence], "target");
  need(text(ID, v.deploymentId), "deployment-id");
  need(typeof v.observedAt === "string" && Number.isFinite(Date.parse(v.observedAt)) && new Date(v.observedAt).toISOString() === v.observedAt, "observed-at");
  const identity = closed(v.identity, ["commit", "build", "migrations"]) ? v.identity : null;
  const sealed = identity && seal({ schema: RECEIPT_SCHEMA, mode: MODE, kind: "identity", ...identity });
  need(sealed !== null && validateReceipt(sealed).length === 0, "identity");
  need(v.operation === "deploy" ? v.fromCommit === null
    : v.operation === "rollback" && text(SHA, v.fromCommit) && v.fromCommit !== identity?.commit, "operation");
  if (validHealth(v.health, TARGET[v.evidence], "0".repeat(64))) need(v.qualification === qualify(v.health as Health), "qualification");
  else problems.push("health");
  const p = v.provenance;
  const workflow = closed(p, ["repository", "testedSha", "workflow", "artifact", "manifestDigest", "member", "memberDigest"]) &&
    closed(p.workflow, ["path", "runId", "runAttempt", "job"]) && closed(p.artifact, ["name"]) ? p.workflow : null;
  const from = p as Record<string, any>;
  need(workflow !== null && text(/^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/, from.repository) && from.testedSha === identity?.commit &&
    text(/^\.github\/workflows\/[A-Za-z0-9._-]{1,100}\.ya?ml$/, workflow.path) && text(/^\d{1,20}$/, workflow.runId) &&
    Number.isSafeInteger(workflow.runAttempt) && (workflow.runAttempt as number) >= 1 && text(/^[A-Za-z0-9_-]{1,100}$/, workflow.job) &&
    text(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/, from.artifact.name) && text(/^(?!.*(?:^|\/)\.{0,2}(?:\/|$))[A-Za-z0-9._@+/-]{1,400}$/, from.member) &&
    text(SHA256, from.manifestDigest) && text(SHA256, from.memberDigest), "provenance");
  return problems;
}
