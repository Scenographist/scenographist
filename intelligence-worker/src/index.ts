// Worker entry of the intelligence ingestion API (SCENO-INT-19, #599).
//
// Plan: docs/intelligence/resource-plan.json (#598). Example config, not
// deployable: deployment/intelligence/wrangler.intelligence.example.toml.
// Contract and failure handling: docs/intelligence/ingestion.md.
//
// Bindings used here: INTEL_DB, INTEL_KEYS (through readOnlyD1 only),
// INTEL_QUARANTINE and INTEL_OWNER_ALERT. INTEL_DB also holds the metadata
// and outbox of #600 (metadata.ts). INTEL_QUEUE carries the outbox to the
// queue consumer, and INTEL_DLQ_METRICS, a service binding to the metrics-only
// Worker (../dlq-metrics), is read for metrics() only (#601, queue.ts).
// INTEL_OBJECTS stores verified evidence only (#602).

// First: freezes the isolate's built-ins before any other module runs (lockdown.ts, #674 review 13).
import './lockdown.ts';
import matrix from '../../docs/intelligence/authority-matrix.json' with { type: 'json' };
import { parseJsonl } from '../../scripts/intelligence/bounded-input.mjs';
import { assertNoSecrets } from '../../scripts/intelligence/redact.mjs';
import { loadSchema, recordDigest, validate } from '../../scripts/intelligence/schemas.mjs';
import { handleIngest, type IngestDeps } from './ingest.ts';
import { reconcile } from './metadata.ts';
import { promoteVerified, reportRetention, RETENTION_CRON, type VerifiedObjectBucket } from './objects.ts';
import {
  consumeBatch,
  dispatchOutbox,
  DISPATCH_LIMIT,
  claimDlqAlert,
  releaseDlqAlert,
  readDlqMetrics,
  recordDlqStatus,
  sweepStuckQueued,
  type DlqMetricsBinding,
  type MessageBatchLike,
  type QueueProducer,
} from './queue.ts';
import { pruneNonces, readKillSwitch, RegistryCache, readOnlyD1, type D1Batchable, type D1Like, type KeysBinding, type R2Readable } from './stores.ts';
import { checkIngestionConfig, type IngestionConfig } from './verify.ts';

export interface Env {
  INTEL_DB: D1Batchable;
  INTEL_KEYS: KeysBinding;
  INTEL_QUARANTINE: R2Readable;
  INTEL_OBJECTS: VerifiedObjectBucket;
  INTEL_QUEUE: QueueProducer;
  INTEL_DLQ_METRICS: DlqMetricsBinding;
  INTEL_OWNER_ALERT?: { send(message: unknown): Promise<void> };
  INTEL_ALERT_FROM?: string;
  INTEL_ALERT_TO?: string;
}

/**
 * Freezes a value and everything it holds. The run functions read `config`, so nothing may change it
 * after review: under the lockdown a frozen array also refuses an own `includes` (fifth review of #679,
 * PIN-MUT-CONFIG-1).
 */
function deepFrozen<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    for (const key of Object.keys(value)) deepFrozen((value as Record<string, unknown>)[key]);
    Object.freeze(value);
  }
  return value;
}

const config: IngestionConfig = deepFrozen(checkIngestionConfig((matrix as unknown as { ingestion: IngestionConfig }).ingestion));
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
      for (const k of Object.keys(node)) {
        const v = (node as Record<string, unknown>)[k];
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
  // send_email refuses a raw message without Message-ID (E_FIELD_MISSING); Date is required by RFC 5322 (#674 review 14).
  const domain = env.INTEL_ALERT_FROM.slice(env.INTEL_ALERT_FROM.lastIndexOf('@') + 1);
  const raw = [
    `From: ${env.INTEL_ALERT_FROM}`,
    `To: ${env.INTEL_ALERT_TO}`,
    `Message-ID: <${crypto.randomUUID()}@${domain}>`,
    `Date: ${new Date().toUTCString()}`,
    `Subject: [sceno-intel] ${code}`,
    'Content-Type: text/plain; charset=utf-8',
    '',
    `code: ${code}`,
    ...Object.keys(counts).map((k) => `${k}: ${counts[k]}`),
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

/** The daily cron of the resource plan (crons[0]): reconciliation (#600), then the stuck sweep and the outbox dispatch (#601). */
export const DAILY_CRON = '23 3 * * *';
/** The dead-letter check's own daily cron (resource plan crons[1], killSwitch.exemptCrons): it runs while the kill switch is engaged. */
export const DLQ_MONITOR_CRON = '17 3 * * *';
/** An object younger than this may belong to an ingest still writing its row. */
export const RECONCILE_GRACE_SECONDS = 900;
/** The listing held in memory per run; past it the object checks are skipped and logged (#602 keeps quarantine bounded). */
export const RECONCILE_MAX_OBJECTS = 200_000;
/** Outbox repairs and unprocessed batch rows checked per run. */
export const RECONCILE_MAX_ROWS = 10_000;
/** Outbox messages sent after each accepted ingest; the daily run sends what is left. */
export const DISPATCH_AFTER_ACCEPT = 10;
/** sendBatch calls per daily run (DISPATCH_LIMIT messages each). */
export const DAILY_DISPATCH_ROUNDS = 20;
/** Stuck queued batches dead-lettered per daily run. */
export const STUCK_SWEEP_LIMIT = 1_000;

const consoleLog = (entry: Record<string, unknown>) => console.log(JSON.stringify(entry));
const nowSeconds = () => Math.floor(Date.now() / 1000);

/** What a Worker's ctx offers: work that outlives the response. */
export interface WaitUntil {
  waitUntil(promise: Promise<unknown>): void;
}

export interface DailyOptions {
  log?: (entry: Record<string, unknown>) => void;
  /** The owner alert; by default alertOwner on INTEL_OWNER_ALERT. */
  alert?: (code: string, counts: Record<string, number>) => Promise<void>;
}

/**
 * The scheduled entry. DLQ_MONITOR_CRON goes to runDlqMonitor, before any
 * kill-switch read: the owner exempted it (resource plan killSwitch.exemptCrons).
 * DAILY_CRON is the daily run: it checks the kill switch first and stops
 * while it is engaged (resource plan crons[0], stopsWhenKillSwitchEngaged).
 * Then: expired nonces are deleted, partial writes reconciled (#600),
 * batches stuck in queued dead-lettered (before the dispatch, so a replay
 * sent in this run is never swept), and the outbox and owner-approved
 * replays sent (#601). A failed step does not stop the later ones; the run
 * then fails, so the platform records it. It never deletes an object or a
 * batch row. Other crons are not #600's or #601's and do nothing here.
 */
export async function runDaily(controller: { cron: string; scheduledTime: number }, env: Env, opts: DailyOptions = {}): Promise<void> {
  if (controller.cron === DLQ_MONITOR_CRON) return runDlqMonitor(controller, env, opts);
  const log = opts.log ?? consoleLog;
  const now = Math.floor(controller.scheduledTime / 1000);
  if (controller.cron === RETENTION_CRON) {
    if ((await readKillSwitch(env.INTEL_DB)).engaged) {
      log({ event: 'retention-skipped', reason: 'kill-switch-engaged' });
      return;
    }
    log({ event: 'retention-report', ...await reportRetention(env.INTEL_QUARANTINE, env.INTEL_OBJECTS, now, null) });
    return;
  }
  if (controller.cron !== DAILY_CRON) return;
  if ((await readKillSwitch(env.INTEL_DB)).engaged) {
    log({ event: 'reconcile-skipped', reason: 'kill-switch-engaged' });
    return;
  }
  const failed: string[] = [];
  const step = async (name: string, run: () => Promise<void>) => {
    try {
      await run();
    } catch {
      failed.push(name);
      log({ event: 'daily-step-failed', step: name });
    }
  };
  await step('reconcile', async () => {
    const noncesDeleted = await pruneNonces(env.INTEL_DB, now);
    const report = await reconcile(env.INTEL_DB, env.INTEL_QUARANTINE, { now, graceSeconds: RECONCILE_GRACE_SECONDS, maxObjects: RECONCILE_MAX_OBJECTS, maxRows: RECONCILE_MAX_ROWS });
    log({ event: report.complete ? 'reconciled' : 'reconcile-incomplete', noncesDeleted, ...report });
  });
  await step('stuck-queued', async () => {
    const deadLettered = await sweepStuckQueued(env.INTEL_DB, { now, limit: STUCK_SWEEP_LIMIT });
    if (deadLettered) log({ event: 'stuck-queued-dead-lettered', batches: deadLettered });
  });
  await step('dispatch', async () => {
    for (let round = 0; round < DAILY_DISPATCH_ROUNDS; round++) {
      const r = await dispatchOutbox(env.INTEL_DB, env.INTEL_QUEUE, { now, limit: DISPATCH_LIMIT, log });
      if (r.failed) throw new Error('dispatch-failed');
      if (r.skipped || r.dispatched + r.replayed < DISPATCH_LIMIT) break;
    }
  });
  if (failed.length) throw new Error(`daily run failed: ${failed.join(', ')}`);
}

/**
 * The dead-letter check (#601, resource plan crons[1]): the queue's depth
 * and oldest message written to dlq_status, with one owner alert a day for
 * a message older than 10 days. It does not read the kill switch: the owner
 * exempted it, because messages in the dead-letter queue keep ageing towards
 * the 14-day retention while the switch is engaged. It does only what the
 * exemption allows (dlq-metrics-read, dlq-status-write,
 * owner-alert-dlq-near-expiry): no dispatch, no sweep, no reconcile. A
 * failure fails the run, so the platform records it and the next run tries
 * again. Other crons do nothing here.
 */
export async function runDlqMonitor(controller: { cron: string; scheduledTime: number }, env: Env, opts: DailyOptions = {}): Promise<void> {
  if (controller.cron !== DLQ_MONITOR_CRON) return;
  const log = opts.log ?? consoleLog;
  const alert = opts.alert ?? ((code: string, counts: Record<string, number>) => alertOwner(env, code, counts, log));
  const now = Math.floor(controller.scheduledTime / 1000);
  try {
    const status = await recordDlqStatus(env.INTEL_DB, await readDlqMetrics(env.INTEL_DLQ_METRICS), now);
    log({ event: 'dlq-status', ...status });
    const claim = status.alertDue ? await claimDlqAlert(env.INTEL_DB, now) : false;
    if (claim) {
      try {
        await alert('dlq-expiry-warning', { backlogCount: status.backlogCount, oldestMessageAgeDays: Math.floor((status.oldestMessageAgeSeconds ?? 0) / 86_400) });
      } catch (e) {
        await releaseDlqAlert(env.INTEL_DB, now, claim.previous);
        throw e;
      }
    }
  } catch {
    log({ event: 'daily-step-failed', step: 'dlq-status' });
    throw new Error('dead-letter check failed: dlq-status');
  }
}

/** The processing queue's consumer (#601): see consumeBatch. The kill switch is read first. */
export async function runQueue(batch: MessageBatchLike, env: Env, opts: { log?: (entry: Record<string, unknown>) => void; now?: () => number } = {}): Promise<void> {
  await consumeBatch(batch, {
    db: env.INTEL_DB,
    kinds: config.kinds,
    now: opts.now ?? nowSeconds,
    process: (message) => promoteVerified(env.INTEL_DB, env.INTEL_QUARANTINE, env.INTEL_OBJECTS, message),
    log: opts.log ?? consoleLog,
  });
}

export default {
  scheduled: (controller: { cron: string; scheduledTime: number }, env: Env) => runDaily(controller, env),
  queue: (batch: MessageBatchLike, env: Env) => runQueue(batch, env),
  async fetch(request: Request, env: Env, ctx?: WaitUntil): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith(config.endpoint.pathPrefix)) {
      const response = await handleIngest(request, depsFor(env));
      // A new batch was accepted: send its outbox message after the response. If this fails, the daily run sends it.
      if (response.status === 202 && ctx) {
        ctx.waitUntil(
          dispatchOutbox(env.INTEL_DB, env.INTEL_QUEUE, { now: nowSeconds(), limit: DISPATCH_AFTER_ACCEPT, log: consoleLog }).catch(() => consoleLog({ event: 'dispatch-failed', after: 'accept' })),
        );
      }
      return response;
    }
    return new Response(JSON.stringify({ contract: 'sceno.intelligence.ingestion/v1', error: 'unknown-path' }), {
      status: 404,
      headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
    });
  },
};
