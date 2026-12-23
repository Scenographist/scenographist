// Owner-signed replay approvals (SCENO-INT-21, #601; owner decision of
// 2026-12-22): the check that a dlq_replays row was signed by the owner.
//
// The approvals table is in INTEL_DB, which this Worker can write, so a row
// alone proves nothing. The owner signs each approval offline
// (scripts/intelligence/replay-approval.mjs) with an Ed25519 key whose
// private half never reaches the Worker, Cloudflare or this repository.
// Contract: docs/intelligence/queue-dlq.md, "Owner-approved replay".
//
// A test pins this file by digest (APPROVALS_SHA256 in test/binding-check.ts):
// setting or changing the key is a reviewed change.

import { base64urlDecode } from './verify.ts';

/**
 * The owner's approval key: the 32-byte Ed25519 public key, base64url without
 * padding. null until the owner sets it; until then every replay is refused.
 */
export const OWNER_APPROVAL_PUBLIC_KEY: string | null = null;

/** An approval counts for 7 days from its signed time: a restored old row, or one the owner has forgotten, replays nothing. */
export const APPROVAL_MAX_AGE_SECONDS = 7 * 86_400;
/** How far ahead the owner's clock may be. */
export const APPROVAL_CLOCK_SKEW_SECONDS = 300;

/** Names what is signed, so a signature made for anything else never counts as an approval. */
export const APPROVAL_SCHEME = 'sceno.intelligence.dlq-replay-approval/v2';
/** The database the approval is for (INTEL_DB in the resource plan). A second database with its own name needs its own value here, and then its own approvals. */
export const APPROVAL_DATABASE = 'sceno-intel-metadata';

export interface ReplayApproval {
  batchId: string;
  kind: string;
  seq: number;
  approvedAt: string;
  reason: string;
}

export type ApprovalRefusal = 'no-approval-key' | 'unsigned' | 'bad-signature' | 'expired' | 'not-yet-valid';

/** The text the owner signs. A JSON array: no value can run into the next one, whatever it contains. */
export function approvalText(a: ReplayApproval): string {
  return JSON.stringify([APPROVAL_SCHEME, APPROVAL_DATABASE, a.batchId, a.kind, a.seq, a.approvedAt, a.reason]);
}

/** Why an approval does not count, or null when the owner's key signed exactly these values within the last 7 days. `now` is in seconds. Never throws. */
export async function checkApproval(publicKey: string | null, a: ReplayApproval, signature: string | null, now: number): Promise<ApprovalRefusal | null> {
  if (publicKey === null) return 'no-approval-key';
  if (signature === null) return 'unsigned';
  try {
    const bytes = base64urlDecode(signature);
    if (!bytes || bytes.length !== 64) return 'bad-signature';
    const key = await crypto.subtle.importKey('jwk', { kty: 'OKP', crv: 'Ed25519', x: publicKey }, { name: 'Ed25519' }, false, ['verify']);
    const valid = await crypto.subtle.verify({ name: 'Ed25519' }, key, bytes as Uint8Array<ArrayBuffer>, new TextEncoder().encode(approvalText(a)));
    if (!valid) return 'bad-signature';
    const age = now - Date.parse(a.approvedAt) / 1000;
    if (age < -APPROVAL_CLOCK_SKEW_SECONDS) return 'not-yet-valid';
    // Written so that a time that is not a number is refused.
    return age <= APPROVAL_MAX_AGE_SECONDS ? null : 'expired';
  } catch {
    return 'bad-signature';
  }
}
