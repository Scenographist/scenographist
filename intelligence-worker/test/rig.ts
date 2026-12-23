// The test rig of the ingestion API (SCENO-INT-19, #599; shared with #600):
// emulated bindings, generated keys, signed posts. Nothing here reaches a
// network, a Cloudflare account or a production binding.

import { generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import { encodePublicKey, signIngestionRequest } from '../../scripts/intelligence/authority.mjs';
import { admissionId, unsignedDigest } from '../../scripts/intelligence/schemas.mjs';
import { depsFor, type Env } from '../src/index.ts';
import { handleIngest, type IngestDeps } from '../src/ingest.ts';
import type { KeysBinding } from '../src/stores.ts';
import type { DlqMetrics, DlqMetricsBinding } from '../src/queue.ts';
import { emulatedDatabases, emulatedQueue, emulatedR2, read, type EmulatedD1, type EmulatedQueue, type EmulatedR2 } from './emulation.ts';

export const ORIGIN = 'https://intel.invalid';
export const golden = (path: string) => JSON.stringify(JSON.parse(read(`scripts/intelligence/fixtures/int-03/${path}`))) + '\n';
export const TEST_EVENTS = golden('test-events/golden-client-mixed.json');
// A second, different body (its digest differs), for posts that must not count as a repeat of TEST_EVENTS.
export const OTHER_EVENTS = TEST_EVENTS + TEST_EVENTS;
export const KILL_SWITCH = golden('kill-switch/golden-engage.json');

export type Pair = { publicKey: KeyObject; privateKey: KeyObject };

/** The emulated key database, typed as the Worker's raw binding (as Cloudflare passes it in). */
export const asKeysBinding = (d: EmulatedD1) => d as EmulatedD1 & KeysBinding;
/** An emulated dead-letter metrics binding, typed as the Worker's branded binding (as Cloudflare passes it in). */
export const asDlqBinding = (m: { metrics(): Promise<DlqMetrics> }) => m as unknown as DlqMetricsBinding;

export interface Rig {
  env: Env & { INTEL_DB: EmulatedD1; INTEL_KEYS: EmulatedD1 & KeysBinding; INTEL_QUARANTINE: EmulatedR2; INTEL_OBJECTS: EmulatedR2; INTEL_QUEUE: EmulatedQueue };
  /** What INTEL_DLQ_METRICS.metrics() answers; `null` makes it throw. */
  dlq: { metrics: DlqMetrics | null; calls: number };
  pairs: Record<string, Pair>;
  logs: Record<string, unknown>[];
  alerts: string[];
  clock: { now: number };
  deps: IngestDeps;
  post: (opts: { key: string; kind: string; body: string | Uint8Array; nonce?: string; timestamp?: number; path?: string; mutate?: (r: { headers: Record<string, string> }) => void }) => Promise<Response>;
  request: (opts: Parameters<Rig['post']>[0]) => Request;
  release: () => void;
  engaged: () => boolean;
}

/** Fresh databases, a collector and a reviewer key, the owner's rows written directly (as in the D1 console). */
export function rig({ released = true, migrationCount }: { released?: boolean; migrationCount?: number } = {}): Rig {
  const { db, keys } = emulatedDatabases(migrationCount);
  const pairs: Record<string, Pair> = {};
  for (const [keyId, identity] of [['collector-k1', 'collector'], ['reviewer-k1', 'reviewer'], ['collector-k0', 'collector']]) {
    pairs[keyId] = generateKeyPairSync('ed25519');
    keys.sqlite
      .prepare('INSERT INTO ingestion_public_keys VALUES (?, ?, ?, ?, ?)')
      .run(keyId, identity, 'Ed25519', encodePublicKey(pairs[keyId].publicKey), keyId === 'collector-k0' ? 'revoked' : 'active');
  }
  pairs.stranger = generateKeyPairSync('ed25519');
  keys.statements.length = 0;
  const dlq: Rig['dlq'] = { metrics: { backlogCount: 0, backlogBytes: 0, oldestMessageTimestamp: null }, calls: 0 };
  const metrics = async () => {
    dlq.calls++;
    if (!dlq.metrics) throw new Error('metrics unavailable');
    return dlq.metrics;
  };
  const env = { INTEL_DB: db, INTEL_KEYS: asKeysBinding(keys), INTEL_QUARANTINE: emulatedR2(), INTEL_OBJECTS: emulatedR2(), INTEL_QUEUE: emulatedQueue(), INTEL_DLQ_METRICS: asDlqBinding({ metrics }) };
  const logs: Record<string, unknown>[] = [];
  const alerts: string[] = [];
  const clock = { now: 1_800_000_000 };
  const deps = depsFor(env, { now: () => clock.now, log: (e) => logs.push(e), alertOwner: async (code) => void alerts.push(code) });
  const r: Rig = {
    env, dlq, pairs, logs, alerts, clock, deps,
    request: ({ key, kind, body, nonce, timestamp, path, mutate }) => {
      const signed = signIngestionRequest({
        path: path ?? `/v1/batches/${kind}`, body, keyId: key, privateKey: pairs[key].privateKey,
        timestamp: timestamp ?? clock.now, nonce: nonce ?? randomBytes(18).toString('base64url'),
      });
      mutate?.(signed);
      return new Request(ORIGIN + signed.path, { method: 'POST', headers: signed.headers, body: signed.body });
    },
    post: (opts) => handleIngest(r.request(opts), deps),
    release: () => void db.sqlite.prepare("UPDATE kill_switch SET engaged = 0, changed_by = 'owner' WHERE id = 1").run(),
    engaged: () => (db.sqlite.prepare('SELECT engaged FROM kill_switch WHERE id = 1').get() as { engaged: number }).engaged === 1,
  };
  if (released) r.release();
  return r;
}

/** A golden admission or generation as `keyId` would have signed it: that key is the reviewer throughout. `edit` changes it before signing. */
export function signedDecision(r: Rig, path: string, { keyId = 'reviewer-k1', edit }: { keyId?: string; edit?: (doc: Record<string, any>) => void } = {}): Record<string, any> {
  const doc = JSON.parse(golden(path).replaceAll('reviewer-01', keyId)) as Record<string, any>;
  edit?.(doc);
  if (doc.subject) doc.id = admissionId(doc);
  return { ...doc, signature: { keyId, algorithm: 'Ed25519', value: sign(null, Buffer.from(unsignedDigest(doc)), r.pairs[keyId].privateKey).toString('base64url') } };
}

export const body = async (res: Response) => (await res.json()) as Record<string, any>;
export const count = (db: EmulatedD1, table: string) => (db.sqlite.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;

