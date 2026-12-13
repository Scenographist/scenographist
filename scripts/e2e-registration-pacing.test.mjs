// #460: e2e account registration keeps its spacing across Playwright worker
// restarts on one local server, the real auth limit is unchanged, and a
// refusal names the limiter. Controlled time; no server, browser or network.
// Run: node --import tsx --test scripts/e2e-registration-pacing.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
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

test('a held lock makes a reservation wait, and it then sees what the holder wrote', async () => {
  const file = ledger();
  await writeFile(`${file}.lock`, ''); // another process is inside the reservation
  let settled = false;
  const reservation = reserveRegistrationSlot({ file, now: () => 50 }).finally(() => { settled = true; });
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(settled, false, 'the reservation must not read or write the ledger while the lock is held');
  await assert.rejects(readFile(file), { code: 'ENOENT' });
  await writeFile(file, JSON.stringify({ last: 1_000 })); // the holder records its slot, then releases
  await unlink(`${file}.lock`);
  assert.equal(await reservation, 1_000 + REGISTRATION_SPACING_MS);
});

test('contending processes never reserve the same slot', async () => {
  const file = ledger(), go = `${file}.go`, processes = 8, each = 150, spacing = 10;
  const runs = Array.from({ length: processes }, () => {
    const run = spawn(process.execPath, ['--import', 'tsx', join(root, 'tests/fixtures/e2e/reservation-process.ts'), file, go, String(each), String(spacing)], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '', ready;
    const started = new Promise((resolve) => { ready = resolve; });
    run.stdout.on('data', (d) => { out += d; if (out.includes('\n')) ready(); });
    run.stderr.on('data', (d) => { err += d; });
    const done = new Promise((resolve, reject) => {
      run.once('error', reject);
      run.once('exit', (code) => (code === 0 ? resolve(JSON.parse(out.slice(out.indexOf('\n') + 1))) : reject(new Error(`reservation process exited ${code}: ${err.slice(0, 400)}`))));
    });
    return { started: Promise.race([started, done]), done };
  });
  await Promise.all(runs.map((run) => run.started));
  await writeFile(go, ''); // every process is loaded: release them together
  const slots = (await Promise.all(runs.map((run) => run.done))).flat().sort((a, b) => a - b);
  // The clock never moves, so with exclusive reservations the slots are exactly
  // 0, 10, 20, …; one lost update repeats a slot and shortens the sequence.
  assert.deepEqual(slots, Array.from({ length: processes * each }, (_, i) => i * spacing));
});

// The module above is only useful if the fixtures go through it. This loads the
// real tests/e2e/fixture-auth.ts in a process of its own, as a worker would.
test('fixtureOwner and authSlot pace through the ledger of the configured local server', async () => {
  const tmp = join(scratch, 'worker-tmp');
  await mkdir(tmp);
  // ledgerFor('127.0.0.1:<port>') under the child's TMPDIR, spelled out here.
  const file = join(tmp, 'scenographist-e2e-registrations-127-0-0-1-45180.json');
  const age = REGISTRATION_SPACING_MS - 250; // a registration 6.75 s ago: 250 ms left to wait
  const run = spawn(process.execPath, ['--import', 'tsx', join(root, 'tests/fixtures/e2e/fixture-owner-process.ts'), file, String(age)], {
    cwd: root, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, TMPDIR: tmp, SCENOGRAPHIST_E2E_PORT: '45180' },
  });
  let out = '', err = '';
  run.stdout.on('data', (d) => { out += d; });
  run.stderr.on('data', (d) => { err += d; });
  const code = await new Promise((resolve, reject) => { run.once('error', reject); run.once('exit', resolve); });
  assert.equal(code, 0, err.slice(0, 600));
  const seen = JSON.parse(out);
  // One registration for the group, in the slot one spacing after the recorded
  // one, and not before that slot; the second use of the group registers nothing.
  assert.deepEqual(seen.calls.map((entry) => entry.call), ['POST /api/auth/register pacing-wiring-<uuid>@example.test', 'addCookies']);
  assert.equal(seen.afterOwner, seen.before + REGISTRATION_SPACING_MS);
  assert.ok(seen.calls[0].at >= seen.afterOwner - 5, `registered ${seen.afterOwner - seen.calls[0].at} ms before its slot`);
  assert.equal(seen.afterReuse, seen.afterOwner);
  // authSlot (brief-draft-recovery and mcp-oauth) takes the next slot from the same ledger and waits for it.
  assert.equal(seen.slot.slot, seen.beforeSlot + REGISTRATION_SPACING_MS);
  assert.equal(seen.afterSlot, seen.slot.slot);
  assert.ok(seen.slot.waited > 0 && seen.slot.waited <= 250);
  assert.ok(seen.slotReturnedAt >= seen.slot.slot - 5);
});

test('specs that register or authorise on their own take their slot from fixture-auth', async () => {
  for (const spec of ['brief-draft-recovery.spec.ts', 'mcp-oauth.spec.ts']) {
    const source = await readFile(join(root, 'tests/e2e', spec), 'utf8');
    assert.match(source, /import \{ ?authSlot, ?fixtureOwner ?\} from '\.\/fixture-auth'/, `${spec} must import authSlot from fixture-auth`);
    assert.match(source, /await authSlot\(\)/, `${spec} must wait for a shared slot`);
    // No pacing of its own: a local authSlot, or a sleep of the spacing.
    assert.doesNotMatch(source, /(const|let|function) authSlot\b/, `${spec} must not define its own pacer`);
    assert.doesNotMatch(source, /7_?000/, `${spec} must not sleep the spacing itself`);
  }
});
