// Every expected value in the three receipts can be worked out from the receipt alone (#592, #619, #620).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildAudioReceipt } from '../audio/receipt.ts';
import { buildAudioOracleReceipt } from './audio-interop/oracle.ts';
import { buildOracleReceipt } from './render-sim/oracle.ts';

type Case = { id: string; quantity: string; inputs: Record<string, string | number>; expected: string | number; actual: string | number; verdict: string };
type Receipt = { domain: string; measurements: Case[] };
const RECEIPTS = [buildOracleReceipt(), buildAudioOracleReceipt(), buildAudioReceipt()] as unknown as Receipt[];
const script = fileURLToPath(new URL('./recompute.py', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'recompute-'));
after(() => rmSync(dir, { recursive: true, force: true }));

function recompute(receipt: Receipt) {
  const file = join(dir, 'receipt.json');
  writeFileSync(file, JSON.stringify(receipt));
  const r = spawnSync('python3', ['-I', script, file], { encoding: 'utf8' });
  assert.equal(r.error, undefined);
  return { status: r.status, text: r.stdout + r.stderr };
}
/** The receipt with only the cases of interest, after an edit. */
function edited(of: Receipt, pick: (m: Case) => boolean, change: (m: Case) => void): Receipt {
  const m = structuredClone(of.measurements.find(pick));
  assert.ok(m, 'no such case');
  change(m);
  return { ...of, measurements: [m] };
}

for (const receipt of RECEIPTS)
  test(`${receipt.domain}: the receipt alone gives every expected value`, () => {
    const r = recompute(receipt);
    assert.equal(r.status, 0, r.text);
    assert.match(r.text, / 0 wrong/);
  });

test('an input that is left out is reported by name', () => {
  const [sim, interop, audio] = RECEIPTS;
  for (const [of, quantity, input] of [
    [sim, 'projection.px', 'verticalFovDeg'], [sim, 'collision.outcome', 'solids'], [sim, 'radiance.ratio', 'light'], [sim, 'sim.order', 'method'],
    [interop, 'sync.sample', 'ticksPerSecond'], [interop, 'filter.magnitude', 'q'], [interop, 'coord.pan-invariance', 'panLaw'], [audio, 'render.amplitude', 'channel'],
  ] as const) {
    const r = recompute(edited(of, (m) => m.quantity === quantity, (m) => { delete m.inputs[input]; }));
    assert.equal(r.status, 1, `${quantity} without ${input}`);
    assert.match(r.text, new RegExp(`input '${input}' is not in the receipt`));
  }
});

test('a changed input, a changed expected value and a wrong verdict are all reported', () => {
  const [sim, , audio] = RECEIPTS;
  const sweep = (m: Case) => m.id === 'collision.sweep.thin-1mm-narrow';
  // A 1 mm wall crossed at 100 m/s is refused; with the wall moved out of the way the recorded answer no longer follows.
  assert.equal(recompute(edited(sim, sweep, () => {})).status, 0);
  assert.match(recompute(edited(sim, sweep, (m) => { m.inputs.solids = String(m.inputs.solids).replace('box:0,', 'box:50,'); })).text, /expects refused, but its inputs give accepted/);
  assert.match(recompute(edited(audio, (m) => m.id === 'gain.db.-6', (m) => { m.expected = Number(m.expected) * 1.001; })).text, /but its inputs give/);
  assert.match(recompute(edited(audio, (m) => m.id === 'gain.db.-6', (m) => { m.actual = 2; })).text, /is marked pass, but/);
});

test('an empty receipt and an unknown quantity are refused', () => {
  assert.equal(recompute({ ...RECEIPTS[0], measurements: [] }).status, 1);
  assert.match(recompute(edited(RECEIPTS[0], () => true, (m) => { m.quantity = 'new.thing'; })).text, /no rule for new.thing/);
});
