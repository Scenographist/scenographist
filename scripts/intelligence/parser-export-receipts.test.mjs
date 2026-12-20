import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { parserExportReceipts } from './parser-export-receipts.mjs';

const hash = (data) => createHash('sha256').update(data).digest('hex');
const SHA = 'a'.repeat(40);

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'parser-receipts-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (file, bytes) => {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), bytes);
  };
  const source = JSON.stringify({ objects: [{ visible: true, kind: 'box', notes: 'line one\nline two' }] });
  write('contracts/scene-snapshot.json', source);
  const exportCase = (file, parser, version, measurements) => {
    const asset = 'contracts/' + file;
    // This test isolates the adapter. Actual assets run through the independent parser job.
    const bytes = 'synthetic readback adapter input ' + parser + ' ' + file;
    write(asset, bytes);
    return { asset, sha256: hash(bytes), parser, version, measurements };
  };
  const dxf = {
    'format.revision': [1009, 1009], 'units.insunits': [6, 6], 'geometry.faces': [6, 6],
    'audit.errors': [0, 0], 'audit.repairs': [0, 0],
  };
  for (const side of ['min', 'max']) for (const axis of ['x', 'y', 'z']) dxf[`bounds.object-0.${side}-${axis}`] = side === 'min' ? [-1, -1] : [1, 1];
  const pdf = (bar) => ({
    'format.major': [1, 1], 'format.minor': [7, 7], 'paper.width': [297, 297], 'paper.height': [210, 210],
    'drawing.long-edge-count': [2, 2], 'drawing.short-edge-count': [2, 2],
    'drawing.long-edge': [40, 40], 'drawing.short-edge': [20, 20], 'drawing.scale-bar': [bar, bar],
  });
  const report = { schema: 'scenographist.export-parser-readbacks/v1', sourceSha256: hash(source), results: [
    exportCase('stage/layout.dxf', 'ezdxf', '1.4.5', dxf),
    exportCase('scale-metric.pdf', 'pypdf', '7.3.0', pdf(100)),
    exportCase('scale-imperial.pdf', 'pypdf', '7.3.0', pdf(30.48)),
  ] };
  const build = () => {
    write('parser-readbacks.json', JSON.stringify(report));
    return parserExportReceipts({ root, testedSha: SHA, measuredAt: '2026-12-19T00:00:00Z' });
  };
  return { build, report, write };
}

test('DXF and PDF receipts bind inputs, numeric evidence and parser versions', (t) => {
  const [dxf, metric, imperial] = fixture(t).build();
  assert.deepEqual([dxf.outcome, metric.outcome, imperial.outcome], ['passed', 'passed', 'passed']);
  assert.equal(dxf.oracle.version, '1.4.5');
  assert.equal(metric.oracle.version, '7.3.0');
  assert.equal(dxf.testedSha, SHA);
  assert.equal(dxf.receiver, null);
  assert.deepEqual(dxf.inputs.map((input) => input.role), ['source', 'asset', 'report']);
  assert.equal(imperial.measurements.find((m) => m.name === 'drawing.scale-bar').expected, 30.48);
});

test('validly serialized unit drift, displaced bounds and an altered print scale fail their receipts', (t) => {
  const { build, report } = fixture(t);
  report.results[0].measurements['units.insunits'][1] = 4;
  report.results[0].measurements['bounds.object-0.max-x'][1] = 1.001;
  report.results[1].measurements['drawing.long-edge'][1] = 80;
  const [dxf, metric, imperial] = build();
  assert.deepEqual(dxf.measurements.filter((m) => m.outcome === 'fail').map((m) => m.name), ['bounds.object-0.max-x', 'units.insunits']);
  assert.equal(metric.outcome, 'failed');
  assert.equal(imperial.outcome, 'passed');
});

test('asset, fixture and measurement evidence must agree before writing any receipt', (t) => {
  const { build, report, write } = fixture(t);
  delete report.results[0].measurements['bounds.object-0.max-x'];
  assert.throws(build, /measurement set/);
  report.results[0].measurements['bounds.object-0.max-x'] = [1, 1];
  write('contracts/stage/layout.dxf', 'changed bytes');
  assert.throws(build, /asset digest mismatch/);
  write('contracts/scene-snapshot.json', '{"objects":[]}');
  assert.throws(build, /source digest mismatch/);
});
