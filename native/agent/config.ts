/** Agent configuration for a NAT'd workstation, an owned dedicated host or a disposable cloud host (#388, #415). */
import type { RecipeLimits } from './usage';

export const AGENT_VERSION = '0.1.0';

/**
 * Optional profile for a rented, disposable VM (#415). The node still runs in
 * mode 'dedicated' and uses the same enrollment, lease and storage-grant
 * protocol; the profile only adds what policy, identification and teardown
 * need. It carries no account, project, credential or provider identifiers.
 */
export interface CloudHostProfile {
  class: 'cloud-ephemeral';
  /** Operator-facing label. Not unique: identity is the enrolled nodeId. */
  displayName: string;
  region: string;
  /** Hard end of the VM's life, scheduled provider-side at provisioning. */
  expiresAt: string;
  /** The agent stops claiming this long before expiresAt, and refuses work that would outlive it. */
  drainMs: number;
  /** Image this VM booted from (native/cloud build manifest). */
  image: { revision: string; manifestDigest: string };
}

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
  limits: { wallClockMs: number; scratchBytes: number; inputBytes: number;
    /** Limits on one running recipe. Absent: three quarters of memory shared between slots, 64 processes, 512 processes and threads, and all processors for its wall clock. */
    recipe?: Partial<RecipeLimits> };
  backoff: { initialMs: number; maxMs: number };
  host?: CloudHostProfile;
  /**
   * 'required': recipes run without a network, privileges or sight of this
   * agent's files, and the agent does not start unless a probe confirms it.
   * Needs Linux user namespaces. Absent: recipes run as an ordinary child process.
   */
  recipeIsolation?: 'required';
  /**
   * A control group that this agent alone may manage, such as the one systemd delegates
   * to its service. The kernel then enforces recipe limits, and the agent does not
   * start unless a probe shows that they hold. Needs `recipeIsolation`.
   */
  recipeCgroup?: string;
}

/** A job or attempt. It names a folder, so it can never be a path. */
export const ID = /^[A-Za-z0-9_-]{1,80}$/;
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
  for (const [key, value] of Object.entries(l?.recipe ?? {})) if (!['memoryBytes', 'processes', 'tasks', 'cpuMs', 'cpus'].includes(key) || !POSITIVE(value)) errors.push(`limits.recipe.${key} must be memoryBytes, processes, tasks, cpuMs or cpus, as a positive integer`);
  const b = c.backoff;
  if (!b || !POSITIVE(b.initialMs) || !POSITIVE(b.maxMs) || b.maxMs < b.initialMs) errors.push('backoff.initialMs and backoff.maxMs must be positive with max ≥ initial');
  if (c.recipeIsolation !== undefined && c.recipeIsolation !== 'required') errors.push('recipeIsolation must be "required" or absent');
  if (c.recipeCgroup !== undefined && (typeof c.recipeCgroup !== 'string' || !/^\/sys\/fs\/cgroup(?:\/(?!\.{1,2}(?:\/|$))[A-Za-z0-9_.@-]+)+$/.test(c.recipeCgroup))) errors.push('recipeCgroup must be a folder below /sys/fs/cgroup');
  if (c.recipeCgroup !== undefined && c.recipeIsolation !== 'required') errors.push('recipeCgroup needs recipeIsolation "required"');
  if (c.host !== undefined) errors.push(...hostProblems(c.host, c.mode));
  return errors.length ? { ok: false, errors } : { ok: true, config: { ...(c as AgentConfig), serviceUrl: url!.origin } };
}

const HOST_KEYS = ['class', 'displayName', 'region', 'expiresAt', 'drainMs', 'image'];
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
/** A closed shape: an unknown key (for example a pasted provider token) is an error, not ignored. */
export function hostProblems(raw: unknown, mode: unknown): string[] {
  const h = (raw ?? {}) as Partial<CloudHostProfile>, errors: string[] = [];
  if (typeof raw !== 'object' || raw === null) return ['host must be an object'];
  if (mode !== 'dedicated') errors.push('host profile requires mode "dedicated"');
  for (const key of Object.keys(h)) if (!HOST_KEYS.includes(key)) errors.push(`host.${key} is not a recognised field; credentials and account identifiers never belong in agent config`);
  if (h.class !== 'cloud-ephemeral') errors.push('host.class must be "cloud-ephemeral"');
  if (typeof h.displayName !== 'string' || !/^[\x20-\x7e]{1,64}$/.test(h.displayName)) errors.push('host.displayName must be 1–64 printable ASCII characters');
  if (typeof h.region !== 'string' || !NAME.test(h.region)) errors.push('host.region must be a lowercase identifier');
  if (typeof h.expiresAt !== 'string' || !ISO_UTC.test(h.expiresAt) || Number.isNaN(Date.parse(h.expiresAt))) errors.push('host.expiresAt must be an ISO-8601 UTC timestamp');
  if (!POSITIVE(h.drainMs)) errors.push('host.drainMs must be a positive integer');
  const image = h.image as CloudHostProfile['image'] | undefined;
  if (!image || typeof image.revision !== 'string' || !NAME.test(image.revision) || typeof image.manifestDigest !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(image.manifestDigest))
    errors.push('host.image needs a revision identifier and a sha256: manifestDigest');
  return errors;
}

/** Milliseconds this host may still accept work; Infinity for non-ephemeral hosts. */
export function claimableMs(config: Pick<AgentConfig, 'host'>, now: number): number {
  if (!config.host) return Infinity;
  return Date.parse(config.host.expiresAt) - config.host.drainMs - now;
}
