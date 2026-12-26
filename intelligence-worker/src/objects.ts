// Content-addressed evidence storage (SCENO-INT-22, #602). Private binding only.
import { readVerifiedQuarantine, type ProcessOutcome } from './queue.ts';
import type { OutboxMessage } from './metadata.ts';
import { readKillSwitch, type D1Like, type R2Readable } from './stores.ts';
import { sha256Hex } from './verify.ts';
import { parseJsonl } from '../../scripts/intelligence/bounded-input.mjs';
import { recordDigest } from '../../scripts/intelligence/schemas.mjs';

const SHA256 = /^[a-f0-9]{64}$/;
export const EVIDENCE_PREFIX = 'objects/sha256/';
export const EVIDENCE_MAX_BYTES = 1_048_576;

/** The verified bucket capability has no delete operation. */
export type VerifiedObjectBucket = Pick<R2Readable, 'get' | 'put' | 'list'>;

export function evidenceKey(digest: string): string {
  if (!SHA256.test(digest)) throw new TypeError('invalid evidence digest');
  return `${EVIDENCE_PREFIX}${digest}.jsonl`;
}

/** A conditional loser must prove the stored bytes still match the content address. */
export async function writeEvidence(bucket: VerifiedObjectBucket, digest: string, bytes: Uint8Array): Promise<boolean> {
  const key = evidenceKey(digest);
  if (bytes.byteLength > EVIDENCE_MAX_BYTES) return false;
  const contents = Uint8Array.from(bytes);
  if ((await sha256Hex(contents)) !== digest) return false;
  const created = await bucket.put(key, contents, {
    onlyIf: { etagDoesNotMatch: '*' },
    httpMetadata: { contentType: 'application/octet-stream' },
  });
  if (created !== null) return true;
  const stored = await bucket.get(key);
  if (!stored) throw new Error('evidence disappeared during verification');
  if (stored.size !== undefined && stored.size !== bytes.byteLength) return false;
  const existing = new Uint8Array(await stored.arrayBuffer());
  return existing.byteLength === bytes.byteLength && (await sha256Hex(existing)) === digest;
}

/** The existing consumer marks a batch processed only after this succeeds. */
export async function promoteVerified(
  db: D1Like, quarantine: R2Readable, bucket: VerifiedObjectBucket, message: OutboxMessage,
): Promise<ProcessOutcome> {
  const input = await readVerifiedQuarantine(quarantine, message, EVIDENCE_MAX_BYTES);
  if (!input.ok) return input;
  try {
    if ((await readKillSwitch(db)).engaged) return { ok: false, permanent: false, code: 'kill-switch-engaged' };
    return await writeEvidence(bucket, message.batchId, input.bytes)
      ? { ok: true }
      : { ok: false, permanent: true, reason: 'digest-mismatch' };
  } catch {
    return { ok: false, permanent: false, code: 'verified-store-unavailable' };
  }
}

export interface EvidenceRef {
  repository: string;
  kind: string;
  digest: string;
}

const isRevoked = (db: D1Like, ref: EvidenceRef) => db
  // A legacy revocation with no subject projection makes reads for that repository fail closed.
  .prepare(
    'SELECT 1 AS revoked FROM evidence_revocations WHERE repository = ?1 AND subject_kind = ?2 AND subject_digest = ?3 ' +
    "UNION ALL SELECT 1 FROM ingestion_records r WHERE r.kind = 'admission' AND r.record_state = 'revoked' AND lower(r.repository) = ?1 " +
    'AND NOT EXISTS (SELECT 1 FROM evidence_revocations v WHERE v.batch_id = r.batch_id AND v.line = r.line) LIMIT 1',
  )
  .bind(ref.repository.toLowerCase(), ref.kind, ref.digest)
  .first();

/**
 * Internal lookup for a caller that already holds the current reviewer read
 * permission. Returns the individual record, never the entire batch. The
 * existing admission, generation and epoch checks still apply to any use.
 */
export async function readVerifiedRecord(db: D1Like, bucket: VerifiedObjectBucket, ref: EvidenceRef): Promise<unknown | null> {
  if (!SHA256.test(ref.digest) || await isRevoked(db, ref)) return null;
  const row = await db.prepare(
    "SELECT r.batch_id, r.line FROM ingestion_records r JOIN batch_lifecycle l ON l.batch_id = r.batch_id AND l.kind = r.kind AND l.state = 'processed' " +
    'WHERE lower(r.repository) = ?1 AND r.kind = ?2 AND r.record_digest = ?3 ORDER BY r.batch_id, r.line LIMIT 1',
  ).bind(ref.repository.toLowerCase(), ref.kind, ref.digest).first<{ batch_id: string; line: number }>();
  if (!row) return null;
  const body = await bucket.get(evidenceKey(row.batch_id));
  if (!body || (body.size !== undefined && body.size > EVIDENCE_MAX_BYTES)) return null;
  const bytes = new Uint8Array(await body.arrayBuffer());
  if (bytes.byteLength > EVIDENCE_MAX_BYTES || (await sha256Hex(bytes)) !== row.batch_id) return null;
  const record = parseJsonl(bytes)[row.line - 1];
  if (!record || recordDigest(record) !== ref.digest || await isRevoked(db, ref)) return null;
  return record;
}

export const RETENTION_CRON = '41 4 * * 0';

export interface RetentionPolicy {
  contract: 'sceno.intelligence.retention-report/v1';
  quarantineMaxAgeSeconds: number;
  evidenceMaxAgeSeconds: number;
}

async function ageSummary(bucket: Pick<R2Readable, 'list'>, prefix: string, now: number, maxAge: number | null) {
  let objects = 0;
  let pastReviewAge = 0;
  let oldestAgeSeconds: number | null = null;
  let cursor: string | undefined;
  // Bound the weekly report even if a bucket contains an unexpectedly large inventory.
  for (let pageIndex = 0; pageIndex < 8; pageIndex++) {
    const page = await bucket.list({ prefix, cursor, limit: 250 });
    if (page.objects.length > 250) throw new Error('invalid retention listing');
    for (const object of page.objects) {
      // `now` is the planned time of the run. An object that arrived since then is new, not an error.
      const age = now - Math.floor(new Date(object.uploaded).valueOf() / 1_000);
      if (!Number.isFinite(age) || age < -86_400) throw new Error('invalid retention timestamp');
      objects++;
      oldestAgeSeconds = Math.max(oldestAgeSeconds ?? 0, age);
      if (maxAge !== null && age >= maxAge) pastReviewAge++;
    }
    if (!page.truncated) return { objects, oldestAgeSeconds, pastReviewAge: maxAge === null ? null : pastReviewAge, complete: true };
    if (!page.cursor || page.cursor === cursor) throw new Error('retention listing did not advance');
    cursor = page.cursor;
  }
  return { objects, oldestAgeSeconds, pastReviewAge: maxAge === null ? null : pastReviewAge, complete: false };
}

/** Counts only. Unknown periods remain unset and the operation never writes or deletes. */
export async function reportRetention(
  quarantine: Pick<R2Readable, 'list'>, bucket: Pick<R2Readable, 'list'>, now: number, policy: RetentionPolicy | null,
) {
  const positive = (age: number) => Number.isSafeInteger(age) && age > 0;
  if (!Number.isSafeInteger(now) || now < 0 ||
      (policy && (policy.contract !== 'sceno.intelligence.retention-report/v1' ||
        !positive(policy.quarantineMaxAgeSeconds) || !positive(policy.evidenceMaxAgeSeconds))))
    throw new TypeError('invalid retention report input');
  const quarantineAge = await ageSummary(quarantine, 'batches/', now, policy?.quarantineMaxAgeSeconds ?? null);
  const evidenceAge = await ageSummary(bucket, EVIDENCE_PREFIX, now, policy?.evidenceMaxAgeSeconds ?? null);
  return { contract: 'sceno.intelligence.retention-report/v1', policy: policy ? 'fixtures' : 'unset',
    quarantine: quarantineAge, evidence: evidenceAge, complete: quarantineAge.complete && evidenceAge.complete };
}
