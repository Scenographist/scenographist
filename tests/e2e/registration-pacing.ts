// #460: e2e account registration is paced across every Playwright worker
// process that talks to one local server. The real auth limit (RL_AUTH, shared
// by login and registration) is kept; a restarted worker used to lose the
// in-process spacing and register again at once.
// No Playwright import: scripts/e2e-registration-pacing.test.mjs runs this
// under node with controlled time.
import { closeSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** 7 s apart is at most 9 registrations in any 60 s, under RL_AUTH's 10. */
export const REGISTRATION_SPACING_MS = 7_000;
const LOCK_STALE_MS = 10_000;
const LOCK_POLL_MS = 15;
// A recorded slot further ahead than this is not a queue; it is a bad file.
const FUTURE_LIMIT_MS = 10 * 60_000;

export interface PacingOptions {
  /** Ledger shared by every process using the same local server. */
  file: string;
  spacingMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/** One ledger per local server origin, outside the checkout and test-results. */
export function ledgerFor(origin: string) {
  return join(tmpdir(), `scenographist-e2e-registrations-${origin.replace(/[^a-zA-Z0-9]+/g, '-')}.json`);
}

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function withLock<T>(file: string, body: () => T): Promise<T> {
  const lock = `${file}.lock`;
  for (;;) {
    try {
      closeSync(openSync(lock, 'wx'));
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      // A holder that died leaves the lock behind; it is held for microseconds.
      try {
        if (Date.now() - statSync(lock).mtimeMs > LOCK_STALE_MS) unlinkSync(lock);
      } catch { /* released meanwhile */ }
      await realSleep(LOCK_POLL_MS);
    }
  }
  try {
    return body();
  } finally {
    try { unlinkSync(lock); } catch { /* stolen as stale */ }
  }
}

function lastSlot(file: string, now: number) {
  try {
    const last = (JSON.parse(readFileSync(file, 'utf8')) as { last?: unknown }).last;
    return typeof last === 'number' && Number.isFinite(last) && last <= now + FUTURE_LIMIT_MS ? last : null;
  } catch {
    return null; // absent or unreadable: nothing registered recently
  }
}

/**
 * Reserves the next registration time for this server and returns it. The
 * reservation is atomic across processes, so two workers that start back to
 * back get slots at least `spacingMs` apart. Does not wait.
 */
export async function reserveRegistrationSlot(options: PacingOptions): Promise<number> {
  const spacing = options.spacingMs ?? REGISTRATION_SPACING_MS;
  const now = options.now ?? Date.now;
  return withLock(options.file, () => {
    const at = now();
    const last = lastSlot(options.file, at);
    const slot = last === null ? at : Math.max(at, last + spacing);
    const pending = `${options.file}.${process.pid}.tmp`;
    writeFileSync(pending, JSON.stringify({ last: slot }));
    renameSync(pending, options.file);
    return slot;
  });
}

/** Reserves a slot and waits for it. Returns the slot and the time waited. */
export async function awaitRegistrationSlot(options: PacingOptions) {
  const now = options.now ?? Date.now;
  const slot = await reserveRegistrationSlot(options);
  const waited = Math.max(0, slot - now());
  if (waited) await (options.sleep ?? realSleep)(waited);
  return { slot, waited };
}

export type RefusingLimiter = 'RL_AUTH' | 'RL_DEFAULT' | 'unknown';

/**
 * Which limiter refused a registration. The 429 body is the same for both, so
 * ask the server: every /api request spends RL_DEFAULT before a route's own
 * limiter, and /api/health spends nothing else. Health refused: RL_DEFAULT.
 * Health served: the baseline had room, so the auth limiter refused.
 */
export function refusingLimiter(healthStatus: number): RefusingLimiter {
  return healthStatus === 429 ? 'RL_DEFAULT' : healthStatus === 200 ? 'RL_AUTH' : 'unknown';
}

interface StatusResponse { status(): number }
export interface RegistrationApi {
  post(url: string, options: { data: { email: string; password: string } }): Promise<StatusResponse>;
  get(url: string): Promise<StatusResponse>;
}

/**
 * Registers one account in its own slot. A refusal names the limiter and the
 * wait that preceded it; statuses only, never a response body or credential.
 */
export async function registerPaced(api: RegistrationApi, account: { email: string; password: string }, options: PacingOptions) {
  const { waited } = await awaitRegistrationSlot(options);
  const status = (await api.post('/api/auth/register', { data: account })).status();
  if (status === 429) {
    const limiter = refusingLimiter((await api.get('/api/health')).status());
    throw new Error(`e2e registration refused with HTTP 429 by ${limiter} after a ${waited} ms paced wait (spacing ${options.spacingMs ?? REGISTRATION_SPACING_MS} ms)`);
  }
  if (status !== 201) throw new Error(`e2e registration failed with HTTP ${status}; expected 201`);
}
