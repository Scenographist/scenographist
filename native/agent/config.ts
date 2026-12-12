/** Agent configuration for a NAT'd workstation or an owned dedicated host (#388). */
export const AGENT_VERSION = '0.1.0';

export interface AgentConfig {
  mode: 'workstation' | 'dedicated';
  /** Control-plane origin. Outbound HTTPS only; every request and redirect must stay on it. */
  serviceUrl: string;
  environment: string;
  pool: string;
  /** Concurrent job slots. A workstation shares the desk: one slot. */
  slots: number;
  /** Root for per-job, per-attempt private scratch. */
  scratchRoot: string;
  /** Restart state (no credentials). */
  stateFile: string;
  /** Identity file, mode 0600, separate from restart state. */
  identityFile: string;
  /** Upper bounds the agent accepts from any assignment. */
  limits: { wallClockMs: number; scratchBytes: number; inputBytes: number };
  backoff: { initialMs: number; maxMs: number };
}

const NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;
const POSITIVE = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n > 0;

/** Returns every problem, so an operator fixes the file once. */
export function validateConfig(raw: unknown): { ok: true; config: AgentConfig } | { ok: false; errors: string[] } {
  const c = (raw ?? {}) as Partial<AgentConfig>, errors: string[] = [];
  if (c.mode !== 'workstation' && c.mode !== 'dedicated') errors.push('mode must be "workstation" or "dedicated"');
  let url: URL | null = null;
  try { url = new URL(String(c.serviceUrl)); } catch { errors.push('serviceUrl must be an absolute URL'); }
  if (url && url.protocol !== 'https:') errors.push('serviceUrl must use https: the agent only makes outbound HTTPS requests');
  if (url && (url.username || url.password)) errors.push('serviceUrl must not embed credentials');
  if (url && (url.pathname !== '/' || url.search || url.hash)) errors.push('serviceUrl must be an origin with no path, query or fragment');
  for (const key of ['environment', 'pool'] as const) if (typeof c[key] !== 'string' || !NAME.test(c[key]!)) errors.push(`${key} must be a lowercase identifier`);
  if (!POSITIVE(c.slots)) errors.push('slots must be a positive integer');
  else if (c.mode === 'workstation' && c.slots !== 1) errors.push('a workstation runs exactly one slot');
  else if (c.slots > 16) errors.push('slots must be at most 16');
  for (const key of ['scratchRoot', 'stateFile', 'identityFile'] as const) if (typeof c[key] !== 'string' || !c[key]!.startsWith('/')) errors.push(`${key} must be an absolute path`);
  if (typeof c.stateFile === 'string' && c.stateFile === c.identityFile) errors.push('stateFile and identityFile must differ: restart state never holds credentials');
  if (typeof c.scratchRoot === 'string' && ['/', '/tmp', '/home', '/root'].includes(c.scratchRoot.replace(/\/+$/, '') || '/')) errors.push('scratchRoot must be a dedicated directory');
  const l = c.limits;
  if (!l || !POSITIVE(l.wallClockMs) || !POSITIVE(l.scratchBytes) || !POSITIVE(l.inputBytes)) errors.push('limits.wallClockMs, limits.scratchBytes and limits.inputBytes must be positive integers');
  const b = c.backoff;
  if (!b || !POSITIVE(b.initialMs) || !POSITIVE(b.maxMs) || b.maxMs < b.initialMs) errors.push('backoff.initialMs and backoff.maxMs must be positive with max ≥ initial');
  return errors.length ? { ok: false, errors } : { ok: true, config: { ...(c as AgentConfig), serviceUrl: url!.origin } };
}
