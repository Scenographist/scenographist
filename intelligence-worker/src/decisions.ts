// The reviewer's own signature on an admission or a generation
// (SCENO-INT-35, #615), checked before the batch is stored.
//
// verify.ts proves who sent a request. It says nothing about the records
// inside: without this check a reviewer key could post an approval that names
// another reviewer, or one changed after it was signed, and its rights would
// be stored as current. The rules are those of verifyAdmission() in
// scripts/intelligence/admission.mjs, with one difference, for a revocation
// signed by a key that has been revoked since: see below.
// Contract: docs/intelligence/ingestion.md, "Signed decisions".

import { unsignedDigest } from '../../scripts/intelligence/schemas.mjs';
import { base64urlDecode, type PreparedRegistry } from './verify.ts';

export type DecisionProblem = 'principal-role-mismatch' | 'unknown-key' | 'revoked-key' | 'key-not-reviewer' | 'bad-signature';

const obj = (v: unknown): Record<string, unknown> => (v !== null && typeof v === 'object' ? (v as Record<string, unknown>) : {});

/** Why one admission or generation that passed its schema is not a reviewer's decision, or null. */
async function decisionProblem(kind: string, record: unknown, registry: PreparedRegistry): Promise<DecisionProblem | null> {
  const doc = obj(record);
  const reviewer = obj(doc.reviewer);
  if (kind === 'admission') {
    // A principal listed with one role must not hold a key registered under another: a producer
    // that is really a reviewer key would be approving its own evidence.
    for (const actor of [obj(doc.producer), reviewer]) {
      const entry = registry.keys.get(String(actor.principal));
      if (entry && entry.identity !== actor.role) return 'principal-role-mismatch';
    }
    // Nobody has decided yet: the record is unsigned and grants nothing.
    if (doc.state === 'pending-review') return null;
  }
  const signature = obj(doc.signature);
  const key = registry.keys.get(String(signature.keyId));
  if (!key) return 'unknown-key';
  // For an admission the schema already requires this key to be the named reviewer's (ACTOR_MISMATCH).
  if (key.identity !== 'reviewer') return 'key-not-reviewer';
  // A revocation only takes rights away, and an active reviewer key still has to send it. Refusing one
  // because its signing key was revoked in the meantime would leave the approval standing.
  if (key.status !== 'active' && !(kind === 'admission' && doc.state === 'revoked')) return 'revoked-key';
  const bytes = base64urlDecode(String(signature.value));
  if (!bytes || bytes.length !== 64) return 'bad-signature';
  const text = new TextEncoder().encode(unsignedDigest(doc));
  return (await crypto.subtle.verify({ name: 'Ed25519' }, key.key, bytes as Uint8Array<ArrayBuffer>, text)) ? null : 'bad-signature';
}

/** The first record of a valid batch that is not a reviewer's decision, by its 1-based line, or null. Other kinds carry no signature. */
export async function untrustedDecision(kind: string, records: readonly unknown[], registry: PreparedRegistry): Promise<{ line: number; code: DecisionProblem } | null> {
  if (kind !== 'admission' && kind !== 'generation') return null;
  for (let i = 0; i < records.length; i++) {
    const code = await decisionProblem(kind, records[i], registry);
    if (code) return { line: i + 1, code };
  }
  return null;
}
