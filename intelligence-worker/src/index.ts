// Worker entry of the intelligence ingestion API (SCENO-INT-19, #599).
//
// Plan: docs/intelligence/resource-plan.json (#598). Example config, not
// deployable: deployment/intelligence/wrangler.intelligence.example.toml.
// Contract and failure handling: docs/intelligence/ingestion.md.
//
// Bindings used here: INTEL_DB, INTEL_KEYS (through readOnlyD1 only),
// INTEL_QUARANTINE and INTEL_OWNER_ALERT. INTEL_DB also holds the metadata
// and outbox of #600 (metadata.ts). INTEL_OBJECTS, INTEL_QUEUE and
// INTEL_DLQ_METRICS belong to #601 and #602 and are not touched.

import matrix from '../../docs/intelligence/authority-matrix.json' with { type: 'json' };
import { parseJsonl } from '../../scripts/intelligence/bounded-input.mjs';
import { assertNoSecrets } from '../../scripts/intelligence/redact.mjs';
import { loadSchema, recordDigest, validate } from '../../scripts/intelligence/schemas.mjs';
import { handleIngest, type IngestDeps } from './ingest.ts';
import { reconcile } from './metadata.ts';
import { pruneNonces, readKillSwitch, RegistryCache, readOnlyD1, type D1Batchable, type D1Like, type KeysBinding, type R2Listable } from './stores.ts';
import { checkIngestionConfig, type IngestionConfig } from './verify.ts';

export interface Env {
  INTEL_DB: D1Batchable;
  INTEL_KEYS: KeysBinding;
  INTEL_QUARANTINE: R2Listable;
  INTEL_OWNER_ALERT?: { send(message: unknown): Promise<void> };
  INTEL_ALERT_FROM?: string;
  INTEL_ALERT_TO?: string;
}

const config: IngestionConfig = checkIngestionConfig((matrix as unknown as { ingestion: IngestionConfig }).ingestion);
const cacheSeconds = config.authentication.keyManagement.maxRegistryCacheSeconds ?? 60;

/** Keyed on the read-only view, so the raw key binding is never held here. */
const registryCaches = new WeakMap<D1Like, RegistryCache>();

/** One registry cache per isolate and key database. The only place INTEL_KEYS is named. */
function registryFor(env: Env): RegistryCache {
  const keys = readOnlyD1(env.INTEL_KEYS);
  let cache = registryCaches.get(keys);
  if (!cache) {
    cache = new RegistryCache(keys, config, cacheSeconds);
    registryCaches.set(keys, cache);
  }
  return cache;
}

const fieldNameCache = new Map<string, ReadonlySet<string>>();

/** Every name under a "properties" keyword anywhere in the kind's schema (#583). */
export function schemaFieldNames(kind: string): ReadonlySet<string> {
  let names = fieldNameCache.get(kind);
  if (!names) {
    const found = new Set<string>();
    const walk = (node: unknown): void => {
      if (Array.isArray(node)) return node.forEach(walk);
      if (node === null || typeof node !== 'object') return;
      for (const [k, v] of Object.entries(node)) {
        if (k === 'properties' && v !== null && typeof v === 'object' && !Array.isArray(v)) Object.keys(v).forEach((n) => found.add(n));
        walk(v);
      }
    };
    walk(loadSchema(kind));
    names = found;
    fieldNameCache.set(kind, names);
  }
  return names;
}

type EmailModule = { EmailMessage: new (from: string, to: string, raw: string) => unknown };

/**
 * Codes and counts only (resource plan, ownerAlert). The send_email binding
 * fixes the recipient; the From and To addresses are configuration set at
 * provisioning (INTEL_ALERT_FROM, INTEL_ALERT_TO), never committed. Until
 * all three exist the alert is logged as not configured and left pending,
 * never faked.
 */
export async function alertOwner(
  env: Env,
  code: string,
  counts: Record<string, number>,
  log: (e: Record<string, unknown>) => void,
  loadEmail: () => Promise<EmailModule> = async () => (await import('cloudflare:email' as string)) as EmailModule,
): Promise<void> {
  if (!env.INTEL_OWNER_ALERT || !env.INTEL_ALERT_FROM || !env.INTEL_ALERT_TO) {
    log({ event: 'owner-alert-not-configured', code });
    // Not sent, so it stays pending in the kill-switch row and is sent once configured.
    throw new Error('owner-alert-not-configured');
  }
  const { EmailMessage } = await loadEmail();
  const raw = [
    `From: ${env.INTEL_ALERT_FROM}`,
    `To: ${env.INTEL_ALERT_TO}`,
    `Subject: [sceno-intel] ${code}`,
    'Content-Type: text/plain; charset=utf-8',
    '',
    `code: ${code}`,
    ...Object.entries(counts).map(([k, v]) => `${k}: ${v}`),
  ].join('\r\n');
  await env.INTEL_OWNER_ALERT.send(new EmailMessage(env.INTEL_ALERT_FROM, env.INTEL_ALERT_TO, raw));
}

export function depsFor(env: Env, overrides: Partial<IngestDeps> = {}): IngestDeps {
  const log = overrides.log ?? ((entry: Record<string, unknown>) => console.log(JSON.stringify(entry)));
  return {
    config,
    now: () => Math.floor(Date.now() / 1000),
    registry: (now) => registryFor(env).get(now),
    db: env.INTEL_DB,
    quarantine: env.INTEL_QUARANTINE,
    parseJsonl: (bytes) => parseJsonl(bytes),
    assertNoSecrets: (value) => assertNoSecrets(value),
    validateRecord: (kind, record) => validate(kind, record),
    fieldNames: (kind) => schemaFieldNames(kind),
    recordDigest: (record) => recordDigest(record),
    alertOwner: (code, counts) => alertOwner(env, code, counts, log),
    log,
    ...overrides,
  };
}

/** The daily cron of the resource plan (crons[0]): reconciliation here (#600); the dead-letter status is #601's. */
export const DAILY_CRON = '23 3 * * *';
/** An object younger than this may belong to an ingest still writing its row. */
export const RECONCILE_GRACE_SECONDS = 900;
/** The listing held in memory per run; past it the object checks are skipped and logged (#602 keeps quarantine bounded). */
export const RECONCILE_MAX_OBJECTS = 200_000;
/** Outbox repairs and unprocessed batch rows checked per run. */
export const RECONCILE_MAX_ROWS = 10_000;

export default {
  /**
   * The daily run: checks the kill switch first and stops while it is
   * engaged (resource plan crons[0], stopsWhenKillSwitchEngaged); then
   * deletes expired nonces and reconciles partial writes. It never deletes
   * an object or a batch row. Other crons are not #600's and do nothing here.
   */
  async scheduled(controller: { cron: string; scheduledTime: number }, env: Env): Promise<void> {
    const log = (entry: Record<string, unknown>) => console.log(JSON.stringify(entry));
    if (controller.cron !== DAILY_CRON) return;
    const now = Math.floor(controller.scheduledTime / 1000);
    if ((await readKillSwitch(env.INTEL_DB)).engaged) {
      log({ event: 'reconcile-skipped', reason: 'kill-switch-engaged' });
      return;
    }
    const noncesDeleted = await pruneNonces(env.INTEL_DB, now);
    const report = await reconcile(env.INTEL_DB, env.INTEL_QUARANTINE, { now, graceSeconds: RECONCILE_GRACE_SECONDS, maxObjects: RECONCILE_MAX_OBJECTS, maxRows: RECONCILE_MAX_ROWS });
    log({ event: report.complete ? 'reconciled' : 'reconcile-incomplete', noncesDeleted, ...report });
  },

  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith(config.endpoint.pathPrefix)) return handleIngest(request, depsFor(env));
    return new Response(JSON.stringify({ contract: 'sceno.intelligence.ingestion/v1', error: 'unknown-path' }), {
      status: 404,
      headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
    });
  },
};
