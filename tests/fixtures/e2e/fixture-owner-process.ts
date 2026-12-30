// One Playwright-worker stand-in for scripts/e2e-registration-pacing.test.mjs
// (#460): it loads the real tests/e2e/fixture-auth.ts and reports what that
// module did. The caller sets TMPDIR and SCENOGRAPHIST_E2E_PORT; this process
// leaves a registration `argv[3]` ms in the past in the ledger the fixture is
// expected to use, so the wait is real but short. argv: ledger file, age (ms).
import { readFileSync, writeFileSync } from 'node:fs';
import { authSlot, fixtureOwner } from '../../e2e/fixture-auth';

// The recorded `at` times come from the real clock. The pacer reads Date.now,
// which seed() holds at the moment it seeded: a machine that pauses for longer
// than the short wait would otherwise find the slot already free and get "now".
const realNow = Date.now;
const [file, age] = [process.argv[2], Number(process.argv[3])];
const calls: { call: string; at: number }[] = [];
const response = (status: number) => ({ status: () => status });
// The part of BrowserContext that fixtureOwner touches.
const context = {
  request: {
    post: async (url: string, options: { data: { email: string } }) => {
      calls.push({ call: `POST ${url} ${options.data.email.replace(/-[0-9a-f-]{36}@/, '-<uuid>@')}`, at: realNow() });
      return response(201);
    },
    get: async (url: string) => { calls.push({ call: `GET ${url}`, at: realNow() }); return response(200); },
  },
  cookies: async () => [{ name: 'session', value: 'synthetic' }],
  addCookies: async () => { calls.push({ call: 'addCookies', at: realNow() }); },
};
const recorded = () => (JSON.parse(readFileSync(file, 'utf8')) as { last: number }).last;
const seed = () => {
  const seededAt = realNow();
  Date.now = () => seededAt;
  writeFileSync(file, JSON.stringify({ last: seededAt - age }));
  return seededAt - age;
};

const before = seed();
await fixtureOwner(context as never, 'pacing-wiring');
const afterOwner = recorded();
await fixtureOwner(context as never, 'pacing-wiring'); // same group: reuses the session
const afterReuse = recorded();
const beforeSlot = seed();
const slot = await authSlot();
process.stdout.write(JSON.stringify({ before, afterOwner, afterReuse, beforeSlot, slot, afterSlot: recorded(), slotReturnedAt: realNow(), calls }));
