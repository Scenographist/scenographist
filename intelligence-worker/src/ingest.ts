// The ingestion API (SCENO-INT-19, #599): POST /v1/batches/<kind>.
//
// Order of work for one request (docs/intelligence/ingestion.md):
//   1. Refuse a wrong method or path, then read the body under maxBodyBytes,
//      without buffering more.
//   2. Verify the signed request (verify.ts) against the key registry; the
//      nonce is claimed last, atomically, in INTEL_DB.
//   3. Read the kill switch. Engaged refuses every kind but kill-switch.
//   4. Write the bytes to INTEL_QUARANTINE under their SHA-256.
//   5. Parse the body strictly as JSONL (#587), check every record for
//      secret residue (#587) and validate it against its kind (#583).
//   6. Record the batch in INTEL_DB once, validated or rejected, in one D1
//      transaction with its records, lifecycle row and outbox message (#600,
//      metadata.ts). A repeated body is idempotent and answers with the
//      first batch row.
//      An admission or a generation must also carry its reviewer's own
//      signature (decisions.ts, #615); if not, nothing is stored.
//   7. A validated kill-switch request engages the switch and alerts the owner.
//
// Nothing here moves a batch out of quarantine or queues it: the outbox
// message is sent by #601 (queue). Nothing here deletes anything.

import { verifyRequest, statusOf, sha256Hex, type ClaimNonce, type IngestionConfig, type PreparedRegistry } from './verify.ts';
import {
  claimNonce as claimNonceInDb,
  engageKillSwitch,
  findBatch,
  markOwnerAlerted,
  ownerAlertPending,
  putQuarantine,
  quarantineKey,
  readKillSwitch,
  type D1Batchable,
  type R2Like,
} from './stores.ts';
import { untrustedDecision } from './decisions.ts';
import { recordBatch, recordRow, revokedSubjects, type RecordRow } from './metadata.ts';

export const CONTRACT = 'sceno.intelligence.ingestion/v1';
export const MAX_PROBLEMS = 50;

/** Authentication failures answer one generic 401; the detailed reason goes to the log only (#582 threat model). */
export const GENERIC_401 = new Set(['unknown-key', 'revoked-key', 'identity-not-ingestion-writer', 'expired', 'future-dated', 'body-digest-mismatch', 'bad-signature']);

export type ResponseError =
  | 'unauthorized' | 'malformed-request' | 'method-not-allowed' | 'unknown-path' | 'body-too-large' | 'wrong-scope'
  | 'replayed-nonce' | 'nonce-store-unavailable' | 'invalid-configuration' | 'kill-switch-engaged' | 'store-unavailable' | 'invalid-batch' | 'untrusted-decision';

export interface Problem {
  /** 1-based JSONL line, or 0 for the batch as a whole. */
  line: number;
  /** A closed code from #587 (bounded input, secret-residue) or #583 (record errors). Never input text. */
  code: string;
  /**
   * A JSON pointer into the record, cut at the first segment that is neither
   * an index into an array of the record nor a property name of the kind's
   * schema, so a key the sender invented is never echoed. Empty for the line
   * or batch.
   */
  path: string;
}

export interface IngestDeps {
  config: IngestionConfig;
  /** Unix seconds. */
  now: () => number;
  registry: (now: number) => Promise<PreparedRegistry>;
  db: D1Batchable;
  quarantine: R2Like;
  /** parseJsonl of #587: throws an error with a closed `code` and, where known, `at.line`. */
  parseJsonl: (bytes: Uint8Array) => unknown[];
  /** assertNoSecrets of #587: throws an error with code 'secret-residue' and a `path`. */
  assertNoSecrets: (value: unknown) => void;
  /** validate of #583: [] or [{ code, path }]. */
  validateRecord: (kind: string, record: unknown) => { code: string; path: string }[];
  /** Every property name the kind's schema declares (#583): the only names a problem path may carry. */
  fieldNames: (kind: string) => ReadonlySet<string>;
  /** recordDigest of #583: SHA-256 hex over the record's canonical JSON. */
  recordDigest: (record: unknown) => string;
  alertOwner: (code: string, counts: Record<string, number>) => Promise<void>;
  log: (entry: Record<string, unknown>) => void;
}

const json = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify({ contract: CONTRACT, ...body }), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

const refuse = (status: number, error: ResponseError, extra: Record<string, unknown> = {}) => json(status, { error, ...extra });

/**
 * Reads at most `max` bytes. Answers 'too-large' as soon as the body (or its
 * declared Content-Length) is longer, without reading the rest, and
 * 'malformed' for a Content-Length that is not a decimal length.
 */
export async function readBody(request: Request, max: number): Promise<Uint8Array | 'too-large' | 'malformed'> {
  const declared = request.headers.get('content-length');
  if (declared !== null && !/^\d{1,15}$/.test(declared)) return 'malformed';
  if (declared !== null && Number(declared) > max) return 'too-large';
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => {});
      return 'too-large';
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

/**
 * The schema-known prefix of a JSON pointer, walked alongside the record: a
 * segment is kept when the value there is an array and the segment is an
 * index into it, or when the segment is a property name the schema declares
 * (present or missing in the record); the rest is cut. The validator builds
 * some paths from the record's own keys (unknown fields, redaction and string
 * checks) without escaping "/", so those keys, digits included, are input
 * text and are not echoed.
 */
export function safePointer(path: string, names: ReadonlySet<string>, record: unknown): string {
  if (typeof path !== 'string' || !path.startsWith('/')) return '';
  let out = '';
  let at: unknown = record;
  for (const raw of path.slice(1).split('/')) {
    const seg = raw.replace(/~1/g, '/').replace(/~0/g, '~');
    if (Array.isArray(at) && /^(0|[1-9]\d{0,8})$/.test(seg) && Number(seg) < at.length) {
      at = at[Number(seg)];
    } else if (at !== null && typeof at === 'object' && !Array.isArray(at) && names.has(seg)) {
      at = Object.hasOwn(at, seg) ? (at as Record<string, unknown>)[seg] : undefined;
    } else if (at === undefined && names.has(seg)) {
      // Under a missing declared field: keep declared names, never indices.
    } else break;
    out += '/' + raw;
  }
  return out;
}

/** Validates every line. Problems are capped at MAX_PROBLEMS and carry codes and schema pointers only. */
export function checkBatch(
  kind: string,
  bytes: Uint8Array,
  deps: Pick<IngestDeps, 'parseJsonl' | 'assertNoSecrets' | 'validateRecord' | 'fieldNames'>,
): { records: unknown[]; problems: Problem[] } {
  let records: unknown[];
  try {
    records = deps.parseJsonl(bytes);
  } catch (e) {
    const err = e as { code?: unknown; at?: { line?: unknown } };
    const line = typeof err.at?.line === 'number' ? err.at.line : 0;
    return { records: [], problems: [{ line, code: typeof err.code === 'string' ? err.code : 'unreadable', path: '' }] };
  }
  const problems: Problem[] = [];
  const names = deps.fieldNames(kind);
  if (records.length === 0) problems.push({ line: 0, code: 'empty-batch', path: '' });
  if (kind === 'kill-switch' && records.length > 1) problems.push({ line: 0, code: 'one-record-only', path: '' });
  records.forEach((record, i) => {
    if (problems.length >= MAX_PROBLEMS) return;
    try {
      deps.assertNoSecrets(record);
    } catch (e) {
      const err = e as { code?: unknown };
      // The residue path is built from the record's own keys, which are input text: it is not echoed.
      problems.push({ line: i + 1, code: err.code === 'secret-residue' ? 'secret-residue' : 'unreadable', path: '' });
      return;
    }
    for (const p of deps.validateRecord(kind, record)) {
      if (problems.length >= MAX_PROBLEMS) break;
      problems.push({ line: i + 1, code: p.code, path: safePointer(p.path, names, record) });
    }
  });
  return { records, problems };
}

export async function handleIngest(request: Request, deps: IngestDeps): Promise<Response> {
  const { config, log } = deps;
  const url = new URL(request.url);
  // The query string is part of the signed path, so a request with one is unknown-path.
  const path = url.pathname + url.search;

  // Method and path first, as in the reference verifier, so a wrong route is never answered as too large.
  // verifyRequest checks both again.
  if (request.method !== config.endpoint.method) {
    log({ event: 'ingest-refused', reason: 'method-not-allowed' });
    return refuse(statusOf(config, 'method-not-allowed'), 'method-not-allowed');
  }
  if (!path.startsWith(config.endpoint.pathPrefix) || !config.kinds.includes(path.slice(config.endpoint.pathPrefix.length))) {
    log({ event: 'ingest-refused', reason: 'unknown-path' });
    return refuse(statusOf(config, 'unknown-path'), 'unknown-path');
  }

  const bytes = await readBody(request, config.maxBodyBytes);
  if (bytes === 'malformed') {
    log({ event: 'ingest-refused', reason: 'malformed-request' });
    return refuse(statusOf(config, 'malformed-request'), 'malformed-request');
  }
  if (bytes === 'too-large') {
    log({ event: 'ingest-refused', reason: 'body-too-large' });
    return refuse(statusOf(config, 'body-too-large'), 'body-too-large');
  }
  const headers: Record<string, string> = {};
  request.headers.forEach((value, name) => {
    headers[name.toLowerCase()] = value;
  });

  const now = deps.now();
  let registry: PreparedRegistry;
  try {
    registry = await deps.registry(now);
  } catch {
    log({ event: 'ingest-refused', reason: 'key-store-unavailable' });
    return refuse(503, 'store-unavailable');
  }
  const claim: ClaimNonce = (keyId, nonce, expiresAt) => claimNonceInDb(deps.db, keyId, nonce, expiresAt);
  const decision = await verifyRequest({ request: { method: request.method, path, headers, body: bytes }, now, claimNonce: claim, registry, config });
  if (!decision.allow) {
    log({ event: 'ingest-refused', reason: decision.reason });
    const error = GENERIC_401.has(decision.reason) ? 'unauthorized' : (decision.reason as ResponseError);
    return refuse(GENERIC_401.has(decision.reason) ? 401 : decision.status, error);
  }
  const kind = decision.kind as string;
  const keyId = decision.keyId as string;
  const identity = decision.identity as string;
  const nonce = headers[config.authentication.headers.nonce];

  // Kill switch: read after the signature, before any write. A kill-switch request is the one kind still accepted.
  try {
    if ((await readKillSwitch(deps.db)).engaged && kind !== 'kill-switch') {
      log({ event: 'ingest-refused', reason: 'kill-switch-engaged', kind, keyId });
      return refuse(503, 'kill-switch-engaged');
    }
  } catch {
    log({ event: 'ingest-refused', reason: 'kill-switch-unreadable', kind, keyId });
    return refuse(503, 'store-unavailable');
  }

  const batchId = await sha256Hex(bytes);
  const receivedAt = new Date(now * 1000).toISOString();
  const qKey = quarantineKey(kind, batchId);
  const checked = checkBatch(kind, bytes, deps);

  /**
   * The answer for a validated or rejected batch, first time or repeated. A
   * validated kill-switch batch (re)engages the switch every time it is posted,
   * so a retry after a failed engage cannot be answered as done while the
   * switch is still released. The owner alert is at least once: it is sent
   * while the row says this engagement was not alerted yet, and marked only
   * after the send returns. A request that fails anywhere after the engage
   * (store error, failed send, disconnect) leaves it pending, and the next
   * kill-switch post sends it. Two concurrent posts may both send. The
   * reviewer's answer says whether the alert is still pending.
   */
  const answer = async (state: string, count: number, duplicate: boolean): Promise<Response> => {
    if (state === 'rejected') {
      log({ event: duplicate ? 'ingest-duplicate' : 'ingest-rejected', kind, keyId, batchId, problems: checked.problems.length });
      return refuse(422, 'invalid-batch', { batchId, kind, state, problems: checked.problems, duplicate });
    }
    let ownerAlert: 'sent' | 'pending' | 'none' | undefined;
    if (kind === 'kill-switch') {
      const { reasonCode } = checked.records[0] as { reasonCode: string };
      let changed: boolean;
      try {
        changed = await engageKillSwitch(deps.db, { at: receivedAt, keyId, reasonCode, batchId });
      } catch {
        log({ event: 'kill-switch-not-engaged', keyId, batchId });
        return refuse(503, 'store-unavailable', { batchId });
      }
      log({ event: changed ? 'kill-switch-engaged' : 'kill-switch-already-engaged', keyId, batchId, reasonCode });
      // 'pending' until a read shows nothing is pending or a send is marked: a failure anywhere answers pending.
      ownerAlert = 'pending';
      try {
        const engagement = await ownerAlertPending(deps.db);
        if (engagement === null) ownerAlert = 'none';
        else {
          await deps.alertOwner('kill-switch-engaged', { batches: 1 });
          await markOwnerAlerted(deps.db, engagement);
          ownerAlert = 'sent';
        }
      } catch {
        // The switch is engaged; only the alert is pending. The next kill-switch post sends it.
        log({ event: 'owner-alert-failed', code: 'kill-switch-engaged' });
      }
    }
    log({ event: duplicate ? 'ingest-duplicate' : 'ingest-accepted', kind, keyId, batchId, records: count });
    return json(duplicate ? 200 : decision.status, { batchId, kind, state, records: count, duplicate, ...(ownerAlert ? { ownerAlert } : {}) });
  };

  try {
    const existing = await findBatch(deps.db, batchId, kind);
    if (existing) return await answer(existing.state, existing.record_count, true);
    // Not stored, so not remembered: the answer depends on the key registry, and the same body may be good once a key is added.
    const untrusted = checked.problems.length ? null : await untrustedDecision(kind, checked.records, registry);
    if (untrusted) {
      log({ event: 'ingest-refused', reason: 'untrusted-decision', kind, keyId, batchId, ...untrusted });
      return refuse(422, 'untrusted-decision', { batchId, kind, problems: [{ ...untrusted, path: '' }] });
    }
    await putQuarantine(deps.quarantine, qKey, bytes, { kind, keyId, identity, receivedAt, contract: CONTRACT });
    const state = checked.problems.length ? 'rejected' : 'validated';
    const rows: RecordRow[] = state === 'validated' ? checked.records.map((r, i) => recordRow(kind, r, i + 1, deps.recordDigest(r))) : [];
    const inserted = await recordBatch(
      deps.db,
      {
        batchId, kind, state, recordCount: checked.records.length, problems: JSON.stringify(checked.problems),
        keyId, identity, nonce, receivedAt, quarantineKey: qKey,
        revokedSubjects: state === 'validated' ? revokedSubjects(kind, checked.records) : [],
      },
      rows,
      { requireReleased: kind !== 'kill-switch' },
    );
    if (inserted) return await answer(state, checked.records.length, false);
    // Either a copy of the same body won the race (answer with its row), or the
    // switch was engaged between the read above and this write (no row).
    const first = await findBatch(deps.db, batchId, kind);
    if (!first) {
      log({ event: 'ingest-refused', reason: 'kill-switch-engaged', kind, keyId, batchId, late: true });
      return refuse(503, 'kill-switch-engaged');
    }
    return await answer(first.state, first.record_count, true);
  } catch {
    log({ event: 'ingest-refused', reason: 'store-unavailable', kind, keyId, batchId });
    return refuse(503, 'store-unavailable');
  }
}
