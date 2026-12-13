// A contending process for scripts/e2e-registration-pacing.test.mjs (#460):
// waits for the start file, then reserves `count` slots as fast as it can on a
// clock that never moves, so every slot comes from the ledger alone.
// argv: ledger file, start file, reservations, spacing (ms).
import { existsSync } from 'node:fs';
import { reserveRegistrationSlot } from '../../e2e/registration-pacing';

const [file, go, count, spacing] = [process.argv[2], process.argv[3], Number(process.argv[4]), Number(process.argv[5])];
process.stdout.write('ready\n');
while (!existsSync(go)) await new Promise((resolve) => setTimeout(resolve, 2));
const slots: number[] = [];
for (let i = 0; i < count; i += 1) slots.push(await reserveRegistrationSlot({ file, spacingMs: spacing, now: () => 0 }));
process.stdout.write(JSON.stringify(slots));
