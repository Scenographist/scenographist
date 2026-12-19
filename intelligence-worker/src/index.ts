// Worker entry of the intelligence ingestion API (SCENO-INT-19, #599).
//
// Plan: docs/intelligence/resource-plan.json (#598). Example config, not
// deployable: deployment/intelligence/wrangler.intelligence.example.toml.
// Contract and failure handling: docs/intelligence/ingestion.md.
//
// Bindings used here: INTEL_DB, INTEL_KEYS (through readOnlyD1 only),
// INTEL_QUARANTINE and INTEL_OWNER_ALERT. INTEL_OBJECTS, INTEL_QUEUE and
// INTEL_DLQ_METRICS belong to #600 to #602 and are not touched.

import matrix from '../../docs/intelligence/authority-matrix.json' with { type: 'json' };
import { parseJsonl } from '../../scripts/intelligence/bounded-input.mjs';
import { assertNoSecrets } from '../../scripts/intelligence/redact.mjs';
import { validate } from '../../scripts/intelligence/schemas.mjs';
import { handleIngest, type IngestDeps } from './ingest.ts';
import { RegistryCache, readOnlyD1, type D1Like, type R2Like } from './stores.ts';
import { checkIngestionConfig, type IngestionConfig } from './verify.ts';

export interface Env {
  INTEL_DB: D1Like;
  INTEL_KEYS: D1Like;
  INTEL_QUARANTINE: R2Like;
  INTEL_OWNER_ALERT?: { send(message: unknown): Promise<void> };
  INTEL_ALERT_FROM?: string;
  INTEL_ALERT_TO?: string;
}

const config: IngestionConfig = checkIngestionConfig((matrix as unknown as { ingestion: IngestionConfig }).ingestion);
const cacheSeconds = config.authentication.keyManagement.maxRegistryCacheSeconds ?? 60;

let registryCache: { keys: D1Like; cache: RegistryCache } | null = null;

/** One registry cache per isolate, tied to the binding it was built from. */
function registryFor(env: Env): RegistryCache {
  if (!registryCache || registryCache.keys !== env.INTEL_KEYS) {
    registryCache = { keys: env.INTEL_KEYS, cache: new RegistryCache(readOnlyD1(env.INTEL_KEYS), config, cacheSeconds) };
  }
  return registryCache.cache;
}

/**
 * Codes and counts only (resource plan, ownerAlert). The send_email binding
 * fixes the recipient; the From and To addresses are configuration set at
 * provisioning (INTEL_ALERT_FROM, INTEL_ALERT_TO), never committed. Until
 * all three exist the alert is skipped and logged, not faked.
 */
async function alertOwner(env: Env, code: string, counts: Record<string, number>, log: (e: Record<string, unknown>) => void): Promise<void> {
  if (!env.INTEL_OWNER_ALERT || !env.INTEL_ALERT_FROM || !env.INTEL_ALERT_TO) {
    log({ event: 'owner-alert-not-configured', code });
    return;
  }
  const { EmailMessage } = (await import('cloudflare:email' as string)) as { EmailMessage: new (from: string, to: string, raw: string) => unknown };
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
    alertOwner: (code, counts) => alertOwner(env, code, counts, log),
    log,
    ...overrides,
  };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith(config.endpoint.pathPrefix)) return handleIngest(request, depsFor(env));
    return new Response(JSON.stringify({ contract: 'sceno.intelligence.ingestion/v1', error: 'unknown-path' }), {
      status: 404,
      headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
    });
  },
};
