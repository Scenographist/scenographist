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
    return { asset, sha256: hash(bytes), parser, version, measurements, dependencies: {} };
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
  const usd = { 'format.major': [1, 1], 'format.minor': [0, 0], 'units.metres-per-unit': [0.01, 0.01],
    'axes.y-up': [1, 1], 'scene.cubes': [6, 6], 'scene.cameras': [1, 1], 'scene.lights': [2, 2] };
  const usdz = { 'format.root-major': [1, 1], 'format.root-minor': [0, 0], 'units.metres-per-unit': [1, 1],
    'axes.y-up': [1, 1], 'archive.members': [1, 1] };
  const ifc = { 'format.schema': [4, 4], 'units.metres': [1, 1], 'geometry.expected-proxies': [6, 6],
    'hierarchy.sites': [1, 1], 'hierarchy.storeys': [1, 1] };
  for (const [subject, ids] of [[usd, ['object-0']], [usdz, ['model']], [ifc, ['deck', 'flat', 'chair']]]) {
    for (const id of ids) for (const side of ['min', 'max']) for (const axis of ['x', 'y', 'z'])
      subject[`bounds.${id}.${side}-${axis}`] = side === 'min' ? [-1, -1] : [1, 1];
  }
  const composed = exportCase('previs/scene.usda', 'usd-core', '26.11', usd);
  const packages = ['chair', 'chair-copy'].map((name) => exportCase(`models/${name}.usdz`, 'usd-core', '26.11', usdz));
  for (const path of ['previs/assets.usda', 'previs/cameras.usda', 'previs/layout.usda', 'previs/lights.usda',
    'film-cameras.usda', 'models/chair.glb', 'models/chair-copy.glb']) {
    write('contracts/' + path, 'synthetic composed layer');
    composed.dependencies['contracts/' + path] = hash('synthetic composed layer');
  }
  write('contracts/copy-contract.json', '{}');
  for (const entry of packages) entry.dependencies['contracts/copy-contract.json'] = hash('{}');
  write('expected.json', '{}');
  write('scene.ifc', 'synthetic IFC fixture');
  const ifcReport = { schema: 'scenographist.ifc-readback/v1', sourceSha256: hash('{}'), asset: 'scene.ifc',
    sha256: hash('synthetic IFC fixture'), parser: 'ifcopenshell', version: '0.9.0.post1', measurements: ifc, dependencies: {} };
  const report = { schema: 'scenographist.export-parser-readbacks/v1', sourceSha256: hash(source), results: [
    exportCase('stage/layout.dxf', 'ezdxf', '1.4.5', dxf),
    exportCase('scale-metric.pdf', 'pypdf', '7.3.0', pdf(100)),
    exportCase('scale-imperial.pdf', 'pypdf', '7.3.0', pdf(30.48)), composed, ...packages,
  ] };
  const build = () => {
    write('parser-readbacks.json', JSON.stringify(report));
    write('ifc-readback.json', JSON.stringify(ifcReport));
    return parserExportReceipts({ root, testedSha: SHA, measuredAt: '2026-12-19T00:00:00Z' });
  };
  return { build, report, ifcReport, write };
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

test('OpenUSD composition binds every used fixture member and the IFC proxy receipt identifies its geometry limits', (t) => {
  const { build, report, ifcReport, write } = fixture(t);
  const [, , , usd, usdz, copiedUsdz, ifc] = build();
  assert.deepEqual([usd.outcome, usdz.outcome, copiedUsdz.outcome, ifc.outcome], ['passed', 'passed', 'passed', 'passed']);
  assert.equal(usd.inputs.filter((input) => input.role === 'dependency').length, 7);
  assert.equal(usdz.inputs.filter((input) => input.role === 'dependency').length, 1);
  assert.equal(ifc.check, 'export.ifc-proxy-readback');
  assert.equal(ifc.oracle.version, '0.9.0.post1');
  assert.equal(ifc.receiver, null);
  report.results[3].measurements['units.metres-per-unit'][1] = 1;
  ifcReport.measurements['bounds.flat.max-z'][1] = 1.01;
  assert.equal(build()[3].outcome, 'failed');
  assert.equal(build()[6].outcome, 'failed');
  write('contracts/previs/layout.usda', 'changed sublayer');
  assert.throws(build, /dependency digest mismatch/);
});
