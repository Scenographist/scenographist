/**
 * Guard for a GPU provider's control API (#449, #451). Only the exact method
 * and path pairs listed are sent, over https, to one host. The list and the
 * host are the owner's (D28), so neither is filled in here.
 */
export interface EgressRule { method: 'GET' | 'POST' | 'DELETE'; /** ":id" matches one opaque id. */ path: string }
type Fetch = (url: string, init: RequestInit) => Promise<Response>;

export class EgressRefused extends Error {}

export function providerApi(o: { origin: string; rules: readonly EgressRule[]; token: string; fetch: Fetch }) {
  const base = new URL(o.origin);
  if (base.protocol !== 'https:' || o.origin !== base.origin) throw new EgressRefused('The provider origin must be a bare https origin');
  const rules = o.rules.map(rule => ({
    method: rule.method,
    path: new RegExp(`^${rule.path.split('/').map(part => part === ':id' ? '[A-Za-z0-9_-]{1,80}' : part.replace(/[^A-Za-z0-9_-]/g, '\\$&')).join('/')}$`),
  }));
  return async (method: EgressRule['method'], path: string, body?: unknown): Promise<Response> => {
    // Compare the path exactly as written: no query, dot segment, encoding or other host can pass.
    if (!rules.some(rule => rule.method === method && rule.path.test(path))) throw new EgressRefused(`${method} is not allowed for this provider path`);
    const response = await o.fetch(o.origin + path, {
      method, redirect: 'manual',
      headers: { authorization: `Bearer ${o.token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (response.status >= 300 && response.status < 400) throw new EgressRefused('The provider answered with a redirect');
    return response;
  };
}
