/** Offline receipt qualification. This module performs no network operations. */
import { verifiedJsonMember, type TrustedEvidence, type VerifiedEvidenceOrigin } from "../intelligence/verified-member.mjs";
import {
  canonical, historyAt, identityReceipt, MODE, RECEIPT_SCHEMA, receiptDigest, validateReceipt,
  type HealthReceipt, type IdentityReceipt, type Receipt,
} from "./receipt";

const SCHEMA = "sceno.intelligence.release-evidence/v1";
const OBSERVATION = "sceno.intelligence.deployment-observation/v1";
const SHA = /^[0-9a-f]{40}$/;
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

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
  const target = trusted.environment === "staging" ? "preview" : "production";
  const history = historyAt(root, trusted.testedSha, target);
  if (history.commit !== trusted.testedSha) throw new Error("invalid tested release revision");
  if (trusted.fromCommit && historyAt(root, trusted.fromCommit, target).commit !== trusted.fromCommit) throw new Error("invalid previous release revision");
  const { commit, build, migrations, digest } = identityReceipt(history.commit, trusted.build, history);

  // The existing validator checks only the shared check/result shape here.
  // Fixture provenance is never used for the observed output's classification.
  const healthCheck = seal({
    schema: RECEIPT_SCHEMA, mode: MODE, kind: "health",
    release: digest, environment: target, origin: "loopback", ...document.health,
  });
  if (validateReceipt(healthCheck).length ||
    (document.health.outcome === "passed" && document.health.releasePair === "incompatible"))
    throw new Error("invalid deployment health");
  const health = document.health as Health;
  const qualification = health.outcome === "failed" ? "failed" as const
    : health.releasePair === "compatible" && health.checks.hydration === "passed" ? "verified" as const
    : "inconclusive" as const;
  return seal({
    schema: SCHEMA, evidence: trusted.environment, qualification, target, operation: trusted.operation,
    deploymentId: trusted.deploymentId, observedAt: trusted.observedAt, fromCommit: trusted.fromCommit,
    identity: { commit, build, migrations }, health, provenance,
  } satisfies Omit<ObservedReleaseEvidence, "digest">);
}
