// Signed ingestion requests, verified with WebCrypto (SCENO-INT-19, #599).
//
// A port of verifyIngestionRequest() in scripts/intelligence/authority.mjs
// (#582) that runs in a Worker: no node: modules, Ed25519 through
// crypto.subtle. The checks, their order, the reason names and the statuses
// are the same; test/verify.test.ts runs every case of
// scripts/intelligence/fixtures/int-02/ingestion.json through both and
// requires equal answers.
//
// One difference in shape, none in outcome: the key registry is prepared
// once (validated, keys imported) and reused for up to maxRegistryCacheSeconds,
// instead of being re-validated on every request. An invalid registry still
// gives invalid-configuration on every request until it is fixed.

export type IngestionReason =
  | 'accepted' | 'invalid-configuration' | 'nonce-store-unavailable' | 'malformed-request' | 'method-not-allowed'
  | 'unknown-path' | 'body-too-large' | 'unknown-key' | 'revoked-key' | 'identity-not-ingestion-writer' | 'expired'
  | 'future-dated' | 'body-digest-mismatch' | 'bad-signature' | 'wrong-scope' | 'replayed-nonce';

export interface IngestionConfig {
  endpoint: { method: string; pathPrefix: string };
  kinds: string[];
  writers: { identity: string; kinds: string[]; neverKinds: string[] }[];
  maxBodyBytes: number;
  authentication: {
    scheme: string;
    headers: { keyId: string; timestamp: string; nonce: string; contentSha256: string; signature: string };
    keyIdPattern: string;
    timestampPattern: string;
    noncePattern: string;
    keyManagement: { maxActiveKeysPerIdentity: number; maxRegistryCacheSeconds?: number };
  };
  replay: { windowSeconds: number; maxFutureSkewSeconds: number; nonceRetentionSeconds: number };
  responses: { reason: string; status: number }[];
}

/** One row of the registry (schemas/intelligence/ingestion-public-keys.schema.json). */
export interface PublicKeyRow {
  keyId: string;
  identity: string;
  algorithm: string;
  publicKey: string;
  status: string;
}

export interface PreparedRegistry {
  ok: boolean;
  keys: Map<string, { identity: string; status: string; key: CryptoKey }>;
}

export interface SignedRequest {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: string | Uint8Array;
}

export type ClaimNonce = (keyId: string, nonce: string, expiresAt: number) => unknown;

export interface Decision {
  allow: boolean;
  reason: IngestionReason;
  status: number;
  identity?: string;
  keyId?: string;
  kind?: string;
  nonceExpiresAt?: number;
}

const KEY_ID = /^[a-z][a-z0-9-]{2,63}$/;
const IDENTITY = /^[a-z][a-z0-9-]{0,63}$/;
const RAW_KEY = /^[A-Za-z0-9_-]{43}$/;
const MAX_KEYS = 64;
const ROW_FIELDS = ['algorithm', 'identity', 'keyId', 'publicKey', 'status'];

const encoder = new TextEncoder();
const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;

/** base64url without padding, strict: the decoded bytes re-encode to the same text, or null. */
export function base64urlDecode(text: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) return null;
  const b64 = text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4);
  let bin: string;
  try {
    bin = atob(b64);
  } catch {
    return null;
  }
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return base64urlEncode(bytes) === text ? bytes : null;
}

export function base64urlEncode(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>));
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** The string a client signs (authority.md, "Canonical request"). */
export function canonicalIngestionString(scheme: string, p: { method: string; path: string; bodySha256: string; timestamp: string; nonce: string; keyId: string }): string {
  return [scheme, p.method, p.path, p.bodySha256, p.timestamp, p.nonce, p.keyId].join('\n');
}

/** Checks the parts of the ingestion config this verifier reads. Throws on anything missing. */
export function checkIngestionConfig(c: IngestionConfig): IngestionConfig {
  const ok =
    isPlainObject(c) && isPlainObject(c.endpoint) && typeof c.endpoint.method === 'string' && typeof c.endpoint.pathPrefix === 'string' &&
    Array.isArray(c.kinds) && Array.isArray(c.writers) && Number.isSafeInteger(c.maxBodyBytes) && c.maxBodyBytes > 0 &&
    isPlainObject(c.authentication) && isPlainObject(c.authentication.headers) && isPlainObject(c.authentication.keyManagement) &&
    Number.isSafeInteger(c.authentication.keyManagement.maxActiveKeysPerIdentity) &&
    isPlainObject(c.replay) && Number.isSafeInteger(c.replay.windowSeconds) && Number.isSafeInteger(c.replay.maxFutureSkewSeconds) &&
    c.replay.nonceRetentionSeconds >= c.replay.windowSeconds + c.replay.maxFutureSkewSeconds && Array.isArray(c.responses);
  if (!ok) throw new Error('invalid ingestion config');
  return c;
}

/** The status the matrix gives a reason. */
export function statusOf(config: IngestionConfig, reason: string): number {
  return config.responses.find((r) => r.reason === reason)?.status ?? 500;
}

/**
 * Validates the registry rows and imports their keys, with the rules of
 * verifyIngestionRequest: schema shape, unique key ids, one key pair per key
 * id, canonical encoding, and at most maxActiveKeysPerIdentity active keys per
 * identity. Never throws: a bad registry gives { ok: false }.
 */
export async function prepareRegistry(rows: unknown, config: IngestionConfig): Promise<PreparedRegistry> {
  const bad: PreparedRegistry = { ok: false, keys: new Map() };
  try {
    if (!Array.isArray(rows) || rows.length > MAX_KEYS) return bad;
    for (const r of rows) {
      if (!isPlainObject(r) || Object.keys(r).sort().join() !== ROW_FIELDS.join()) return bad;
      if (typeof r.keyId !== 'string' || !KEY_ID.test(r.keyId) || typeof r.identity !== 'string' || !IDENTITY.test(r.identity)) return bad;
      if (r.algorithm !== 'Ed25519' || typeof r.publicKey !== 'string' || !RAW_KEY.test(r.publicKey) || (r.status !== 'active' && r.status !== 'revoked')) return bad;
    }
    const list = rows as PublicKeyRow[];
    if (new Set(list.map((k) => k.keyId)).size !== list.length) return bad;
    if (new Set(list.map((k) => k.publicKey)).size !== list.length) return bad;
    const active = list.filter((k) => k.status === 'active').map((k) => k.identity);
    const cap = config.authentication.keyManagement.maxActiveKeysPerIdentity;
    if (active.some((id) => active.filter((x) => x === id).length > cap)) return bad;
    const keys: PreparedRegistry['keys'] = new Map();
    for (const k of list) {
      const raw = base64urlDecode(k.publicKey);
      if (!raw || raw.length !== 32) return bad;
      const key = await crypto.subtle.importKey('jwk', { kty: 'OKP', crv: 'Ed25519', x: k.publicKey }, { name: 'Ed25519' }, false, ['verify']);
      keys.set(k.keyId, { identity: k.identity, status: k.status, key });
    }
    return { ok: true, keys };
  } catch {
    return bad;
  }
}

/**
 * Verifies one request against a prepared registry. Never throws. Claims the
 * nonce last, once every other check has passed.
 */
export async function verifyRequest(args: { request: SignedRequest; now: number; claimNonce: ClaimNonce; registry: PreparedRegistry; config: IngestionConfig }): Promise<Decision> {
  const { config } = args;
  const deny = (reason: IngestionReason): Decision => ({ allow: false, reason, status: statusOf(config, reason) });
  try {
    const { request, now, claimNonce, registry } = args;
    if (!registry?.ok || !Number.isSafeInteger(now) || now < 0 || typeof claimNonce !== 'function') return deny('invalid-configuration');

    if (!isPlainObject(request) || typeof request.method !== 'string' || typeof request.path !== 'string' || !isPlainObject(request.headers)) return deny('malformed-request');
    const { method, path, headers, body } = request;
    if (typeof body !== 'string' && !(body instanceof Uint8Array)) return deny('malformed-request');
    if (Object.keys(headers).some((k) => k !== k.toLowerCase() || typeof headers[k] !== 'string')) return deny('malformed-request');
    if (method !== config.endpoint.method) return deny('method-not-allowed');
    const kind = path.startsWith(config.endpoint.pathPrefix) ? path.slice(config.endpoint.pathPrefix.length) : null;
    if (kind === null || !config.kinds.includes(kind)) return deny('unknown-path');
    const bytes = typeof body === 'string' ? encoder.encode(body) : body;
    if (bytes.length > config.maxBodyBytes) return deny('body-too-large');

    const auth = config.authentication;
    const h = auth.headers;
    const keyId = headers[h.keyId];
    const timestamp = headers[h.timestamp];
    const nonce = headers[h.nonce];
    const contentSha256 = headers[h.contentSha256];
    const signature = headers[h.signature];
    if (typeof keyId !== 'string' || !new RegExp(auth.keyIdPattern, 'u').test(keyId)) return deny('malformed-request');
    if (typeof timestamp !== 'string' || !new RegExp(auth.timestampPattern, 'u').test(timestamp)) return deny('malformed-request');
    if (typeof nonce !== 'string' || !new RegExp(auth.noncePattern, 'u').test(nonce)) return deny('malformed-request');
    if (typeof contentSha256 !== 'string' || !/^[0-9a-f]{64}$/u.test(contentSha256)) return deny('malformed-request');
    if (typeof signature !== 'string' || !/^[A-Za-z0-9_-]{86}$/u.test(signature)) return deny('malformed-request');
    const sigBytes = base64urlDecode(signature);
    if (!sigBytes || sigBytes.length !== 64) return deny('malformed-request');

    const entry = registry.keys.get(keyId);
    if (!entry) return deny('unknown-key');
    if (entry.status !== 'active') return deny('revoked-key');
    const writer = config.writers.find((w) => w.identity === entry.identity);
    if (!writer) return deny('identity-not-ingestion-writer');

    const ts = Number(timestamp);
    if (ts < now - config.replay.windowSeconds) return deny('expired');
    if (ts > now + config.replay.maxFutureSkewSeconds) return deny('future-dated');

    const bodySha256 = await sha256Hex(bytes);
    if (bodySha256 !== contentSha256) return deny('body-digest-mismatch');
    const canonical = canonicalIngestionString(auth.scheme, { method, path, bodySha256, timestamp, nonce, keyId });
    let valid = false;
    try {
      valid = await crypto.subtle.verify({ name: 'Ed25519' }, entry.key, sigBytes as Uint8Array<ArrayBuffer>, encoder.encode(canonical));
    } catch {
      valid = false;
    }
    if (!valid) return deny('bad-signature');

    if (!writer.kinds.includes(kind) || writer.neverKinds.includes(kind)) return deny('wrong-scope');

    const expiresAt = ts + config.replay.windowSeconds + config.replay.maxFutureSkewSeconds;
    let claim: unknown;
    try {
      claim = await claimNonce(keyId, nonce, expiresAt);
    } catch {
      return deny('nonce-store-unavailable');
    }
    if (claim === 'seen') return deny('replayed-nonce');
    if (claim !== 'claimed') return deny('nonce-store-unavailable');
    return { allow: true, reason: 'accepted', status: statusOf(config, 'accepted'), identity: entry.identity, keyId, kind, nonceExpiresAt: expiresAt };
  } catch {
    return { allow: false, reason: 'invalid-configuration', status: 500 };
  }
}
