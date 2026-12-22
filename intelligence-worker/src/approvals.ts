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

/** Names what is signed, so a signature made for anything else never counts as an approval. */
export const APPROVAL_SCHEME = 'sceno.intelligence.dlq-replay-approval/v1';

export interface ReplayApproval {
  batchId: string;
  kind: string;
  seq: number;
  approvedAt: string;
  reason: string;
}

export type ApprovalRefusal = 'no-approval-key' | 'unsigned' | 'bad-signature';

/** The text the owner signs. A JSON array: no value can run into the next one, whatever it contains. */
export function approvalText(a: ReplayApproval): string {
  return JSON.stringify([APPROVAL_SCHEME, a.batchId, a.kind, a.seq, a.approvedAt, a.reason]);
}

/** Why an approval does not count, or null when the owner's key signed exactly these values. Never throws. */
export async function checkApproval(publicKey: string | null, a: ReplayApproval, signature: string | null): Promise<ApprovalRefusal | null> {
  if (publicKey === null) return 'no-approval-key';
  if (signature === null) return 'unsigned';
  try {
    const bytes = base64urlDecode(signature);
    if (!bytes || bytes.length !== 64) return 'bad-signature';
    const key = await crypto.subtle.importKey('jwk', { kty: 'OKP', crv: 'Ed25519', x: publicKey }, { name: 'Ed25519' }, false, ['verify']);
    const valid = await crypto.subtle.verify({ name: 'Ed25519' }, key, bytes as Uint8Array<ArrayBuffer>, new TextEncoder().encode(approvalText(a)));
    return valid ? null : 'bad-signature';
  } catch {
    return 'bad-signature';
  }
}
