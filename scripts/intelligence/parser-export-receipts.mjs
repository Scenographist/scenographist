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
const USD = 'contracts/previs/scene.usda';
const USDZ = ['contracts/models/chair.usdz', 'contracts/models/chair-copy.usdz'];
const IFC_REPORT = 'ifc-readback.json';
const IFC_SOURCE = 'expected.json';
const IFC = 'scene.ifc';
const USD_INPUTS = [
  'contracts/previs/assets.usda', 'contracts/previs/cameras.usda', 'contracts/previs/layout.usda',
  'contracts/previs/lights.usda', 'contracts/film-cameras.usda', 'contracts/models/chair.glb',
  'contracts/models/chair-copy.glb',
];
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const read = (root, path) => {
  const full = join(root, path);
  const info = lstatSync(full);
  if (!info.isFile() || info.size > 16 * 1024 ** 2) throw new TypeError('invalid parser evidence input');
  return readFileSync(full);
};

const expectedCount = (value) => [value, 'count', 'count', 0];
const length = (unit, tolerance, value = null) => [value, 'length', unit, tolerance];
function addBounds(contract, identities, unit, tolerance) {
  for (const identity of identities) for (const side of ['min', 'max']) for (const axis of ['x', 'y', 'z'])
    contract[`bounds.${identity}.${side}-${axis}`] = length(unit, tolerance);
}

function inputsFor(root, result, asset, dependencies, reportPath, reportBytes, sourcePath, sourceBytes) {
  const bytes = read(root, asset);
  if (sha256(bytes) !== result.sha256) throw new TypeError('parser asset digest mismatch');
  if (!result.dependencies || Object.keys(result.dependencies).length !== dependencies.length)
    throw new TypeError('parser dependency set differs from the contract');
  const dependentInputs = dependencies.map((path) => {
    const input = read(root, path);
    if (sha256(input) !== result.dependencies[path]) throw new TypeError('parser dependency digest mismatch');
    return [path, 'dependency', input];
  });
  return [[asset, 'asset', bytes], [reportPath, 'report', reportBytes], [sourcePath, 'source', sourceBytes], ...dependentInputs]
    .sort(([a], [b]) => a < b ? -1 : 1)
    .map(([path, role, data]) => ({ path, role, sha256: sha256(data), size: data.length }));
}

export function parserExportReceipts({ root, testedSha, measuredAt, repository = 'Scenographist/scenographist', run = null }) {
  const raw = read(root, REPORT);
  const report = parseJson(decodeUtf8(raw));
  const source = read(root, SOURCE);
  if (report?.schema !== 'scenographist.export-parser-readbacks/v1' || !Array.isArray(report.results) || report.results.length !== 6)
    throw new TypeError('missing or extra parser fixture results');
  if (report.sourceSha256 !== sha256(source)) throw new TypeError('parser source digest mismatch');
  // The independent Python checker validates the full source. Here only the
  // object membership is used; authored notes may contain escaped newlines.
  const scene = JSON.parse(decodeUtf8(source));
  const objects = scene.objects.filter((o) => o.visible && !['part', 'world'].includes(o.kind));
  const dxf = {
    'format.revision': expectedCount(1009), 'units.insunits': expectedCount(6),
    'audit.errors': expectedCount(0), 'audit.repairs': expectedCount(0), 'geometry.faces': expectedCount(objects.length * 6),
  };
  addBounds(dxf, objects.map((_, i) => `object-${i}`), 'm', 2e-6);
  const pdf = (bar) => ({
    'format.major': expectedCount(1), 'format.minor': expectedCount(7),
    'paper.width': length('mm', 1e-6 * 25.4 / 72, 297), 'paper.height': length('mm', 1e-6 * 25.4 / 72, 210),
    'drawing.long-edge-count': expectedCount(2), 'drawing.short-edge-count': expectedCount(2),
    'drawing.long-edge': length('mm', 1e-5, 40), 'drawing.short-edge': length('mm', 1e-5, 20),
    'drawing.scale-bar': length('mm', 1e-5, bar),
  });
  const usd = {
    'format.major': expectedCount(1), 'format.minor': expectedCount(0),
    'units.metres-per-unit': length('m', 0, 0.01), 'axes.y-up': expectedCount(1),
    'scene.cubes': expectedCount(6), 'scene.cameras': expectedCount(1), 'scene.lights': expectedCount(2),
  };
  const usdObjects = scene.objects.filter((o) => o.visible && !['fixture', 'camera'].includes(o.kind));
  addBounds(usd, usdObjects.map((_, i) => `object-${i}`), 'cm', 1e-3);
  const usdz = {
    'format.root-major': expectedCount(1), 'format.root-minor': expectedCount(0),
    'axes.y-up': expectedCount(1), 'units.metres-per-unit': length('m', 0, 1), 'archive.members': expectedCount(1),
  };
  addBounds(usdz, ['model'], 'm', 1e-6);
  const ifcBytes = read(root, IFC_REPORT);
  const ifcRecord = parseJson(decodeUtf8(ifcBytes));
  const ifcSource = read(root, IFC_SOURCE);
  if (ifcRecord?.schema !== 'scenographist.ifc-readback/v1' || ifcRecord.sourceSha256 !== sha256(ifcSource))
    throw new TypeError('IFC fixture or report mismatch');
  const ifc = {
    'format.schema': expectedCount(4), 'units.metres': expectedCount(1), 'geometry.expected-proxies': expectedCount(6),
    'hierarchy.sites': expectedCount(1), 'hierarchy.storeys': expectedCount(1),
  };
  addBounds(ifc, ['deck', 'flat', 'chair'], 'm', 1e-3);
  return [
    [DXF, 'ezdxf', 'export.dxf-readback', dxf, []],
    [PDF_METRIC, 'pypdf', 'export.pdf-scale-readback', pdf(100), []],
    [PDF_IMPERIAL, 'pypdf', 'export.pdf-scale-readback', pdf(30.48), []],
    [USD, 'usd-core', 'export.usd-readback', usd, USD_INPUTS],
    ...USDZ.map((path) => [path, 'usd-core', 'export.usdz-readback', usdz, ['contracts/copy-contract.json']]),
    [IFC, 'ifcopenshell', 'export.ifc-proxy-readback', ifc, []],
  ].map(([asset, parser, check, contract, dependencies]) => {
    const isIfc = asset === IFC;
    const entries = (isIfc ? [ifcRecord] : report.results).filter((entry) => entry?.asset === asset);
    if (entries.length !== 1 || entries[0].parser !== parser) throw new TypeError('missing or repeated parser receipt subject');
    const [result] = entries;
    const inputs = inputsFor(root, result, asset, dependencies, isIfc ? IFC_REPORT : REPORT, isIfc ? ifcBytes : raw,
      isIfc ? IFC_SOURCE : SOURCE, isIfc ? ifcSource : source);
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
