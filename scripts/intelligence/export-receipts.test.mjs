// SCENO-INT-10 (#590): export conformance receipts for GLB files. Offline:
// the fixtures are real writer output with the real Khronos validator report,
// so the validator package is not needed here. The `validate` CI job runs the
// builder on fresh output.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { ExportReceiptError, GLTF_CHECK, gltfReceipts, gltfSummary, main, parseGlb, receiptFileName } from './export-receipts.mjs';
import { recordDigest, validate } from './schemas.mjs';

const FIXTURES = fileURLToPath(new URL('./fixtures/int-10/', import.meta.url));
const SHA = 'b'.repeat(40);
const AT = '2026-12-19T12:00:00Z';
const base = { testedSha: SHA, measuredAt: AT };
const COLLISION = 'contracts/engine/collision.glb';
const CHAIR = 'contracts/models/chair.glb';
const temps = [];
after(() => temps.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function copy() {
  const root = mkdtempSync(join(tmpdir(), 'int-10-'));
  temps.push(root);
  cpSync(FIXTURES, root, { recursive: true });
  return root;
}
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const reportPath = (root) => join(root, 'khronos-report.json');
function editReport(root, change) {
  const report = JSON.parse(readFileSync(reportPath(root), 'utf8'));
  change(report);
  writeFileSync(reportPath(root), `${JSON.stringify(report, null, 2)}\n`);
}
const entry = (report, uri) => report.results.find((r) => r.uri === uri);

/** Rewrite a GLB's JSON chunk, keep its BIN chunk, and rebind the report to the new bytes. */
function repack(root, uri, change) {
  const path = join(root, uri);
  const bytes = readFileSync(path);
  const jsonLength = bytes.readUInt32LE(12);
  const json = JSON.parse(bytes.subarray(20, 20 + jsonLength).toString('utf8'));
  change(json);
  const bin = bytes.subarray(20 + jsonLength);
  const text = Buffer.from(JSON.stringify(json));
  const padded = Buffer.alloc(Math.ceil(text.length / 4) * 4, 0x20);
  text.copy(padded);
  const header = Buffer.alloc(20);
  header.writeUInt32LE(0x46546c67, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(20 + padded.length + bin.length, 8);
  header.writeUInt32LE(padded.length, 12);
  header.writeUInt32LE(0x4e4f534a, 16);
  rewrite(root, uri, Buffer.concat([header, padded, bin]));
}
/** Replace a GLB's bytes and rebind the report, so only the measurement can catch the change. */
function rewrite(root, uri, bytes) {
  writeFileSync(join(root, uri), bytes);
  editReport(root, (r) => (entry(r, uri).sha256 = sha256(bytes)));
}
const receiptFor = (root, uri) => gltfReceipts({ root, ...base }).find((r) => r.inputs.some((i) => i.path === uri));
const failing = (doc) => doc.measurements.filter((m) => m.outcome === 'fail').map((m) => m.name);
const refusal = (code) => (error) => error instanceof ExportReceiptError && error.code === code;

describe('positive fixtures', () => {
  test('each GLB passes as a valid domain receipt bound to its bytes and the report', () => {
    const receipts = gltfReceipts({ root: copy(), ...base });
    assert.deepEqual(
      receipts.map((r) => [receiptFileName(r), r.outcome]),
      [
        ['export.gltf-validation.contracts.engine.collision.json', 'passed'],
        ['export.gltf-validation.contracts.models.chair.json', 'passed'],
      ],
    );
    for (const doc of receipts) {
      assert.deepEqual(validate('domain-receipt', doc), []);
      assert.equal(doc.check, GLTF_CHECK);
      assert.equal(doc.domain, 'export');
      assert.equal(doc.receiver, null);
      assert.deepEqual(doc.oracle, { name: 'gltf-validator', version: '2.0.0-dev.3.10', independent: true });
    }
    const asset = receipts[0].inputs.find((i) => i.role === 'asset');
    assert.equal(asset.sha256, sha256(readFileSync(join(FIXTURES, COLLISION))));
  });

  test('the builder recount agrees with the validator', () => {
    const doc = gltfReceipts({ root: copy(), ...base })[0];
    const value = (name) => doc.measurements.find((m) => m.name === name);
    assert.deepEqual(
      doc.measurements.map((m) => m.name),
      ['container.json-chunk', 'container.length', 'container.magic', 'container.version', 'format.gltf-major', 'geometry.draw-calls', 'geometry.triangles', 'geometry.vertices', 'resources.external-uris', 'validator.errors', 'validator.warnings'],
    );
    assert.deepEqual([value('geometry.draw-calls').expected, value('geometry.vertices').expected, value('geometry.triangles').expected], [2, 60, 20]);
    assert.equal(value('container.length').unit, 'B');
    assert.equal(value('container.length').expected, readFileSync(join(FIXTURES, COLLISION)).length);
  });

  test('identical inputs give identical receipts', () => {
    const root = copy();
    assert.deepEqual(gltfReceipts({ root, ...base }).map(recordDigest), gltfReceipts({ root, ...base }).map(recordDigest));
  });
});

describe('external URIs fail even when the validator report is clean', () => {
  test('a buffer fetched from the network', () => {
    const root = copy();
    repack(root, COLLISION, (json) => (json.buffers[0].uri = 'https://example.invalid/scene.bin'));
    const doc = receiptFor(root, COLLISION);
    assert.equal(doc.outcome, 'failed');
    assert.deepEqual(failing(doc), ['resources.external-uris']);
    assert.deepEqual(validate('domain-receipt', doc), []);
  });

  test('a relative image file next to the GLB', () => {
    const root = copy();
    repack(root, CHAIR, (json) => (json.images = [{ uri: 'texture.png' }]));
    assert.deepEqual(failing(receiptFor(root, CHAIR)), ['resources.external-uris']);
  });

  test('an embedded data: URI is not external', () => {
    const root = copy();
    repack(root, CHAIR, (json) => (json.images = [{ uri: 'data:image/png;base64,AAAA' }]));
    assert.equal(receiptFor(root, CHAIR).outcome, 'passed');
  });
});

describe('malformed containers fail their measurement', () => {
  const original = () => readFileSync(join(FIXTURES, COLLISION));

  test('wrong magic', () => {
    const root = copy();
    const bytes = Buffer.from(original());
    bytes.write('gLTF', 0, 'latin1');
    rewrite(root, COLLISION, bytes);
    const doc = receiptFor(root, COLLISION);
    assert.equal(doc.outcome, 'failed');
    assert.ok(failing(doc).includes('container.magic'));
  });

  test('container version 1', () => {
    const root = copy();
    const bytes = Buffer.from(original());
    bytes.writeUInt32LE(1, 4);
    rewrite(root, COLLISION, bytes);
    assert.deepEqual(failing(receiptFor(root, COLLISION)), ['container.version']);
  });

  test('truncated by 16 bytes', () => {
    const root = copy();
    rewrite(root, COLLISION, original().subarray(0, original().length - 16));
    const doc = receiptFor(root, COLLISION);
    assert.ok(failing(doc).includes('container.length'));
    assert.ok(failing(doc).includes('container.json-chunk'));
  });

  test('a JSON chunk that is not JSON', () => {
    const root = copy();
    const bytes = Buffer.from(original());
    bytes.write('{{', 20, 'latin1');
    rewrite(root, COLLISION, bytes);
    assert.ok(failing(receiptFor(root, COLLISION)).includes('container.json-chunk'));
  });

  test('parseGlb never throws on short or empty input', () => {
    assert.deepEqual(parseGlb(new Uint8Array(0)).magic, false);
    assert.deepEqual(parseGlb(Uint8Array.from([0x67, 0x6c, 0x54, 0x46])).jsonChunk, false);
  });
});

describe('validator findings fail the receipt', () => {
  test('a validator error', () => {
    const root = copy();
    editReport(root, (r) => (entry(r, COLLISION).issues.numErrors = 1));
    assert.deepEqual(failing(receiptFor(root, COLLISION)), ['validator.errors']);
  });

  test('a validator warning', () => {
    const root = copy();
    editReport(root, (r) => (entry(r, CHAIR).issues.numWarnings = 2));
    assert.deepEqual(failing(receiptFor(root, CHAIR)), ['validator.warnings']);
  });

  test('the validator and the builder count different geometry', () => {
    const root = copy();
    editReport(root, (r) => (entry(r, COLLISION).info.totalTriangleCount = 19));
    assert.deepEqual(failing(receiptFor(root, COLLISION)), ['geometry.triangles']);
  });

  test('a GLB with no report entry is incomplete, not passed', () => {
    const root = copy();
    editReport(root, (r) => r.results.splice(1, 1));
    const doc = receiptFor(root, CHAIR);
    assert.equal(doc.outcome, 'incomplete');
    assert.deepEqual(validate('domain-receipt', doc), []);
  });
});

describe('refusals: a report that does not describe the files', () => {
  const build = (root) => () => gltfReceipts({ root, ...base });

  test('other bytes', () => {
    const root = copy();
    writeFileSync(join(root, COLLISION), Buffer.concat([readFileSync(join(root, COLLISION)), Buffer.alloc(4)]));
    assert.throws(build(root), refusal('REPORT_DIGEST_MISMATCH'));
  });

  test('no digest (a report from before #590)', () => {
    const root = copy();
    editReport(root, (r) => delete entry(r, COLLISION).sha256);
    assert.throws(build(root), refusal('REPORT_UNBOUND'));
  });

  test('a report entry for a file that is not there', () => {
    const root = copy();
    editReport(root, (r) => r.results.push({ ...entry(r, CHAIR), uri: 'contracts/models/ghost.glb' }));
    assert.throws(build(root), refusal('UNEXPECTED_FIXTURE'));
  });

  test('the same file reported twice', () => {
    const root = copy();
    editReport(root, (r) => r.results.push(entry(r, CHAIR)));
    assert.throws(build(root), refusal('DUPLICATE_FIXTURE'));
  });

  test('unsafe paths', () => {
    for (const uri of ['../collision.glb', '/etc/collision.glb', 'contracts//chair.glb', 'contracts/./chair.glb']) {
      const root = copy();
      editReport(root, (r) => (entry(r, CHAIR).uri = uri));
      assert.throws(build(root), refusal('UNSAFE_PATH'), uri);
    }
  });

  test('another validator version, a negative count, NaN', () => {
    const root = copy();
    editReport(root, (r) => (entry(r, CHAIR).validatorVersion = '2.0.0-dev.3.9'));
    assert.throws(build(root), refusal('MALFORMED_REPORT'));
    const other = copy();
    editReport(other, (r) => (entry(r, CHAIR).issues.numErrors = -1));
    assert.throws(build(other), refusal('MALFORMED_REPORT'));
    const third = copy();
    writeFileSync(reportPath(third), readFileSync(reportPath(third), 'utf8').replace('"numWarnings": 0', '"numWarnings": NaN'));
    assert.throws(build(third), refusal('MALFORMED_REPORT'));
  });

  test('no report', () => {
    const root = copy();
    rmSync(reportPath(root));
    assert.throws(build(root), refusal('MISSING_INPUT'));
  });
});

describe('builder recount', () => {
  test('indexed, unindexed, strip and fan primitives', () => {
    const json = {
      asset: { version: '2.0' },
      accessors: [{ count: 8 }, { count: 12 }, { count: 6 }],
      meshes: [
        { primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] },
        { primitives: [{ attributes: { POSITION: 2 } }, { attributes: { POSITION: 2 }, mode: 5 }, { attributes: { POSITION: 2 }, mode: 6 }] },
      ],
    };
    assert.deepEqual(gltfSummary(json), { major: 2, externalUris: 0, drawCalls: 4, vertices: 26, triangles: 4 + 2 + 4 + 4 });
  });

  test('a primitive with a missing accessor leaves the counts unmeasured', () => {
    const summary = gltfSummary({ asset: { version: '2.0' }, meshes: [{ primitives: [{ attributes: { POSITION: 7 } }] }] });
    assert.equal(summary.triangles, null);
    assert.equal(summary.major, 2);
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

  test('exit 0 and one file per GLB; 1 on a failed receipt; 2 on a refusal', () => {
    const root = copy();
    const out = join(root, 'receipts');
    assert.equal(quiet(() => main([root, '--out', out, '--tested-sha', SHA, '--measured-at', AT], {})), 0);
    assert.deepEqual(readdirSync(out).sort(), ['export.gltf-validation.contracts.engine.collision.json', 'export.gltf-validation.contracts.models.chair.json']);
    editReport(root, (r) => (entry(r, CHAIR).issues.numErrors = 3));
    assert.equal(quiet(() => main([root, '--out', join(root, 'b'), '--tested-sha', SHA, '--measured-at', AT], {})), 1);
    editReport(root, (r) => delete entry(r, CHAIR).sha256);
    assert.equal(quiet(() => main([root, '--out', join(root, 'c'), '--tested-sha', SHA, '--measured-at', AT], {})), 2);
    assert.equal(quiet(() => main([root, '--out', join(root, 'd'), '--tested-sha', 'HEAD'], {})), 2);
  });
});

test('the standalone container check rejects a second JSON, a second BIN, and BIN after an extension chunk', () => {
  const chunk = (type, bytes = Buffer.alloc(0)) => {
    const result = Buffer.alloc(8 + bytes.length);
    result.writeUInt32LE(bytes.length, 0);
    result.writeUInt32LE(type, 4);
    bytes.copy(result, 8);
    return result;
  };
  const json = chunk(0x4e4f534a, Buffer.from('{}  '));
  const bin = chunk(0x004e4942, Buffer.alloc(4));
  const unknown = chunk(0x12345678);
  const container = (...chunks) => {
    const out = Buffer.concat([Buffer.alloc(12), ...chunks]);
    out.write('glTF');
    out.writeUInt32LE(2, 4);
    out.writeUInt32LE(out.length, 8);
    return out;
  };
  assert.equal(parseGlb(container(json, bin, unknown)).jsonChunk, true);
  for (const chunks of [[json, json], [json, bin, bin], [json, unknown, bin]]) {
    assert.equal(parseGlb(container(...chunks)).jsonChunk, false);
  }
});
