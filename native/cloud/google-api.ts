/**
 * The only way to reach Google Cloud from the farm (#1443): plain HTTPS to one
 * project, without a vendor SDK. Calls are listed by name and the owner decides
 * which are allowed (D28), so the caller passes the list and there is no default.
 */
import { EgressRefused } from './egress';

type Fetch = (url: string, init: RequestInit) => Promise<Response>;
const PATHS = {
  'instances.insert': ['POST', 'zones/{zone}/instances'], 'instances.get': ['GET', 'zones/{zone}/instances/{name}'], 'instances.delete': ['DELETE', 'zones/{zone}/instances/{name}'],
  'operations.wait': ['POST', 'zones/{zone}/operations/{name}/wait'], 'disks.delete': ['DELETE', 'zones/{zone}/disks/{name}'],
  'instances.aggregatedList': ['GET', 'aggregated/instances'], 'disks.aggregatedList': ['GET', 'aggregated/disks'], 'addresses.aggregatedList': ['GET', 'aggregated/addresses'], 'snapshots.list': ['GET', 'global/snapshots'],
} as const;
export type GoogleCall = keyof typeof PATHS;
export const GOOGLE_CALLS = Object.keys(PATHS) as GoogleCall[];
export type Json = Record<string, any>;

/** Google said no. Only its short reason is kept: the message names the project. */
export class GoogleError extends Error {
  constructor(readonly call: string, readonly status: number, readonly reason: string) { super(`${call} answered ${status} ${reason}`); }
}
export const word = (s: unknown) => (typeof s === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,80}$/.test(s) ? s : 'unknown');

export function googleApi(o: { project: string; allowed: readonly GoogleCall[]; token(): Promise<string>; fetch: Fetch }) {
  if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(o.project)) throw new EgressRefused('Not a Google project');
  return async (call: GoogleCall, part: { zone?: string; name?: string } = {}, query: Record<string, string> = {}, body?: object): Promise<Json> => {
    if (!o.allowed.includes(call)) throw new EgressRefused(`${call} is not allowed`);
    const [method, path] = PATHS[call];
    const filled = path.replace(/\{(zone|name)\}/g, (_, key: 'zone' | 'name') => {
      if (!/^[a-z0-9][a-z0-9-]{0,80}$/.test(part[key] ?? '')) throw new EgressRefused(`Not a ${key}`);
      return part[key]!;
    });
    const search = Object.keys(query).length ? `?${new URLSearchParams(query)}` : '';
    const response = await o.fetch(`https://compute.googleapis.com/compute/v1/projects/${o.project}/${filled}${search}`, {
      method, redirect: 'manual', headers: { authorization: `Bearer ${await o.token()}`, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (response.status >= 300 && response.status < 400) throw new EgressRefused('The provider answered with a redirect');
    const answer = await response.json().catch(() => null) as Json | null;
    if (!response.ok) throw new GoogleError(call, response.status, word(answer?.error?.errors?.[0]?.reason));
    if (!answer || typeof answer !== 'object') throw new Error('Unreadable provider answer');
    return answer;
  };
}
export type GoogleApi = ReturnType<typeof googleApi>;

const base64url = (b: Uint8Array | string) => btoa(typeof b === 'string' ? b : String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
/** Exchanges a service account's key for tokens of at most an hour, and keeps each until five minutes before its end. */
export function serviceAccountToken(o: { email: string; privateKeyPem: string; scope: 'compute' | 'compute.readonly'; now(): number; fetch: Fetch }): () => Promise<string> {
  const aud = 'https://oauth2.googleapis.com/token';
  let kept: { token: string; untilMs: number } | null = null;
  return async () => {
    if (kept && o.now() < kept.untilMs) return kept.token;
    const der = Uint8Array.from(atob(o.privateKeyPem.replace(/-----[^-]+-----|\s/g, '')), c => c.charCodeAt(0));
    const key = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
    const iat = Math.floor(o.now() / 1000);
    const claim = `${base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${base64url(JSON.stringify({ iss: o.email, scope: `https://www.googleapis.com/auth/${o.scope}`, aud, iat, exp: iat + 3600 }))}`;
    const signature = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(claim)));
    const response = await o.fetch(aud, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${claim}.${base64url(signature)}` }).toString() });
    const answer = await response.json().catch(() => null) as { access_token?: string; expires_in?: number } | null;
    if (!response.ok || !answer?.access_token || !answer.expires_in) throw new GoogleError('token', response.status, 'refused');
    kept = { token: answer.access_token, untilMs: o.now() + (answer.expires_in - 300) * 1000 };
    return kept.token;
  };
}
