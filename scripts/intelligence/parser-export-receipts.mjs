import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { decodeUtf8, parseJson } from './bounded-input.mjs';
import { assertValidRecord, recordDigest } from './schemas.mjs';
import { measurement, receiptOutcome } from './export-receipts.mjs';

const REPORT = 'parser-readbacks.json';
const SOURCE = 'contracts/scene-snapshot.json';
const DXF = 'contracts/stage/layout.dxf';
const PDF_METRIC = 'contracts/scale-metric.pdf';
const PDF_IMPERIAL = 'contracts/scale-imperial.pdf';
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const read = (root, path) => {
  const full = join(root, path);
  const info = lstatSync(full);
  if (!info.isFile() || info.size > 16 * 1024 ** 2) throw new TypeError('invalid parser evidence input');
  return readFileSync(full);
};

const expectedCount = (value) => [value, 'count', 'count', 0];
const length = (unit, tolerance, value = null) => [value, 'length', unit, tolerance];

export function parserExportReceipts({ root, testedSha, measuredAt, repository = 'Scenographist/scenographist', run = null }) {
  const raw = read(root, REPORT);
  const report = parseJson(decodeUtf8(raw));
  const source = read(root, SOURCE);
  if (report?.schema !== 'scenographist.export-parser-readbacks/v1' || !Array.isArray(report.results) || report.results.length !== 3)
    throw new TypeError('expected all three parser fixture results');
  if (report.sourceSha256 !== sha256(source)) throw new TypeError('parser source digest mismatch');
  // The independent Python checker validates the full source. Here only the
  // object membership is used; authored notes may contain escaped newlines.
  const scene = JSON.parse(decodeUtf8(source));
  const objects = scene.objects.filter((o) => o.visible && !['part', 'world'].includes(o.kind));
  const dxf = {
    'format.revision': expectedCount(1009), 'units.insunits': expectedCount(6),
    'audit.errors': expectedCount(0), 'audit.repairs': expectedCount(0), 'geometry.faces': expectedCount(objects.length * 6),
  };
  for (const [index] of objects.entries()) for (const side of ['min', 'max']) for (const axis of ['x', 'y', 'z'])
    dxf[`bounds.object-${index}.${side}-${axis}`] = length('m', 2e-6);
  const pdf = (bar) => ({
    'format.major': expectedCount(1), 'format.minor': expectedCount(7),
    'paper.width': length('mm', 1e-6 * 25.4 / 72, 297), 'paper.height': length('mm', 1e-6 * 25.4 / 72, 210),
    'drawing.long-edge-count': expectedCount(2), 'drawing.short-edge-count': expectedCount(2),
    'drawing.long-edge': length('mm', 1e-5, 40), 'drawing.short-edge': length('mm', 1e-5, 20),
    'drawing.scale-bar': length('mm', 1e-5, bar),
  });
  return [
    [DXF, 'ezdxf', 'export.dxf-readback', dxf],
    [PDF_METRIC, 'pypdf', 'export.pdf-scale-readback', pdf(100)],
    [PDF_IMPERIAL, 'pypdf', 'export.pdf-scale-readback', pdf(30.48)],
  ].map(([asset, parser, check, contract]) => {
    const entries = report.results.filter((entry) => entry?.asset === asset);
    if (entries.length !== 1 || entries[0].parser !== parser) throw new TypeError('missing or repeated parser receipt subject');
    const [result] = entries;
    const bytes = read(root, asset);
    if (sha256(bytes) !== result.sha256) throw new TypeError('parser asset digest mismatch');
    const names = Object.keys(contract).sort();
    if (!result.measurements || Object.keys(result.measurements).length !== names.length)
      throw new TypeError('parser report measurement set differs from the contract');
    const measurements = names.map((name) => {
      const pair = result.measurements[name];
      const [fixed, quantity, unit, tolerance] = contract[name];
      if (!Array.isArray(pair) || pair.length !== 2 || !pair.every(Number.isFinite) || (fixed !== null && fixed !== pair[0]))
        throw new TypeError('invalid parser measurement');
      return measurement(name, quantity, unit, pair[0], pair[1], tolerance);
    });
    const inputs = [[asset, 'asset', bytes], [REPORT, 'report', raw], [SOURCE, 'source', source]]
      .sort(([a], [b]) => a < b ? -1 : 1)
      .map(([path, role, data]) => ({ path, role, sha256: sha256(data), size: data.length }));
    return assertValidRecord('domain-receipt', {
      schema: 'sceno.intelligence.domain-receipt/v1', repository, testedSha, run, measuredAt, check,
      domain: 'export', inputs, oracle: { name: parser, version: result.version, independent: true }, receiver: null,
      environment: { kind: 'software', platform: null, backend: parser, driver: null },
      measurements, outcome: receiptOutcome(measurements),
    });
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [root, out, testedSha] = process.argv.slice(2);
  try {
    if (!root || !out || !testedSha) throw new TypeError('Usage: parser-export-receipts.mjs <fixture-root> <out> <tested-sha>');
    const env = process.env;
    const receipts = parserExportReceipts({
      root, testedSha, measuredAt: new Date().toISOString(), repository: env.GITHUB_REPOSITORY,
      run: env.GITHUB_ACTIONS === 'true' ? { id: env.GITHUB_RUN_ID, attempt: Number(env.GITHUB_RUN_ATTEMPT), job: env.GITHUB_JOB } : null,
    });
    mkdirSync(out, { recursive: true });
    for (const receipt of receipts) {
      const asset = receipt.inputs.find((input) => input.role === 'asset').path.split('/').at(-1);
      writeFileSync(join(out, `${asset}.json`), JSON.stringify(receipt, null, 2) + '\n');
      console.log(`${asset}: ${receipt.outcome} (${recordDigest(receipt)})`);
    }
    process.exitCode = receipts.every((receipt) => receipt.outcome === 'passed') ? 0 : 1;
  } catch (error) {
    console.error(`parser export receipts refused: ${error instanceof TypeError ? error.message : 'invalid or missing evidence'}`);
    process.exitCode = 2;
  }
}
