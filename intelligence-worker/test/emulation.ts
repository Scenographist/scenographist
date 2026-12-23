// Local emulation of the bindings the ingestion API uses (SCENO-INT-19, #599).
// D1 is node:sqlite running the real migration SQL, so primary keys, ON
// CONFLICT and CHECK constraints behave as in D1 (both are SQLite). R2 is an
// in-memory map. Nothing here reaches a network or a Cloudflare account.

import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import type { D1Batchable, D1Result, D1Statement, R2Readable } from '../src/stores.ts';

const root = new URL('../../', import.meta.url);
export const read = (path: string) => readFileSync(new URL(path, root), 'utf8');

export interface EmulatedD1 extends D1Batchable {
  sqlite: DatabaseSync;
  statements: string[];
  /** When set, every statement throws (a store outage). */
  down: boolean;
  /** When set, only statements whose SQL matches throw (a partial outage). */
  failOn: RegExp | null;
  /** Runs before each statement executes, with its SQL (to inject a concurrent write). */
  before: ((sql: string) => void) | null;
}

export function emulatedD1(schema: string | DatabaseSync): EmulatedD1 {
  // D1 enforces foreign keys; node:sqlite does too by default (stated here so it does not depend on that default).
  const sqlite = typeof schema === 'string' ? new DatabaseSync(':memory:') : schema;
  sqlite.exec('PRAGMA foreign_keys = ON');
  if (typeof schema === 'string') sqlite.exec(schema);
  const d1: EmulatedD1 = {
    sqlite,
    statements: [],
    down: false,
    failOn: null,
    before: null,
    prepare(sql: string): D1Statement {
      d1.statements.push(sql);
      let params: unknown[] = [];
      const stmt = () => {
        if (d1.down || d1.failOn?.test(sql)) throw new Error('D1 unavailable');
        d1.before?.(sql);
        return sqlite.prepare(sql);
      };
      const s: D1Statement = {
        bind(...values: unknown[]) {
          params = values;
          return s;
        },
        async first<T>() {
          return ((stmt().get(...(params as never[])) as T | undefined) ?? null) as T | null;
        },
        async all<T>(): Promise<D1Result<T>> {
          return { results: stmt().all(...(params as never[])) as T[] };
        },
        async run(): Promise<D1Result> {
          // As D1 (checked in workerd through Miniflare): meta.changes counts every row the statement
          // wrote, its triggers' writes included, so an UPDATE whose trigger logs the step reports 2.
          // node:sqlite's own count (sqlite3_changes) leaves trigger writes out (#674 review 13).
          const total = () => Number((sqlite.prepare('SELECT total_changes() AS n').get() as { n: number }).n);
          const st = stmt(); // runs the test's `before` hook, whose own writes are not this statement's
          const before = total();
          st.run(...(params as never[]));
          return { meta: { changes: total() - before } };
        },
      };
      return s;
    },
    /** As D1: the statements run in order in one transaction; any error rolls all of them back. */
    async batch(statements: D1Statement[]): Promise<D1Result[]> {
      if (d1.down) throw new Error('D1 unavailable');
      const results: D1Result[] = [];
      sqlite.exec('BEGIN');
      try {
        for (const st of statements) results.push(await st.run());
        sqlite.exec('COMMIT');
      } catch (e) {
        sqlite.exec('ROLLBACK');
        throw e;
      }
      return results;
    },
  };
  return d1;
}

export interface EmulatedR2 extends R2Readable {
  objects: Map<string, { bytes: Uint8Array; customMetadata?: Record<string, string>; contentType?: string; uploaded: Date }>;
  /** The upload time of the next put (R2 sets it on the server). */
  clock: () => Date;
  down: boolean;
}

export function emulatedR2(): EmulatedR2 {
  const r2: EmulatedR2 = {
    objects: new Map(),
    down: false,
    clock: () => new Date(0),
    async head(key) {
      if (r2.down) throw new Error('R2 unavailable');
      return r2.objects.has(key) ? { key } : null;
    },
    async put(key, value, options) {
      if (r2.down) throw new Error('R2 unavailable');
      if (options?.onlyIf?.etagDoesNotMatch === '*' && r2.objects.has(key)) return null;
      r2.objects.set(key, { bytes: new Uint8Array(value), customMetadata: options?.customMetadata, contentType: options?.httpMetadata?.contentType, uploaded: r2.clock() });
      return { key };
    },
    async get(key) {
      if (r2.down) throw new Error('R2 unavailable');
      const o = r2.objects.get(key);
      return o ? { size: o.bytes.byteLength, arrayBuffer: async () => o.bytes.slice().buffer } : null;
    },
    /** Lexicographic, paged by an opaque cursor (here: the last key returned), as R2 list. */
    async list({ prefix, cursor, limit }) {
      if (r2.down) throw new Error('R2 unavailable');
      const keys = [...r2.objects.keys()].filter((k) => k.startsWith(prefix) && (cursor === undefined || k > cursor)).sort();
      const page = keys.slice(0, limit);
      const truncated = keys.length > limit;
      return { objects: page.map((key) => ({ key, uploaded: r2.objects.get(key)!.uploaded })), truncated, ...(truncated ? { cursor: page[page.length - 1] } : {}) };
    },
  };
  return r2;
}

/** Every INTEL_DB migration, in order, as wrangler applies them. */
export const MIGRATIONS = ['0001_ingestion.sql', '0002_metadata_outbox.sql', '0003_queue_dlq.sql', '0004_evidence_revocations.sql', '0005_signed_replays.sql'];
export const migrationsSql = (upTo = MIGRATIONS.length) => MIGRATIONS.slice(0, upTo).map((m) => read(`intelligence-worker/migrations/${m}`)).join('\n');

/** Fresh INTEL_DB (every migration) and INTEL_KEYS (keys-schema.sql). */
export function emulatedDatabases(migrationCount?: number) {
  return {
    db: emulatedD1(migrationsSql(migrationCount)),
    keys: emulatedD1(read('intelligence-worker/keys-schema.sql')),
  };
}

/** INTEL_QUEUE: records every message sent; `down` makes sendBatch throw. */
export interface EmulatedQueue {
  sent: unknown[];
  down: boolean;
  sendBatch(messages: { body: unknown; contentType?: 'json' }[]): Promise<void>;
}
export function emulatedQueue(): EmulatedQueue {
  const q: EmulatedQueue = {
    sent: [],
    down: false,
    async sendBatch(messages) {
      if (q.down) throw new Error('Queue unavailable');
      // As Queues: the body is serialised, so the consumer never shares the producer's object.
      for (const m of messages) q.sent.push(JSON.parse(JSON.stringify(m.body)));
    },
  };
  return q;
}

/** One delivered message as the consumer API gives it; records how it was settled. */
export interface DeliveredMessage {
  id: string;
  body: unknown;
  attempts: number;
  settled: { ack: true } | { retry: true; delaySeconds?: number } | null;
  ack(): void;
  retry(options?: { delaySeconds?: number }): void;
}
export function delivered(body: unknown, attempts = 1, id = `m-${attempts}`): DeliveredMessage {
  const m: DeliveredMessage = {
    id,
    body: JSON.parse(JSON.stringify(body)),
    attempts,
    settled: null,
    ack() {
      if (m.settled) throw new Error('settled twice');
      m.settled = { ack: true };
    },
    retry(options) {
      if (m.settled) throw new Error('settled twice');
      m.settled = { retry: true, ...(options?.delaySeconds === undefined ? {} : { delaySeconds: options.delaySeconds }) };
    },
  };
  return m;
}
