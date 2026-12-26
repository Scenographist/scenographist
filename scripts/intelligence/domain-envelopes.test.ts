// The audio, interoperability and GPU payloads as domain-receipt records. The MVR one needs the pinned
// parsers and is tested in domain/mvr/mvr.test.mjs.
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DEFAULT_TOLERANCES } from '../../native/render/compare';
import { selectBackend } from '../../native/render/backend';
import { buildAudioReceipt, PRODUCT } from './domain/audio/receipt';
import { buildGpuVisualReceipt } from './domain/gpu/receipt';
import { buildAudioOracleReceipt as buildInterop } from './domain/oracles/audio-interop/oracle';
import { buildOracleReceipt as buildRenderSim, PRODUCT as RENDER_SIM_PRODUCT } from './domain/oracles/render-sim/oracle';
import { TOLERANCES as RENDER_SIM_TOLERANCES } from './domain/oracles/render-sim/tolerances.mjs';
import { EnvelopeError, MAX_MEASUREMENTS, domainEnvelopes, main, measurementName } from './domain-envelopes.mjs';
import { validate } from './schemas.mjs';

const SHA = 'a'.repeat(40), AT = '2026-12-23T12:00:00Z', CLEAN = { revision: SHA, dirtyFiles: [] as string[] };
const audio = buildAudioReceipt(CLEAN), interop = buildInterop(CLEAN);
const copy = <T>(v: T): any => JSON.parse(JSON.stringify(v));
const bind = (doc: unknown, extra = {}): any[] => domainEnvelopes(Buffer.from(JSON.stringify(doc)), { testedSha: SHA, measuredAt: AT, ...extra });
const refused = (code: string) => (e: unknown) => e instanceof EnvelopeError && (e as unknown as { code: string }).code === code;
const all = (docs: any[]) => docs.flatMap((d) => d.measurements);

for (const [name, payload, check] of [['audio', audio, 'audio.timing-gain'], ['interop', interop, 'audio.interop-oracle']] as const)
  test(`${name}: every case is in exactly one valid record`, () => {
    const docs = bind(payload);
    assert.deepEqual(docs.map((d) => d.check), docs.map((_, i) => `${check}.part-${i + 1}-of-${docs.length}`));
    for (const d of docs) {
      assert.deepEqual(validate('domain-receipt', d), []);
      assert.equal(d.outcome, 'passed');
      assert.equal(d.receiver, null);
      assert.equal(d.oracle.independent, true);
      assert.equal(d.environment.kind, 'software');
      assert.ok(d.measurements.length <= MAX_MEASUREMENTS);
      assert.equal(d.inputs.filter((i: any) => i.role === 'payload').length, 1);
    }
    assert.equal(new Set(all(docs).map((m) => m.name)).size, payload.measurements.length);
  });

test('numbers keep their unit, value and tolerance; text becomes a match count', () => {
  const by = new Map(all(bind(audio)).map((m) => [m.name, m]));
  for (const c of audio.measurements) {
    const m: any = by.get(measurementName(c.id));
    if (typeof c.expected === 'string') assert.deepEqual([m.quantity, m.expected, m.actual, m.tolerance], ['count', 1, 1, 0]);
    else assert.deepEqual([m.expected, m.actual, m.tolerance], [c.expected, c.actual, c.tolerance]);
  }
  assert.deepEqual([...new Set(all(bind(audio)).map((m) => m.unit))].sort(), ['count', 'rad', 'ratio', 's', 'samples']);
});

test('a wrong product gives a failed record, also when it throws or returns nothing usable', () => {
  const failed = (patch: object) => {
    const docs = bind(buildAudioReceipt({ ...CLEAN, product: { ...PRODUCT, ...patch } }));
    assert.ok(docs.some((d) => d.outcome === 'failed'));
    assert.ok(docs.every((d) => validate('domain-receipt', d).length === 0));
    return all(docs).filter((m) => m.outcome === 'fail').map((m) => m.name);
  };
  assert.ok(failed({ dbToGain: (db: number) => 10 ** (db / 10) }).some((n) => n.startsWith('gain.db')));
  assert.ok(failed({ dbToGain: () => { throw new Error('x'); } }).some((n) => n.startsWith('gain.db')));
  assert.ok(failed({ dbToGain: () => Number.NaN }).some((n) => n.startsWith('gain.db')));
});

test('refusals: another commit, changed files, other bytes, a tampered payload', () => {
  assert.throws(() => bind(audio, { testedSha: 'b'.repeat(40) }), refused('REVISION_MISMATCH'));
  assert.throws(() => bind({ ...copy(audio), revision: null }), refused('REVISION_MISMATCH'));
  assert.throws(() => bind({ ...copy(audio), dirtyFiles: ['shared/sound/mix.ts'] }), refused('DIRTY_PAYLOAD'));
  const digest = copy(audio); digest.subject[0].sha256 = '0'.repeat(64);
  assert.throws(() => bind(digest), refused('DIGEST_MISMATCH'));
  const verdict = copy(audio); verdict.measurements[0].actual += 1;
  assert.throws(() => bind(verdict), refused('INVALID_PAYLOAD'));
  const loose = copy(audio); loose.measurements.at(-1).tolerance = 1;
  assert.throws(() => bind(loose), refused('INVALID_PAYLOAD'));
  assert.throws(() => bind({ schema: 'toString' }), refused('UNKNOWN_PAYLOAD'));
  assert.throws(() => domainEnvelopes(Buffer.from('{'), { testedSha: SHA, measuredAt: AT }), refused('MALFORMED_PAYLOAD'));
});

test('two case ids that would share a name are refused, not merged', () => {
  assert.equal(measurementName('spatial.pan.-3.power'), 'spatial.pan.neg3.power');
  assert.equal(measurementName('time.t2s.flicks.48000.1'), 'time.t2s.flicks.48000-1');
  const doc = copy(audio);
  doc.measurements[1].id = 'x.y.z.a.b'; doc.measurements[2].id = 'x.y.z.a-b';
  assert.throws(() => bind(doc), refused('NAME_COLLISION'));
});

test('render and simulation: one v2 record each, every case in exactly one, nothing claimed for a GPU', () => {
  const payload = buildRenderSim(CLEAN), docs = bind(payload);
  assert.deepEqual(docs.map((d) => [d.schema, d.domain, d.check, d.outcome]), [
    ['sceno.intelligence.domain-receipt/v2', 'render', 'render.oracle', 'passed'],
    ['sceno.intelligence.domain-receipt/v2', 'simulation', 'simulation.oracle', 'passed'],
  ]);
  for (const d of docs) {
    assert.deepEqual(validate('domain-receipt', d), []);
    assert.deepEqual([d.receiver, d.environment.kind, d.environment.backend, d.environment.driver], [null, 'software', 'cpu-reference', null]);
    // A v1 reader's rule still refuses the new domains.
    assert.deepEqual(validate('domain-receipt', { ...d, schema: 'sceno.intelligence.domain-receipt/v1' }).map((e: any) => [e.code, e.path]), [['INVALID_VALUE', '/domain']]);
  }
  assert.deepEqual(all(docs).map((m) => m.name).sort(), payload.measurements.map((m) => measurementName(m.id)).sort());
  assert.ok(docs[1].measurements.every((m: any) => /^(sim|collision)\./.test(m.name)) && docs[0].measurements.every((m: any) => !/^(sim|collision)\./.test(m.name)));
});

test('render and simulation: a wrong product fails only its own record; an incomplete or unplaced payload is refused', () => {
  const outcomes = (patch: object) => bind(buildRenderSim({ ...CLEAN, product: { ...RENDER_SIM_PRODUCT, ...patch } })).map((d) => d.outcome);
  assert.deepEqual(outcomes({ stepCapsule: (p: unknown) => p }), ['passed', 'failed']);
  assert.deepEqual(outcomes({ displayByte: () => 0 }), ['failed', 'passed']);
  const only = copy(buildRenderSim(CLEAN));
  only.measurements = only.measurements.filter((m: any) => !/^(sim|collision)\./.test(m.id));
  only.summary = { total: only.measurements.length, passed: only.measurements.length, failed: 0 };
  assert.throws(() => bind(only), refused('MISSING_DOMAIN'));
  // Every quantity of the tolerance table has a domain, so a new one cannot be added without placing it.
  const present = new Set(buildRenderSim(CLEAN).measurements.map((m) => m.quantity));
  assert.deepEqual(Object.keys(RENDER_SIM_TOLERANCES).filter((q) => !present.has(q)), []);
});

const TAKE = '1'.repeat(64), OUT = '2'.repeat(64);
async function gpu(device: [string, string, string], observation: 'fixture' | 'observed', values: number[] | null = [0.98, 0.001, 2]) {
  const selection = await selectBackend('gpu', { probe: async () => ({ state: 'available', value: { adapter: device[0], device: device[1], driver: device[2] } }), allowCpuFallback: false, gpuRenderers: ['synthetic'] });
  const tolerance = [0.98, 0.001, 2], names = ['silhouette-iou', 'mask-disagreement-outside-edge-band', 'interior-material-mean-abs-levels'] as const;
  const metrics = (values ?? []).map((value, i) => ({ name: names[i], value, tolerance: tolerance[i], comparator: (i ? '<=' : '>=') as '<=' | '>=', pass: i ? value <= tolerance[i] : value >= tolerance[i] }));
  const side = (sha256: string) => ({ sha256, takeDigest: TAKE, camera: 'c@1', width: 32, height: 18, backend: 'x', evidence: 'x' });
  return buildGpuVisualReceipt({
    selection, observation, revision: SHA, provenance: { runner: 'r', runId: '1', collectedAt: AT, collector: 'c', authorisedBy: 'a' },
    output: { renderer: 'synthetic', backendKind: 'gpu', profile: 'preview', width: 32, height: 18, frames: 1, takeDigest: TAKE, camera: 'c@1', sha256: OUT },
    comparison: values && { schema: 'scenographist.still-comparison/1', status: metrics.every((m) => m.pass) ? 'accepted' : 'rejected', blockers: [], reference: side('3'.repeat(64)), candidate: side(OUT), decoder: 'synthetic', tolerances: { ...DEFAULT_TOLERANCES }, sampleSet: null, metrics, review: { state: 'pending' } } as any,
  });
}
const LLVMPIPE: [string, string, string] = ['Mesa', 'llvmpipe (LLVM 17.0.6, 256 bits)', 'Mesa 24.0.5'];

test('GPU: a software run at the exact thresholds passes them, and is incomplete for want of time and memory', async () => {
  const [doc] = bind(await gpu(LLVMPIPE, 'observed'));
  assert.deepEqual(validate('domain-receipt', doc), []);
  assert.deepEqual([doc.domain, doc.outcome, doc.environment.kind, doc.oracle.independent], ['gpu', 'incomplete', 'software', false]);
  assert.match(doc.environment.backend, /^llvmpipe/);
  assert.deepEqual(doc.measurements.map((m: any) => [m.name, m.outcome]), [
    ['comparison.interior-material-mean-abs-share', 'pass'], ['comparison.mask-disagreement-outside-edge-band', 'pass'], ['comparison.silhouette-iou', 'pass'],
    ['frame.time', 'unmeasured'], ['memory.peak', 'unmeasured'],
  ]);
  assert.equal(bind(await gpu(LLVMPIPE, 'observed', [0.9799, 0, 0]))[0].outcome, 'failed');
  assert.equal(bind(await gpu(LLVMPIPE, 'observed', null))[0].outcome, 'incomplete');
});

test('GPU: a rehearsal, and a device that only says it is physical, are refused', async () => {
  const fixture = await gpu(LLVMPIPE, 'fixture'), physical = await gpu(['NVIDIA', 'NVIDIA L4', '550.54.15'], 'observed');
  assert.equal(physical.device.deviceClass, 'physical');
  assert.throws(() => bind(fixture), refused('NOT_A_MEASUREMENT'));
  assert.throws(() => bind(physical), refused('DEVICE_NOT_ATTESTED'));
});

test('command line: 0 and one file per record, 2 and no file on a refusal', () => {
  const dir = mkdtempSync(join(tmpdir(), 'envelopes-')), [log, error] = [console.log, console.error];
  console.log = console.error = () => {};
  try {
    writeFileSync(join(dir, 'audio.json'), JSON.stringify(audio));
    const run = (sha: string, out: string) => main([join(dir, 'audio.json'), '--out', join(dir, out), '--tested-sha', sha, '--measured-at', AT], {});
    assert.equal(run(SHA, 'a'), 0);
    assert.equal(readdirSync(join(dir, 'a')).length, 2);
    assert.equal(run('b'.repeat(40), 'b'), 2);
    assert.deepEqual(readdirSync(dir).sort(), ['a', 'audio.json']);
  } finally {
    [console.log, console.error] = [log, error];
    rmSync(dir, { recursive: true, force: true });
  }
});
