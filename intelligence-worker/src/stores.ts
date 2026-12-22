// D1 and R2 access for the ingestion API (SCENO-INT-19, #599).
//
// Only the calls the Worker makes are typed here, so the same code runs on
// the real bindings and on the local emulation in test/emulation.ts.

import { prepareRegistry, type IngestionConfig, type PreparedRegistry } from './verify.ts';

export interface D1Result<T = Record<string, unknown>> {
  results?: T[];
  meta?: { changes?: number };
}
export interface D1Statement {
  bind(...params: unknown[]): D1Statement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  run(): Promise<D1Result>;
}
export interface D1Like {
  prepare(sql: string): D1Statement;
}
/** INTEL_DB: D1 runs the statements of one batch() call as one transaction, all or none. */
export interface D1Batchable extends D1Like {
  batch(statements: D1Statement[]): Promise<D1Result[]>;
}
export interface R2Like {
  head(key: string): Promise<unknown | null>;
  put(key: string, value: Uint8Array, options?: { httpMetadata?: { contentType?: string }; customMetadata?: Record<string, string>; onlyIf?: { etagDoesNotMatch: "*" } }): Promise<unknown>;
}
/** The listing reconciliation reads (#600). */
export interface R2Listable extends R2Like {
  list(options: { prefix: string; cursor?: string; limit: number }): Promise<{ objects: { key: string; uploaded: Date | string }[]; truncated: boolean; cursor?: string }>;
}

/** The read the queue consumer makes on quarantine (#601): an object's bytes, or null when it is missing. */
export interface R2Readable extends R2Listable {
  get(key: string): Promise<{ size?: number; arrayBuffer(): Promise<ArrayBuffer> } | null>;
}

// ---------------------------------------------------------------- INTEL_KEYS

declare const rawKeysBinding: unique symbol;
/**
 * The raw INTEL_KEYS binding as the Worker's Env declares it: a type with no
 * methods, so tsc refuses any direct prepare/exec/batch on it under any name,
 * as long as the value is not widened (to `any`, or by a cast). The static
 * check refuses `any` and escaped identifiers in src/. Only readOnlyD1
 * accepts it.
 */
export interface KeysBinding {
  readonly [rawKeysBinding]: never;
}

/** Thrown for any statement other than one plain SELECT on the read-only key database. */
export class ReadOnlyViolation extends Error {
  constructor() {
    super('INTEL_KEYS is read-only: one SELECT statement only');
    this.name = 'ReadOnlyViolation';
  }
}

const readOnlyViews = new WeakMap<object, D1Like>();

/**
 * A read-only statement: first and all, and bind returning another such
 * statement. The runtime statement stays in this closure. workerd's
 * D1PreparedStatement has public, writable `statement` and `dbSession`
 * fields, so handing it out would let its holder change the SQL or reach the
 * session's ungated exec and batch (tenth review of #674, R10-STMT-1).
 */
function readOnlyStatement(stmt: D1Statement): D1Statement {
  return Object.freeze({
    bind: (...params: unknown[]) => readOnlyStatement(stmt.bind(...params)),
    first: <T = Record<string, unknown>>() => stmt.first<T>(),
    all: <T = Record<string, unknown>>() => stmt.all<T>(),
    run: (): Promise<D1Result> => Promise.reject(new ReadOnlyViolation()),
  });
}

/**
 * The key database, read-only by construction. A D1 binding cannot be made
 * read-only (#598), so every statement through INTEL_KEYS goes through here:
 * one statement, starting with SELECT, no ";" and no comment that could hide
 * a second statement, and the statement it returns is a read-only wrapper,
 * never the runtime one. One view per binding, so callers can key a cache on the
 * view and never hold the raw binding. The static test in
 * test/ingest.test.ts checks that INTEL_KEYS is named nowhere else.
 */
export function readOnlyD1(binding: KeysBinding | D1Like): D1Like {
  const db = binding as D1Like;
  let view = readOnlyViews.get(db);
  if (!view) {
    view = Object.freeze({
      prepare(sql: string) {
        if (typeof sql !== 'string' || !/^\s*SELECT\s/i.test(sql) || /;|--|\/\*/.test(sql)) throw new ReadOnlyViolation();
        return readOnlyStatement(db.prepare(sql));
      },
    });
    readOnlyViews.set(db, view);
  }
  return view;
}

export const REGISTRY_SQL = 'SELECT key_id, identity, algorithm, public_key, status FROM ingestion_public_keys ORDER BY key_id';

/**
 * The prepared key registry, cached per isolate for at most
 * maxRegistryCacheSeconds (60, resource plan publicKeyRegistry). A revoked
 * key is refused within that time. A load failure is not cached.
 */
export class RegistryCache {
  #value: PreparedRegistry | null = null;
  #loadedAt = -Infinity;
  constructor(private readonly keys: D1Like, private readonly config: IngestionConfig, private readonly maxAgeSeconds: number) {
    if (!Number.isSafeInteger(maxAgeSeconds) || maxAgeSeconds < 0 || maxAgeSeconds > 60) throw new Error('registry cache must be 0 to 60 seconds');
  }

  /** The registry as of at most maxAgeSeconds ago. Throws if the database cannot be read. */
  async get(now: number): Promise<PreparedRegistry> {
    if (this.#value && now - this.#loadedAt < this.maxAgeSeconds && now >= this.#loadedAt) return this.#value;
    const { results } = await this.keys.prepare(REGISTRY_SQL).all<Record<string, unknown>>();
    const rows = (results ?? []).map((r) => ({ keyId: r.key_id, identity: r.identity, algorithm: r.algorithm, publicKey: r.public_key, status: r.status }));
    this.#value = await prepareRegistry(rows, this.config);
    this.#loadedAt = now;
    return this.#value;
  }
}

// ---------------------------------------------------------------- INTEL_DB

/**
 * Claims (keyId, nonce) in one statement. The primary key makes the claim
 * atomic: of two copies of one request, exactly one insert changes a row.
 * Answers 'claimed' or 'seen'; a database error propagates, and the verifier
 * turns it into nonce-store-unavailable.
 */
export async function claimNonce(db: D1Like, keyId: string, nonce: string, expiresAt: number): Promise<'claimed' | 'seen'> {
  const res = await db
    .prepare('INSERT INTO ingestion_nonces (key_id, nonce, expires_at) VALUES (?1, ?2, ?3) ON CONFLICT (key_id, nonce) DO NOTHING')
    .bind(keyId, nonce, expiresAt)
    .run();
  const changes = res?.meta?.changes;
  if (changes === 1) return 'claimed';
  if (changes === 0) return 'seen';
  throw new Error('nonce store gave no change count');
}

/**
 * Deletes nonce rows whose expiry has passed (0001: a replay after that is
 * refused as expired by its timestamp). Answers the number deleted.
 */
export async function pruneNonces(db: D1Like, now: number): Promise<number> {
  const res = await db.prepare('DELETE FROM ingestion_nonces WHERE expires_at < ?1').bind(now).run();
  return res?.meta?.changes ?? 0;
}

export interface KillSwitchState {
  engaged: boolean;
}

/** The kill switch row. A missing row counts as engaged (fail closed). */
export async function readKillSwitch(db: D1Like): Promise<KillSwitchState> {
  const row = await db.prepare('SELECT engaged FROM kill_switch WHERE id = 1').first<{ engaged: number }>();
  return { engaged: row === null || row.engaged !== 0 };
}

/**
 * Engages the switch. Never releases it: release is the owner's, outside this
 * Worker. An engage from released (or a missing row) also clears `alerted`.
 * Answers true when this call changed the state, false when the switch was
 * already engaged. Whether to alert is ownerAlertPending's answer, not this one.
 */
export async function engageKillSwitch(db: D1Like, p: { at: string; keyId: string; reasonCode: string; batchId: string }): Promise<boolean> {
  const res = await db
    .prepare(
      'INSERT INTO kill_switch (id, engaged, alerted, engagement, changed_at, changed_by, reason_code, batch_id) VALUES (1, 1, 0, 1, ?1, ?2, ?3, ?4) ' +
        'ON CONFLICT (id) DO UPDATE SET engaged = 1, alerted = 0, engagement = kill_switch.engagement + 1, ' +
        'changed_at = ?1, changed_by = ?2, reason_code = ?3, batch_id = ?4 WHERE kill_switch.engaged = 0',
    )
    .bind(p.at, p.keyId, p.reasonCode, p.batchId)
    .run();
  const changes = res?.meta?.changes;
  if (changes === 1) return true;
  if (changes === 0) return false;
  throw new Error('kill switch store gave no change count');
}

/** The engagement whose owner alert is still pending, or null when none is. */
export async function ownerAlertPending(db: D1Like): Promise<number | null> {
  const row = await db.prepare('SELECT engaged, alerted, engagement FROM kill_switch WHERE id = 1').first<{ engaged: number; alerted: number; engagement: number }>();
  return row !== null && row.engaged === 1 && row.alerted === 0 ? row.engagement : null;
}

/**
 * Records that the alert for that engagement was sent, only after a send that
 * did not throw. A later engagement (after a release) is left pending.
 */
export async function markOwnerAlerted(db: D1Like, engagement: number): Promise<void> {
  await db.prepare('UPDATE kill_switch SET alerted = 1 WHERE id = 1 AND engaged = 1 AND engagement = ?1').bind(engagement).run();
}

export type BatchState = 'validated' | 'rejected';

export interface BatchRow {
  batch_id: string;
  kind: string;
  state: BatchState;
  record_count: number;
}

/** The batch row of a content address, if it was stored before. */
export async function findBatch(db: D1Like, batchId: string, kind: string): Promise<BatchRow | null> {
  return db.prepare('SELECT batch_id, kind, state, record_count FROM ingestion_batches WHERE batch_id = ?1 AND kind = ?2').bind(batchId, kind).first<BatchRow>();
}

// ---------------------------------------------------------------- INTEL_QUARANTINE

/** The quarantine key of a batch: content-addressed, so a repeated body is the same object. */
export const quarantineKey = (kind: string, batchId: string) => `batches/${kind}/${batchId}.jsonl`;

/**
 * Writes the body bytes to quarantine, inert: application/octet-stream, no
 * public access (the bucket has none, #598). An object already there is left
 * as it is, since the key is the hash of its bytes.
 */
export async function putQuarantine(bucket: R2Like, key: string, bytes: Uint8Array, meta: Record<string, string>): Promise<void> {
  await bucket.put(key, bytes, { onlyIf: { etagDoesNotMatch: '*' }, httpMetadata: { contentType: 'application/octet-stream' }, customMetadata: meta });
}
