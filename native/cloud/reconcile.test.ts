/** #415: the bill against our record, clean-up from a tag alone, and the one command. Made-up providers and money. */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { promisify } from 'node:util';
import { startFleetService, type FleetService } from '../agent/testing/fleet-service';
import { emptyTag, reconcileSpending, type Bill, type RentalRecord } from './reconcile';
import { rehearseAll } from './testing/rehearsal';

let fleet: FleetService;
before(async () => { fleet = await startFleetService(); });
after(() => fleet?.stop());
const command = path.join(import.meta.dirname, 'commissioning.ts');
const cli = async (...args: string[]) => promisify(execFile)(process.execPath, ['--import', 'tsx', command, ...args]).then(({ stdout }) => ({ code: 0, stdout }), (e: { code: number; stdout: string }) => ({ code: e.code, stdout: e.stdout }));

for (const name of ['first', 'second'] as const) test(`the ${name} provider: a full day ends clean, billed and with the abandoned machine gone`, async () => {
  const { run, spending, own, bill, abandoned } = await rehearseAll(name, fleet);
  assert.equal(run.outcome, 'rehearsed');
  assert.deepEqual([spending.state, spending.findings, spending.waitingFor], ['agrees', [], []]);
  assert.ok(spending.billedMicros > 0 && spending.billedMicros <= spending.boundMicros! && spending.boundMicros! <= spending.capMicros);
  assert.deepEqual(own.resources.map(r => r.kind).sort(), ['disk', 'instance']);
  assert.deepEqual(abandoned, { before: 2, deleted: ['abandoned-1'], leftovers: [] });

  const report = (change: (own: RentalRecord, bill: Bill) => void) => { const o = structuredClone(own), b = structuredClone(bill); change(o, b); return reconcileSpending(o, b); };
  const machine = bill.lines.findIndex(l => l.item === 'compute');
  const wrong: [string, (o: RentalRecord, b: Bill) => void, RegExp][] = [
    ['a machine we never made', (_o, b) => { b.lines.push({ ...b.lines[0], id: 'x', resourceId: 'other-9' }); }, /a resource we do not know/],
    ['a line sent twice', (_o, b) => { b.lines.push(b.lines[0]); }, /billed twice/],
    ['time after the machine was gone', (_o, b) => { b.lines[machine].endAt = new Date(Date.parse(own.emptyAt) + 3_600_000).toISOString(); }, /outside the time/],
    ['more than the rates allow', (_o, b) => { b.lines[machine].charge.micros = spending.boundMicros! + 1; }, /at most \d+ expected/],
    ['more than the approved total', o => { o.cap.micros = spending.billedMicros - 1; }, /over the approved total/],
    ['another currency', (_o, b) => { b.lines[machine].charge.currency = 'XXX'; }, /not XTS/],
    ['a kind of charge nobody approved', (_o, b) => { b.lines.push({ id: 'support', resourceId: null, item: 'other', startAt: own.startedAt, endAt: own.emptyAt, charge: { currency: 'XTS', micros: 1 } }); }, /was not approved/],
    ['compute without a machine', (_o, b) => { b.lines[machine].resourceId = null; }, /a resource we do not know/],
    ['a negative amount', (_o, b) => { b.lines[machine].charge.micros = -1; }, /not valid/],
    ['rates we do not have', o => { o.offer.tariff.computeMicrosPerHour = null; }, /our own bound is unknown/],
    ['an empty record of our own', o => { o.resources = []; }, /names no resource/],
  ];
  for (const [what, change, reason] of wrong) { const r = report(change); assert.equal(r.state, 'differs', what); assert.match(r.findings.join('\n'), reason, what); }
  assert.deepEqual(report((_o, b) => { b.final = false; }).waitingFor, ['the final bill']);
  assert.equal(report((_o, b) => { b.lines.splice(machine, 1); }).state, 'waiting');
});

test('clean-up from a tag names what stays, and never calls an unreadable inventory clean', async () => {
  const wait = async () => {}, list = [{ id: 'm', kind: 'instance' }, { id: 'd', kind: 'disk' }];
  assert.deepEqual(await emptyTag('t', { wait, inventory: async () => list, destroy: () => true }, 2), { deleted: ['m'], leftovers: list });
  assert.deepEqual(await emptyTag('t', { wait, inventory: async () => list, destroy: () => { throw new Error('down'); } }, 2), { deleted: [], leftovers: list });
  assert.deepEqual(await emptyTag('t', { wait, inventory: async () => { throw new Error('down'); }, destroy: () => true }, 2), { deleted: [], leftovers: 'unknown' });
  // An inventory that comes back late is still used.
  let calls = 0, there = true;
  assert.deepEqual(await emptyTag('t', { wait, inventory: async () => { if (!calls++) throw new Error('down'); return there ? [list[0]] : []; }, destroy: () => { there = false; return true; } }), { deleted: ['m'], leftovers: [] });
  await assert.rejects(emptyTag('', { wait, inventory: async () => [], destroy: () => true }), /explicit tag/);
});

test('the command creates nothing without an adapter, and checks a bill from files', async () => {
  for (const args of [['run'], ['teardown', 'commissioning']]) {
    const { code, stdout } = await cli(...args), said = JSON.parse(stdout) as { outcome: string; waitingFor: string[] };
    assert.deepEqual([code, said.outcome, said.waitingFor.length], [3, 'refused', 7]);
  }
  assert.equal((await cli('teardown')).code, 2);
  const { own, bill } = await rehearseAll('first', fleet), folder = await mkdtemp(path.join(tmpdir(), 'scn-bill-')), file = async (name: string, value: unknown) => { const f = path.join(folder, name); await writeFile(f, JSON.stringify(value)); return f; };
  const record = await file('own.json', own);
  assert.equal((await cli('bill', record, await file('bill.json', bill))).code, 0);
  assert.equal((await cli('bill', record, await file('early.json', { ...bill, final: false }))).code, 3);
  assert.equal((await cli('bill', record, await file('twice.json', { ...bill, lines: [...bill.lines, ...bill.lines] }))).code, 1);
});
