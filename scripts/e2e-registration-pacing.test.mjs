// #460: e2e account registration keeps its spacing across Playwright worker
// restarts on one local server, the real auth limit is unchanged, and a
// refusal names the limiter. Controlled time; no server, browser or network.
// Run: node --import tsx --test scripts/e2e-registration-pacing.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  REGISTRATION_SPACING_MS, awaitRegistrationSlot, ledgerFor, refusingLimiter, registerPaced, reserveRegistrationSlot,
} from '../tests/e2e/registration-pacing.ts';

const root = new URL('..', import.meta.url).pathname;
const child = join(root, 'tests/fixtures/e2e/registration-process.ts');
const scratch = await mkdtemp(join(tmpdir(), 'scenographist-pacing-test-'));
test.after(() => rm(scratch, { recursive: true, force: true }));
let n = 0;
const ledger = () => join(scratch, `ledger-${n++}.json`);

// One fixture process: registers `count` accounts from fake time `start`.
function fixtureProcess(file, start, count, spacing = REGISTRATION_SPACING_MS) {
  return new Promise((resolve, reject) => {
    const run = spawn(process.execPath, ['--import', 'tsx', child, file, String(start), String(count), String(spacing)], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    run.stdout.on('data', (d) => { out += d; });
    run.stderr.on('data', (d) => { err += d; });
    run.once('error', reject);
    run.once('exit', (code) => (code === 0 ? resolve(JSON.parse(out)) : reject(new Error(`fixture process exited ${code}: ${err.slice(0, 400)}`))));
  });
}
const gaps = (times) => { const sorted = [...times].sort((a, b) => a - b); return sorted.slice(1).map((t, i) => t - sorted[i]); };
// The real limiter is a fixed window; this is the strictest reading (any 60 s).
const mostInAnyWindow = (times, period) => Math.max(...times.map((t) => times.filter((u) => u >= t && u < t + period).length));

test('the spacing alone can never spend the real auth limit', async () => {
  const toml = await readFile(join(root, 'wrangler.toml'), 'utf8');
  const auth = toml.match(/name = "RL_AUTH"[\s\S]*?simple = \{ limit = (\d+), period = (\d+) \}/);
  assert.ok(auth, 'wrangler.toml must declare RL_AUTH');
  // The limit this fixture respects is the production one, unchanged.
  assert.deepEqual([Number(auth[1]), Number(auth[2])], [10, 60]);
  assert.ok(Math.ceil((Number(auth[2]) * 1000) / REGISTRATION_SPACING_MS) <= Number(auth[1]));
});

test('two fixture processes started back to back never register closer than the spacing', async () => {
  const file = ledger();
  // The second process starts 40 ms after the first: a restarted worker.
  const [first, second] = await Promise.all([fixtureProcess(file, 1_000_000, 4), fixtureProcess(file, 1_000_040, 4)]);
  const all = [...first, ...second];
  assert.equal(all.length, 8);
  assert.ok(Math.min(...gaps(all)) >= REGISTRATION_SPACING_MS, `closest registrations were ${Math.min(...gaps(all))} ms apart`);
  assert.ok(mostInAnyWindow(all, 60_000) <= 10);
});

test('a process that starts after another has finished still keeps the spacing', async () => {
  const file = ledger();
  const first = await fixtureProcess(file, 2_000_000, 2);
  const second = await fixtureProcess(file, first[1] + 500, 2); // restarted 0.5 s after the last registration
  assert.equal(second[0] - first[1], REGISTRATION_SPACING_MS);
  assert.ok(Math.min(...gaps([...first, ...second])) >= REGISTRATION_SPACING_MS);
});

test('negative control: processes that do not share a ledger register too close and would be refused', async () => {
  // What fixture-auth.ts did before: each process paced only itself.
  const runs = await Promise.all([0, 1, 2].map((i) => fixtureProcess(ledger(), 3_000_000 + i * 40, 4)));
  const all = runs.flat();
  assert.ok(Math.min(...gaps(all)) < REGISTRATION_SPACING_MS);
  assert.ok(mostInAnyWindow(all, 60_000) > 10, 'three unpaced workers exceed 10 per 60 s');
  // The same three workers on one ledger stay within the limit.
  const file = ledger();
  const shared = (await Promise.all([0, 1, 2].map((i) => fixtureProcess(file, 3_000_000 + i * 40, 4)))).flat();
  assert.ok(Math.min(...gaps(shared)) >= REGISTRATION_SPACING_MS);
  assert.ok(mostInAnyWindow(shared, 60_000) <= 10);
});

test('an idle server costs no wait, and a missing, corrupt or far-future ledger is ignored', async () => {
  const file = ledger();
  assert.deepEqual(await awaitRegistrationSlot({ file, now: () => 5_000, sleep: async () => assert.fail('must not wait') }), { slot: 5_000, waited: 0 });
  assert.equal(await reserveRegistrationSlot({ file, now: () => 5_000 + REGISTRATION_SPACING_MS + 1 }), 5_000 + REGISTRATION_SPACING_MS + 1);
  await writeFile(file, 'not json');
  assert.equal(await reserveRegistrationSlot({ file, now: () => 9 }), 9);
  await writeFile(file, JSON.stringify({ last: 9 + 11 * 60_000 }));
  assert.equal(await reserveRegistrationSlot({ file, now: () => 9 }), 9);
  await writeFile(file, JSON.stringify({ last: 100 }));
  let slept = 0;
  assert.deepEqual(await awaitRegistrationSlot({ file, now: () => 600, sleep: async (ms) => { slept = ms; } }), { slot: 100 + REGISTRATION_SPACING_MS, waited: REGISTRATION_SPACING_MS - 500 });
  assert.equal(slept, REGISTRATION_SPACING_MS - 500);
});

test('a lock left by a dead process is taken over; ledgers are per server', async () => {
  const file = ledger();
  await writeFile(`${file}.lock`, '');
  const { utimes } = await import('node:fs/promises');
  const old = new Date(Date.now() - 60_000);
  await utimes(`${file}.lock`, old, old);
  assert.equal(await reserveRegistrationSlot({ file, now: () => 42 }), 42);
  assert.notEqual(ledgerFor('127.0.0.1:4180'), ledgerFor('127.0.0.1:4190'));
  assert.match(ledgerFor('127.0.0.1:4180'), /scenographist-e2e-registrations-127-0-0-1-4180\.json$/);
});

test('a refused registration names the limiter and prints no body or credential', async () => {
  assert.equal(refusingLimiter(200), 'RL_AUTH');
  assert.equal(refusingLimiter(429), 'RL_DEFAULT');
  assert.equal(refusingLimiter(503), 'unknown');
  const account = { email: 'refused@example.test', password: 'synthetic-password' };
  const api = (register, health) => ({
    calls: [],
    async post(url) { this.calls.push(`POST ${url}`); return { status: () => register, text: async () => 'SYNTHETIC-BODY' }; },
    async get(url) { this.calls.push(`GET ${url}`); return { status: () => health, text: async () => 'SYNTHETIC-BODY' }; },
  });
  const options = () => ({ file: ledger(), now: () => 0, sleep: async () => {} });
  for (const [health, limiter] of [[200, 'RL_AUTH'], [429, 'RL_DEFAULT'], [500, 'unknown']]) {
    const fake = api(429, health);
    await assert.rejects(registerPaced(fake, account, options()), (error) => {
      assert.equal(error.message, `e2e registration refused with HTTP 429 by ${limiter} after a 0 ms paced wait (spacing 7000 ms)`);
      assert.doesNotMatch(error.message, /SYNTHETIC-BODY|synthetic-password|refused@example\.test/);
      return true;
    });
    assert.deepEqual(fake.calls, ['POST /api/auth/register', 'GET /api/health']);
  }
  // Still exactly one attempt: a refusal is reported, never retried.
  const other = api(500, 200);
  await assert.rejects(registerPaced(other, account, options()), /^Error: e2e registration failed with HTTP 500; expected 201$/);
  assert.deepEqual(other.calls, ['POST /api/auth/register']);
  const fine = api(201, 200);
  await registerPaced(fine, account, options());
  assert.deepEqual(fine.calls, ['POST /api/auth/register']);
});
