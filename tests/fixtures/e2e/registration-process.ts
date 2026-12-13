// One "fixture process" for scripts/e2e-registration-pacing.test.mjs (#460).
// Time is controlled: the clock starts at argv[3] and only a paced wait moves
// it, so the run takes milliseconds and the slots are exact.
// argv: ledger file, start time (ms), registrations, spacing (ms).
import { registerPaced, type RegistrationApi } from '../../e2e/registration-pacing';

const [file, start, count, spacing] = [process.argv[2], Number(process.argv[3]), Number(process.argv[4]), Number(process.argv[5])];
let clock = start;
const registeredAt: number[] = [];
const api: RegistrationApi = {
  post: async () => { registeredAt.push(clock); return { status: () => 201 }; },
  get: async () => ({ status: () => 200 }),
};
for (let i = 0; i < count; i += 1) {
  await registerPaced(api, { email: `pacing-${process.pid}-${i}@example.test`, password: 'synthetic-password' }, {
    file, spacingMs: spacing, now: () => clock, sleep: async (ms) => { clock += ms; },
  });
  clock += 3; // the registration request itself takes a moment
}
process.stdout.write(JSON.stringify(registeredAt));
