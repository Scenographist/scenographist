// SCENO-INT-09 (#589): CAD verification receipts. Offline: the fixtures are
// copies of real generator and OpenCascade readback output, so no CAD kernel
// is needed here. The cad-readback CI job runs the same builder on fresh
// readbacks.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  ASSEMBLY_CHECK,
  CadReceiptError,
  STEP_CHECK,
  assemblyReadbackReceipt,
  cadReceipts,
  main,
  measurement,
  receiptFileName,
  receiptOutcome,
  stepLengthUnitMm,
  stepReadbackReceipts,
} from './cad-receipts.mjs';
import { recordDigest, validate } from './schemas.mjs';

const FIXTURES = fileURLToPath(new URL('./fixtures/int-09/', import.meta.url));
const SHA = 'a'.repeat(40);
const AT = '2026-12-19T12:00:00Z';
const base = { testedSha: SHA, measuredAt: AT };
const temps = [];
after(() => temps.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

/** A writable copy of the fixtures, laid out as the CI job writes them. */
function copy() {
  const root = mkdtempSync(join(tmpdir(), 'int-09-'));
  temps.push(root);
  cpSync(join(FIXTURES, 'step'), join(root, 'custom'), { recursive: true });
  cpSync(join(FIXTURES, 'native'), join(root, 'native'), { recursive: true });
  return root;
}
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
const writeJson = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
function edit(path, change) {
  const doc = readJson(path);
  change(doc);
  writeJson(path, doc);
}
const byName = (doc, name) => doc.measurements.find((m) => m.name === name);
const refusal = (code) => (error) => error instanceof CadReceiptError && error.code === code;

describe('positive fixtures', () => {
  test('every STEP case and the assembly pass, as valid domain receipts', () => {
    const root = copy();
    const receipts = cadReceipts({ root, ...base });
    assert.deepEqual(
      receipts.map((r) => [r.check, receiptFileName(r), r.outcome]),
      [
        [STEP_CHECK, 'cad.step-readback.custom.part-0.json', 'passed'],
        [STEP_CHECK, 'cad.step-readback.custom.platform.json', 'passed'],
        [ASSEMBLY_CHECK, 'cad.assembly-readback.native.native-rig.json', 'passed'],
      ],
    );
    for (const doc of receipts) {
      assert.deepEqual(validate('domain-receipt', doc), []);
      assert.equal(doc.domain, 'cad');
      assert.equal(doc.receiver, null, 'a parser library is never recorded as a receiving application');
      assert.deepEqual(doc.oracle, { name: 'cadquery-ocp', version: '7.9.3.1.1', independent: true });
    }
  });

  test('a STEP receipt records units, topology, volume and dimensions with the checker tolerances', () => {
    const [part, platform] = stepReadbackReceipts({ root: copy(), dir: 'custom', ...base });
    assert.deepEqual(
      part.measurements.map((m) => m.name),
      ['dimension.x', 'dimension.y', 'dimension.z', 'length-unit', 'topology.brep-valid', 'topology.faces', 'topology.solids', 'volume'],
    );
    assert.deepEqual(byName(part, 'length-unit'), { name: 'length-unit', quantity: 'length', unit: 'mm', expected: 1, actual: 1, tolerance: 0, outcome: 'pass' });
    assert.deepEqual(byName(part, 'volume'), { name: 'volume', quantity: 'volume', unit: 'mm3', expected: 400000000, actual: 400000000, tolerance: 0.4, outcome: 'pass' });
    assert.equal(byName(part, 'dimension.x').tolerance, 0.001);
    assert.equal(byName(part, 'topology.faces').expected, 6);
    // The template states its placement, so its bounds are measured too.
    assert.equal(platform.measurements.filter((m) => m.name.startsWith('bounds.')).length, 6);
    assert.deepEqual(
      part.inputs.map((i) => [i.role, i.path]),
      [
        ['step', 'custom/part-0.step'],
        ['readback', 'custom/readback.json'],
        ['contract', 'custom/validation-contract.json'],
      ],
    );
    assert.equal(part.inputs[0].sha256, sha256(readFileSync(join(FIXTURES, 'step', 'part-0.step'))));
  });

  test('the assembly receipt binds the STEP, archive, manifest, recipe and readback', () => {
    const doc = assemblyReadbackReceipt({ root: copy(), ...base });
    assert.deepEqual(doc.inputs.map((i) => i.role).sort(), ['archive', 'manifest', 'readback', 'recipe', 'step']);
    assert.equal(doc.measurements.length, 4 + 3 * 5);
    assert.deepEqual(byName(doc, 'assembly.part-occurrences'), { name: 'assembly.part-occurrences', quantity: 'count', unit: 'count', expected: 3, actual: 3, tolerance: 0, outcome: 'pass' });
    assert.equal(byName(doc, 'solid.panel-b.centroid-x').tolerance, 1e-5);
  });

  test('the same inputs give byte-identical receipts', () => {
    const root = copy();
    const first = cadReceipts({ root, ...base }).map(recordDigest);
    const second = cadReceipts({ root, ...base }).map(recordDigest);
    assert.deepEqual(first, second);
  });
});

describe('adversarial readbacks fail the measurement they break', () => {
  const failed = (root, file, name) => {
    const doc = stepReadbackReceipts({ root, dir: 'custom', ...base }).find((r) => r.inputs[0].path === `custom/${file}`);
    assert.equal(doc.outcome, 'failed');
    assert.deepEqual(
      doc.measurements.filter((m) => m.outcome === 'fail').map((m) => m.name),
      [name].flat(),
    );
    assert.deepEqual(validate('domain-receipt', doc), []);
  };

  test('volume off by 0.1 %', () => {
    const root = copy();
    edit(join(root, 'custom', 'readback.json'), (r) => (r.fixtures[0].volumeMm3 *= 1.001));
    failed(root, 'part-0.step', 'volume');
  });

  test('width and depth swapped', () => {
    const root = copy();
    edit(join(root, 'custom', 'readback.json'), (r) => {
      const d = r.fixtures[0].dimensionsMm;
      [d[0], d[1]] = [d[1], d[0]];
    });
    failed(root, 'part-0.step', ['dimension.x', 'dimension.y']);
  });

  test('one face more, one solid fewer, invalid B-rep', () => {
    const root = copy();
    edit(join(root, 'custom', 'readback.json'), (r) => Object.assign(r.fixtures[0], { faces: 7, solids: 0, valid: false }));
    failed(root, 'part-0.step', ['topology.brep-valid', 'topology.faces', 'topology.solids']);
  });

  test('placement moved by 1 mm', () => {
    const root = copy();
    edit(join(root, 'custom', 'readback.json'), (r) => (r.fixtures[1].boundsMm[0] -= 1));
    failed(root, 'platform.step', 'bounds.min-x');
  });

  test('a STEP file written in metres', () => {
    const root = copy();
    const path = join(root, 'custom', 'part-0.step');
    const text = readFileSync(path, 'latin1');
    assert.ok(text.includes('SI_UNIT(.MILLI.,.METRE.)'));
    writeFileSync(path, text.replace('SI_UNIT(.MILLI.,.METRE.)', 'SI_UNIT($,.METRE.)'), 'latin1');
    edit(join(root, 'custom', 'readback.json'), (r) => (r.fixtures[0].sha256 = sha256(readFileSync(path))));
    failed(root, 'part-0.step', 'length-unit');
    assert.equal(byName(stepReadbackReceipts({ root, dir: 'custom', ...base })[0], 'length-unit').actual, 1000);
  });

  test('an assembly solid read back 1 mm3 smaller, even when the report loosens its own tolerance', () => {
    const root = copy();
    edit(join(root, 'native', 'readback.json'), (r) => {
      r.fixture.solids[1].volumeMm3 -= 1;
      r.tolerances.volumeMm3 = 1e9;
    });
    const doc = assemblyReadbackReceipt({ root, ...base });
    assert.equal(doc.outcome, 'failed');
    assert.deepEqual(doc.measurements.filter((m) => m.outcome === 'fail').map((m) => m.name), ['solid.panel-a.volume']);
  });

  test('a flattened assembly (one occurrence lost)', () => {
    const root = copy();
    edit(join(root, 'native', 'readback.json'), (r) => (r.fixture.partOccurrences = 2));
    assert.equal(byName(assemblyReadbackReceipt({ root, ...base }), 'assembly.part-occurrences').outcome, 'fail');
  });
});

describe('missing measurements are never a pass', () => {
  test('a contract case with no readback is incomplete', () => {
    const root = copy();
    edit(join(root, 'custom', 'readback.json'), (r) => r.fixtures.splice(0, 1));
    const [part, platform] = stepReadbackReceipts({ root, dir: 'custom', ...base });
    assert.equal(part.outcome, 'incomplete');
    assert.equal(platform.outcome, 'passed');
    // The unit is still read from the file itself; geometry is unmeasured.
    assert.deepEqual(part.measurements.filter((m) => m.outcome !== 'unmeasured').map((m) => m.name), ['length-unit']);
    assert.deepEqual(validate('domain-receipt', part), []);
  });

  test('an expected assembly solid that was not read back is incomplete', () => {
    const root = copy();
    edit(join(root, 'native', 'readback.json'), (r) => r.fixture.solids.pop());
    const doc = assemblyReadbackReceipt({ root, ...base });
    assert.equal(doc.outcome, 'incomplete');
    assert.equal(doc.measurements.filter((m) => m.outcome === 'unmeasured').length, 5);
  });

  test('a STEP file with no unit context leaves the unit unmeasured', () => {
    assert.equal(stepLengthUnitMm('ISO-10303-21;\nDATA;\n#1=CARTESIAN_POINT(\'\',(0.,0.,0.));\nENDSEC;\n'), null);
  });

  test('outcome rules', () => {
    const pass = measurement('a', 'count', 'count', 1, 1, 0);
    const fail = measurement('b', 'count', 'count', 1, 2, 0);
    const none = measurement('c', 'count', 'count', 1, null, 0);
    assert.equal(receiptOutcome([pass]), 'passed');
    assert.equal(receiptOutcome([pass, none]), 'incomplete');
    assert.equal(receiptOutcome([none]), 'unavailable');
    assert.equal(receiptOutcome([pass, none, fail]), 'failed');
  });
});

describe('refusals: inputs that do not describe each other', () => {
  const step = (root) => () => stepReadbackReceipts({ root, dir: 'custom', ...base });
  const assembly = (root) => () => assemblyReadbackReceipt({ root, ...base });

  test('a readback of other bytes', () => {
    const root = copy();
    writeFileSync(join(root, 'custom', 'part-0.step'), `${readFileSync(join(root, 'custom', 'part-0.step'), 'latin1')}\n`, 'latin1');
    assert.throws(step(root), refusal('READBACK_DIGEST_MISMATCH'));
  });

  test('a readback with no digest (a report from before #589)', () => {
    const root = copy();
    edit(join(root, 'custom', 'readback.json'), (r) => delete r.fixtures[0].sha256);
    assert.throws(step(root), refusal('READBACK_UNBOUND'));
  });

  test('a readback of a file the contract does not list', () => {
    const root = copy();
    edit(join(root, 'custom', 'readback.json'), (r) => r.fixtures.push({ ...r.fixtures[0], file: 'other.step' }));
    assert.throws(step(root), refusal('UNEXPECTED_FIXTURE'));
  });

  test('the same file listed twice', () => {
    const root = copy();
    edit(join(root, 'custom', 'validation-contract.json'), (c) => c.cases.push(c.cases[0]));
    assert.throws(step(root), refusal('DUPLICATE_FIXTURE'));
  });

  test('a path outside the directory', () => {
    for (const file of ['../part-0.step', 'sub/part-0.step', '..']) {
      const root = copy();
      edit(join(root, 'custom', 'validation-contract.json'), (c) => (c.cases[0].file = file));
      assert.throws(step(root), refusal('UNSAFE_PATH'), file);
    }
    assert.throws(() => stepReadbackReceipts({ root: copy(), dir: '..', ...base }), refusal('UNSAFE_PATH'));
  });

  test('NaN from Python json.dumps, and non-finite values', () => {
    const root = copy();
    const path = join(root, 'custom', 'readback.json');
    writeFileSync(path, readFileSync(path, 'utf8').replace(/"volumeMm3": [0-9.e+]+/, '"volumeMm3": NaN'));
    assert.throws(step(root), refusal('MALFORMED_REPORT'));
    const other = copy();
    edit(join(other, 'custom', 'readback.json'), (r) => (r.fixtures[0].volumeMm3 = '4e8'));
    assert.throws(step(other), refusal('NON_FINITE'));
  });

  test('a reader that is not OpenCascade', () => {
    const root = copy();
    edit(join(root, 'custom', 'readback.json'), (r) => (r.reader = 'mock-reader'));
    assert.throws(step(root), refusal('UNKNOWN_READER'));
  });

  test('a contract in other units', () => {
    const root = copy();
    edit(join(root, 'custom', 'validation-contract.json'), (c) => (c.fileUnits = 'm'));
    assert.throws(step(root), refusal('UNSUPPORTED_CONTRACT'));
  });

  test('assembly: another STEP, archive or recipe than the one read back', () => {
    for (const [file, change] of [
      ['manifest.json', (m) => (m.stepSha256 = '0'.repeat(64))],
      ['manifest.json', (m) => (m.recipeSha256 = '0'.repeat(64))],
      ['readback.json', (r) => (r.archiveSha256 = '0'.repeat(64))],
      ['readback.json', (r) => (r.fixture.stepSha256 = '0'.repeat(64))],
    ]) {
      const root = copy();
      edit(join(root, 'native', file), change);
      assert.throws(assembly(root), refusal('READBACK_DIGEST_MISMATCH'));
    }
  });

  test('assembly: no analytic expected values, or a solid nobody expected', () => {
    const root = copy();
    edit(join(root, 'native', 'readback.json'), (r) => delete r.expectedSolids);
    assert.throws(assembly(root), refusal('READBACK_NO_EXPECTED'));
    const other = copy();
    edit(join(other, 'native', 'readback.json'), (r) => r.fixture.solids.push({ ...r.fixture.solids[0], id: 'stray' }));
    assert.throws(assembly(other), refusal('UNEXPECTED_FIXTURE'));
  });

  test('ambiguous STEP units', () => {
    const text = [
      'ISO-10303-21;', 'DATA;',
      '#1=(LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.));',
      '#2=(LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT($,.METRE.));',
      '#3=(GEOMETRIC_REPRESENTATION_CONTEXT(3) GLOBAL_UNIT_ASSIGNED_CONTEXT((#1)) REPRESENTATION_CONTEXT(\'a\',\'b\'));',
      '#4=(GEOMETRIC_REPRESENTATION_CONTEXT(3) GLOBAL_UNIT_ASSIGNED_CONTEXT((#2)) REPRESENTATION_CONTEXT(\'c\',\'d\'));',
      'ENDSEC;',
    ].join('\n');
    assert.throws(() => stepLengthUnitMm(text), refusal('AMBIGUOUS_UNITS'));
  });

  test('a conversion-based inch unit reads as 25.4 mm', () => {
    const text = [
      'ISO-10303-21;', 'DATA;',
      "#1=(CONVERSION_BASED_UNIT('INCH',#2) LENGTH_UNIT() NAMED_UNIT(#3));",
      "#3=GLOBAL_UNIT_ASSIGNED_CONTEXT_DECOY('x;y');",
      '#4=(GEOMETRIC_REPRESENTATION_CONTEXT(3) GLOBAL_UNIT_ASSIGNED_CONTEXT((#1)) REPRESENTATION_CONTEXT(\'a\',\'b\'));',
      'ENDSEC;',
    ].join('\n');
    assert.equal(stepLengthUnitMm(text), 25.4);
  });

  test('a tested commit that is not 40 hex is a caller error', () => {
    assert.throws(() => cadReceipts({ root: copy(), testedSha: 'main', measuredAt: AT }), TypeError);
  });

  test('a receipt edited to claim a pass fails the shared validator', () => {
    const root = copy();
    edit(join(root, 'custom', 'readback.json'), (r) => (r.fixtures[0].volumeMm3 *= 2));
    const doc = stepReadbackReceipts({ root, dir: 'custom', ...base })[0];
    const forged = structuredClone(doc);
    forged.outcome = 'passed';
    byName(forged, 'volume').outcome = 'pass';
    assert.notDeepEqual(validate('domain-receipt', forged), []);
  });
});

describe('command line', () => {
  const quiet = (fn) => {
    const [log, error] = [console.log, console.error];
    console.log = console.error = () => {};
    try {
      return fn();
    } finally {
      [console.log, console.error] = [log, error];
    }
  };

  test('writes one receipt per check and exits 0 when all pass', () => {
    const root = copy();
    const out = join(root, 'receipts');
    assert.equal(quiet(() => main([root, '--out', out, '--tested-sha', SHA, '--measured-at', AT], {})), 0);
    assert.deepEqual(readdirSync(out).sort(), ['cad.assembly-readback.native.native-rig.json', 'cad.step-readback.custom.part-0.json', 'cad.step-readback.custom.platform.json']);
    const doc = readJson(join(out, 'cad.step-readback.custom.part-0.json'));
    assert.equal(doc.run, null, 'a local run has no CI run');
    assert.deepEqual(validate('domain-receipt', doc), []);
  });

  test('records the CI run under GitHub Actions', () => {
    const root = copy();
    const out = join(root, 'receipts');
    const env = { GITHUB_ACTIONS: 'true', GITHUB_RUN_ID: '123', GITHUB_RUN_ATTEMPT: '2', GITHUB_JOB: 'cad-readback', GITHUB_REPOSITORY: 'Scenographist/scenographist' };
    assert.equal(quiet(() => main([root, '--out', out, '--tested-sha', SHA, '--measured-at', AT], env)), 0);
    assert.deepEqual(readJson(join(out, 'cad.step-readback.custom.part-0.json')).run, { id: '123', attempt: 2, job: 'cad-readback' });
  });

  test('exits 1 on a failed receipt and 2 on a refusal or bad arguments', () => {
    const root = copy();
    edit(join(root, 'custom', 'readback.json'), (r) => (r.fixtures[0].faces += 1));
    assert.equal(quiet(() => main([root, '--out', join(root, 'a'), '--tested-sha', SHA, '--measured-at', AT], {})), 1);
    edit(join(root, 'custom', 'readback.json'), (r) => (r.reader = 'mock-reader'));
    assert.equal(quiet(() => main([root, '--out', join(root, 'b'), '--tested-sha', SHA, '--measured-at', AT], {})), 2);
    assert.equal(quiet(() => main([root, '--out', join(root, 'c'), '--tested-sha', SHA, '--measured-at', 'yesterday'], {})), 2);
    assert.equal(quiet(() => main([root], {})), 2);
  });
});

/** Adapter fixture. The CAD job generates new STEP bytes and measures them with OpenCascade. */
function supplementalFixture() {
  const root = copy();
  const native = join(root, 'native');
  const path = join(native, 'readback.json');
  const entries = ['planar-features', 'oblique-cylinder'].map((id) => {
    const step = readFileSync(join(FIXTURES, 'step', 'part-0.step'));
    const recipe = JSON.stringify({ id, units: 'm' });
    const manifest = { units: 'mm', stepSha256: sha256(step), recipeSha256: sha256(recipe) };
    writeFileSync(join(native, id + '.step'), step);
    writeFileSync(join(native, id + '-recipe.json'), recipe);
    writeJson(join(native, id + '-manifest.json'), manifest);
    const measured = {
      volumeMm3: 200, areaMm2: 80, centroidMm: [1, 2, 3],
      analyticDiametersMm: id === 'oblique-cylinder' ? [240, 240] : [],
    };
    return { id, stepSha256: manifest.stepSha256, recipeSha256: manifest.recipeSha256,
      valid: true, solids: 1, ...measured, expected: measured };
  });
  edit(path, (report) => { report.supplemental = entries; });
  return { root, native, path };
}

test('the supplemental STEP evidence binds the file, recipe, manifest, reader and tested SHA', () => {
  const { root } = supplementalFixture();
  const receipts = cadReceipts({ root, ...base }).filter((doc) => doc.check === 'cad.supplemental-readback');
  assert.equal(receipts.length, 2);
  for (const receipt of receipts) {
    assert.equal(receipt.outcome, 'passed');
    assert.equal(receipt.testedSha, SHA);
    assert.equal(receipt.oracle.version, '7.9.3.1.1');
    assert.deepEqual(receipt.inputs.map((i) => i.role).sort(), ['manifest', 'readback', 'recipe', 'step']);
  }
  assert.equal(byName(receipts[1], 'analytic.diameter-2').tolerance, 1e-6);
});

test('changed diameter and volume fail even if the report advertises a larger tolerance', () => {
  const { root, path } = supplementalFixture();
  edit(path, (report) => {
    report.tolerances.volumeMm3 = 100;
    const result = report.supplemental[1];
    result.volumeMm3 += 1;
    result.analyticDiametersMm[1] -= 0.0001;
  });
  const [cylinder] = cadReceipts({ root, ...base }).filter((doc) => receiptFileName(doc).includes('oblique-cylinder'));
  assert.equal(cylinder.outcome, 'failed');
  assert.deepEqual(cylinder.measurements.filter((m) => m.outcome === 'fail').map((m) => m.name), ['analytic.diameter-2', 'volume']);
});

test('partial or stale supplemental STEP evidence cannot pass as an assembly-only report', () => {
  const incomplete = supplementalFixture();
  edit(incomplete.path, (report) => { report.supplemental.pop(); });
  assert.throws(() => cadReceipts({ root: incomplete.root, ...base }), refusal('READBACK_UNBOUND'));
  const stale = supplementalFixture();
  writeFileSync(join(stale.native, 'oblique-cylinder-recipe.json'), '{}');
  assert.throws(() => cadReceipts({ root: stale.root, ...base }), refusal('READBACK_DIGEST_MISMATCH'));
});
