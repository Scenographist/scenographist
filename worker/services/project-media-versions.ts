import { MAX_PROJECT_FILE_BYTES } from "../../shared/files";
import type { Env } from "../env";
import { ApiError, notFound } from "../lib/errors";
import {
  decideProjectMedia, projectMediaDigest, type FileVerifier, type MediaApproval,
  type MediaPurpose, type MediaVersion,
} from "./project-media-policy";
import {
  inspectStagedProjectMedia, prepareProjectMedia, readStagedProjectMedia, stagedMediaKey, writeStagedProjectMedia, type MediaIntake,
} from "./project-quarantine";

type Storage = Pick<Env, "DB" | "BUCKET">;
type State = "staging" | "pending" | "verifying" | "unavailable" | "released" | "rejected" | "revoked";

export interface ProjectMediaPolicy {
  version: string;
  verifier: string;
  maxBytes: number;
  mediaTypes: readonly string[];
  timeoutMs: number;
}

interface VersionRow {
  digest: string;
  byte_length: number;
  policy_version: string;
  verifier: string;
  media_type: string | null;
  state: State;
  attempts: number;
  lease_until: number | null;
  created_at: number;
  updated_at: number;
}

const identity = "project_id = ? AND tenant_id = ? AND source_id = ? AND revision = ?";
const ownership = "EXISTS (SELECT 1 FROM projects p WHERE p.id = project_media_versions.project_id AND p.user_id = project_media_versions.tenant_id)";
const keys = (scope: MediaIntake) => [scope.projectId, scope.tenantId, scope.sourceId, scope.revision] as const;
export const MAX_ATTEMPTS = 3;
const LEASE_GRACE_MS = 30_000;

function validatePolicy(policy: ProjectMediaPolicy) {
  if (!policy.version || !policy.verifier || !Number.isSafeInteger(policy.maxBytes) ||
    policy.maxBytes < 1 || policy.maxBytes > MAX_PROJECT_FILE_BYTES ||
    !Number.isSafeInteger(policy.timeoutMs) || policy.timeoutMs < 1 || policy.timeoutMs > 30_000 ||
    !policy.mediaTypes.length || policy.mediaTypes.some(type => !/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(type))) {
    throw new Error("Invalid project media policy");
  }
}

async function ownedVersion(env: Storage, scope: MediaIntake) {
  const row = await env.DB.prepare(`SELECT * FROM project_media_versions WHERE ${identity} AND ${ownership}`)
    .bind(...keys(scope)).first<VersionRow>();
  if (!row) throw notFound("Media version not found");
  return row;
}

const matches = (row: VersionRow, policy: ProjectMediaPolicy) =>
  row.policy_version === policy.version && row.verifier === policy.verifier && row.byte_length <= policy.maxBytes;

function assertVersion(row: VersionRow, version: MediaVersion) {
  if (row.digest !== version.digest) throw notFound("Media version not found");
}

function describe(version: MediaVersion, row: VersionRow) {
  return {
    version, state: row.state, attempts: row.attempts, bytes: row.byte_length, mediaType: row.media_type,
    policyVersion: row.policy_version, verifier: row.verifier, createdAt: row.created_at, updatedAt: row.updated_at,
  };
}

/** Internal owner intake. Each revision binds its first digest and policy. */
export async function stageProjectMediaVersion(
  env: Storage, scope: MediaIntake, bytes: Uint8Array, policy: ProjectMediaPolicy, expectedDigest?: string,
) {
  validatePolicy(policy);
  if (Object.values(scope).some(value => typeof value !== "string" || !value || value.length > 200)) {
    throw new ApiError(422, "Invalid media version identity");
  }
  const prepared = await prepareProjectMedia(scope, bytes, policy.maxBytes);
  if (!prepared) throw new ApiError(422, "Invalid media version or upload length");
  const { version } = prepared;
  if (expectedDigest !== undefined && version.digest !== expectedDigest) {
    throw new ApiError(422, "Upload checksum does not match the file");
  }
  const time = Date.now();
  await env.DB.prepare(`
    INSERT INTO project_media_versions (project_id,tenant_id,source_id,revision,digest,byte_length,
      policy_version,verifier,state,created_at,updated_at)
    SELECT id,user_id,?,?,?,?,?,?,'staging',?,? FROM projects WHERE id = ? AND user_id = ?
    ON CONFLICT(project_id,tenant_id,source_id,revision) DO NOTHING
  `).bind(
    scope.sourceId, scope.revision, version.digest, prepared.bytes.byteLength, policy.version, policy.verifier,
    time, time, scope.projectId, scope.tenantId,
  ).run();
  const existing = await ownedVersion(env, scope);
  if (existing.digest !== version.digest || !matches(existing, policy)) {
    throw new ApiError(409, "This revision already has a different file or policy");
  }
  // A retry between the D1 insert and R2 acknowledgement repeats a conditional write,
  // and so does one whose unchecked copy is gone: without it every check would fail.
  if (existing.state === "staging" || ((existing.state === "pending" || existing.state === "unavailable")
    && !(await env.BUCKET.head(await stagedMediaKey(version))))) await writeStagedProjectMedia(env, prepared);
  if (existing.state !== "staging") return describe(version, existing);
  await env.DB.prepare(`
    UPDATE project_media_versions SET state = 'pending', updated_at = ?
    WHERE ${identity} AND digest = ? AND state = 'staging' AND ${ownership}
  `).bind(Date.now(), ...keys(scope), version.digest).run();
  return describe(version, await ownedVersion(env, scope));
}

/** A persisted attempt number fences late results, including results after revocation. */
export async function verifyProjectMediaVersion(env: Storage, version: MediaVersion, policy: ProjectMediaPolicy, scanner?: FileVerifier) {
  validatePolicy(policy);
  const existing = await ownedVersion(env, version);
  assertVersion(existing, version);
  if (!matches(existing, policy)) throw new ApiError(409, "Media version needs the current verification policy");

  const time = Date.now();
  const attempt = await env.DB.prepare(`
    UPDATE project_media_versions
    SET state = 'verifying', attempts = attempts + 1, lease_until = ?, updated_at = ?
    WHERE ${identity} AND digest = ? AND attempts < ? AND ${ownership}
      AND (state IN ('pending','unavailable') OR (state = 'verifying' AND lease_until <= ?))
    RETURNING attempts
  `).bind(time + policy.timeoutMs + LEASE_GRACE_MS, time, ...keys(version), version.digest, MAX_ATTEMPTS, time)
    .first<{ attempts: number }>();
  if (!attempt) {
    await env.DB.prepare(`
      UPDATE project_media_versions SET state = 'unavailable', lease_until = NULL, updated_at = ?
      WHERE ${identity} AND digest = ? AND attempts = ? AND state = 'verifying' AND lease_until <= ? AND ${ownership}
    `).bind(time, ...keys(version), version.digest, MAX_ATTEMPTS, time).run();
    return describe(version, await ownedVersion(env, version));
  }

  const verification = await inspectStagedProjectMedia(env, version, {
    maxBytes: existing.byte_length, requiredVerifier: policy.verifier, timeoutMs: policy.timeoutMs, scanner,
  }).catch(() => null);
  const detected = verification?.detectedMediaType;
  const mediaType = verification?.verdict === "clean" && detected && policy.mediaTypes.includes(detected) ? detected : null;
  const state = mediaType ? "released" : verification?.verdict === "rejected" || verification?.verdict === "clean"
    ? "rejected" : "unavailable";
  const finished = Date.now();
  await env.DB.prepare(`
    UPDATE project_media_versions SET state = ?, media_type = ?, lease_until = NULL, updated_at = ?
    WHERE ${identity} AND digest = ? AND state = 'verifying' AND attempts = ? AND lease_until > ? AND ${ownership}
  `).bind(state, mediaType, finished, ...keys(version), version.digest, attempt.attempts, finished).run();
  return describe(version, await ownedVersion(env, version));
}

export async function revokeProjectMediaVersion(env: Storage, version: MediaVersion) {
  assertVersion(await ownedVersion(env, version), version);
  await env.DB.prepare(`
    UPDATE project_media_versions SET state = 'revoked', lease_until = NULL, updated_at = ?
    WHERE ${identity} AND digest = ? AND state <> 'revoked' AND ${ownership}
  `).bind(Date.now(), ...keys(version), version.digest).run();
  return describe(version, await ownedVersion(env, version));
}

/** Approval records must come from the caller's authoritative private store. */
export async function readReleasedProjectMediaVersion(
  env: Storage, version: MediaVersion, policy: ProjectMediaPolicy,
  access: { approvals: readonly MediaApproval[]; purpose: MediaPurpose; audience: string; venue: string },
) {
  validatePolicy(policy);
  const requireRelease = async () => {
    const row = await ownedVersion(env, version);
    assertVersion(row, version);
    const verdict = decideProjectMedia({
      ...access, grant: { tenantId: version.tenantId, projectId: version.projectId, role: "owner", expiresAt: null, withdrawn: false },
      media: version, action: "range-read", verifier: policy.verifier, now: Date.now(),
      verification: row.state === "released" ? { ...version, verifier: row.verifier, verdict: "clean" } : undefined,
    });
    if (!matches(row, policy) || !row.media_type || !policy.mediaTypes.includes(row.media_type) || verdict !== "allowed") {
      throw new ApiError(409, "Media version is unavailable for this purpose");
    }
    return { bytes: row.byte_length, mediaType: row.media_type };
  };
  const expected = await requireRelease();
  const object = await readStagedProjectMedia(env, version, expected.bytes);
  if (object.state !== "present" || object.bytes.byteLength !== expected.bytes || await projectMediaDigest(object.bytes) !== version.digest) {
    throw new ApiError(409, "Verified media bytes are unavailable");
  }
  // Recheck after async storage work so a concurrent revoke fences this read.
  await requireRelease();
  return { bytes: object.bytes, mediaType: expected.mediaType };
}
