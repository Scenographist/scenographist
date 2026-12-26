/**
 * One command for commissioning a disposable GPU node (#415).
 *
 *   node --import tsx native/cloud/commissioning.ts rehearse [first|second]
 *   node --import tsx native/cloud/commissioning.ts bill <our record.json> <their bill.json>
 *   node --import tsx native/cloud/commissioning.ts run
 *   node --import tsx native/cloud/commissioning.ts teardown <tag>
 *
 * `rehearse` does the whole day with a made-up provider and money: launch,
 * checks, work, teardown, an abandoned machine and the bill. `run` and
 * `teardown` need a provider adapter. None exists until the owner records the
 * decisions below, so both stop and say what is missing. Exit codes: 0 done,
 * 1 something is wrong, 2 wrong use, 3 waits for the owner.
 */
import { readFile } from 'node:fs/promises';
import { reconcileSpending, type Bill, type RentalRecord } from './reconcile';

/** What a real run waits for, in the order it is needed. The register in #439 is the authority; this list approves nothing. */
export const WAITING_FOR = [
  ['D2a, D3', 'an approved provider and one isolated account with its own spending limit'],
  ['D5, D24', 'a GPU backend and the NVIDIA terms'],
  ['D10b, D12', 'where the bundle is built and who holds the signing key'],
  ['D17a, D17b', 'a non-production environment the node may enrol in, and its cost ceiling'],
  ['D20 (logs)', 'how long logs and staging files are kept'],
  ['D28', 'the exact provider API paths the adapter may call'],
  ['D2b', 'this one rental: offer, region, inputs, total, shutdown time and launches'],
] as const;

const [, script, command, ...args] = process.argv;
if (script && import.meta.url === `file://${script}`) {
  const print = (value: unknown) => console.log(JSON.stringify(value, null, 1));
  if (command === 'rehearse' && ['first', 'second', undefined].includes(args[0])) {
    // Loaded here so that a real command never pulls in the made-up provider.
    const [{ rehearseAll }, { startFleetService }] = await Promise.all([import('./testing/rehearsal'), import('../agent/testing/fleet-service')]);
    const fleet = await startFleetService(), all = await rehearseAll((args[0] ?? 'first') as 'first' | 'second', fleet).finally(() => fleet.stop());
    const passed = all.run.outcome === 'rehearsed' && all.spending.state === 'agrees' && all.abandoned.before > 0 && all.abandoned.leftovers.length === 0;
    print({ evidence: 'rehearsal: made-up provider, money and boot readings; CPU renders. Closes no commissioning requirement.', outcome: passed ? 'rehearsed' : 'failed', run: all.run, spending: all.spending, abandonedMachine: all.abandoned });
    process.exit(passed ? 0 : 1);
  } else if (command === 'bill' && args.length === 2) {
    const [own, bill] = await Promise.all(args.map(async f => JSON.parse(await readFile(f, 'utf8')) as unknown));
    const report = reconcileSpending(own as RentalRecord, bill as Bill);
    print(report);
    process.exit(report.state === 'agrees' ? 0 : report.state === 'waiting' ? 3 : 1);
  } else if (command === 'run' || (command === 'teardown' && args.length === 1)) {
    print({ outcome: 'refused', why: 'No provider adapter exists, so nothing was created, changed or deleted.', waitingFor: WAITING_FOR.map(([keys, what]) => `${keys}: ${what}`),
      ...(command === 'teardown' ? { now: 'If a machine is running, delete it in the provider console: machines, disks, addresses and snapshots with this tag.' } : {}) });
    process.exit(3);
  } else { console.error('usage: commissioning.ts rehearse [first|second] | bill <record.json> <bill.json> | run | teardown <tag>'); process.exit(2); }
}
