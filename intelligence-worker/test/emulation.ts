// Local emulation of the bindings the ingestion API uses (SCENO-INT-19, #599).
// D1 is node:sqlite running the real migration SQL, so primary keys, ON
// CONFLICT and CHECK constraints behave as in D1 (both are SQLite). R2 is an
// in-memory map. Nothing here reaches a network or a Cloudflare account.

import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import type { D1Like, D1Result, D1Statement, R2Like } from '../src/stores.ts';

const root = new URL('../../', import.meta.url);
export const read = (path: string) => readFileSync(new URL(path, root), 'utf8');

export interface EmulatedD1 extends D1Like {
  sqlite: DatabaseSync;
  statements: string[];
  /** When set, every statement throws (a store outage). */
  down: boolean;
  /** When set, only statements whose SQL matches throw (a partial outage). */
  failOn: RegExp | null;
  /** Runs before each statement executes, with its SQL (to inject a concurrent write). */
  before: ((sql: string) => void) | null;
}

export function emulatedD1(schemaSql: string): EmulatedD1 {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(schemaSql);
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
          const r = stmt().run(...(params as never[]));
          return { meta: { changes: Number(r.changes) } };
        },
      };
      return s;
    },
  };
  return d1;
}

export interface EmulatedR2 extends R2Like {
  objects: Map<string, { bytes: Uint8Array; customMetadata?: Record<string, string>; contentType?: string }>;
  down: boolean;
}

export function emulatedR2(): EmulatedR2 {
  const r2: EmulatedR2 = {
    objects: new Map(),
    down: false,
    async head(key) {
      if (r2.down) throw new Error('R2 unavailable');
      return r2.objects.has(key) ? { key } : null;
    },
    async put(key, value, options) {
      if (r2.down) throw new Error('R2 unavailable');
      r2.objects.set(key, { bytes: new Uint8Array(value), customMetadata: options?.customMetadata, contentType: options?.httpMetadata?.contentType });
      return { key };
    },
  };
  return r2;
}

/** Fresh INTEL_DB (the #599 migration) and INTEL_KEYS (keys-schema.sql). */
export function emulatedDatabases() {
  return {
    db: emulatedD1(read('intelligence-worker/migrations/0001_ingestion.sql')),
    keys: emulatedD1(read('intelligence-worker/keys-schema.sql')),
  };
}
