// SCENO-INT-10 (#590): export conformance receipts, glTF binary first.
//
// Turns the Khronos glTF validator report that
// scripts/export-validation/gltf.mjs writes (khronos-report.json) into one
// sceno.intelligence.domain-receipt/v1 record (SCENO-INT-03, #583) per GLB,
// check `export.gltf-validation`, domain `export`.
//
// Two independent readings of each file are compared:
// - the Khronos validator (the oracle): its error and warning counts, and the
//   draw calls, vertices and triangles it counted;
// - this builder's own parse of the GLB container and JSON chunk (node:
//   built-ins only): header magic, container version and length, chunk
//   layout, glTF major version, external resource URIs, and its own count of
//   draw calls, vertices and triangles (per mesh primitive, as the validator
//   counts them).
// The validator's counts are the actual values; the builder's recount is the
// expected value. A GLB that refers to an external resource fails here even
// if the validator report says it has no errors.
//
// Refuses (throws ExportReceiptError) when the report does not describe the
// files on disk: no digest, another digest, an unsafe or duplicate path, a
// report entry for a file that does not exist, or a malformed report.
//
// Usage:
//   node scripts/intelligence/export-receipts.mjs <fixture-dir> --out <dir> --tested-sha <40 hex>
//        [--measured-at <UTC time>] [--repository <owner/name>]
// Exit 0: every receipt passed. 1: a receipt failed or is incomplete.
// 2: refused, or bad arguments.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { arch, platform } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { assertValidRecord, recordDigest } from './schemas.mjs';

export const GLTF_CHECK = 'export.gltf-validation';
export const REPORT = 'khronos-report.json';

const GLB_MAGIC = 0x46546c67; // "glTF"
const CHUNK_JSON = 0x4e4f534a; // "JSON"
const CHUNK_BIN = 0x004e4942; // "BIN\0"
const MODE_TRIANGLES = 4;
const MODE_TRIANGLE_STRIP = 5;
const MODE_TRIANGLE_FAN = 6;

const SHA40 = /^[0-9a-f]{40}$/;
const SHA64 = /^[0-9a-f]{64}$/;
const SEGMENT = /^(?!\.\.?$)[A-Za-z0-9._@+-]{1,128}$/;
const VERSION = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;

export class ExportReceiptError extends Error {
  /** @param {string} code @param {string} message */
  constructor(code, message) {
    super(`${code}: ${message}`);
    this.name = 'ExportReceiptError';
    this.code = code;
  }
}

const refuse = (code, message) => {
  throw new ExportReceiptError(code, message);
};

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

/** A fixture-relative path: forward slashes, no empty, `.` or `..` segment. */
function safePath(value, where) {
  if (typeof value !== 'string' || value.length > 512) refuse('UNSAFE_PATH', where);
  const parts = value.split('/');
  if (parts.length > 16 || !parts.every((p) => SEGMENT.test(p))) refuse('UNSAFE_PATH', `${where} is not a safe relative path`);
  return value;
}

const count = (value, where) => {
  if (!Number.isSafeInteger(value) || value < 0) refuse('MALFORMED_REPORT', `${where} is not a count`);
  return value;
};

/**
 * Parse a GLB container independently of the writer and of the validator.
 * Never throws: a malformed container is a measurement, not a refusal.
 * @param {Uint8Array} bytes
 */
export function parseGlb(bytes) {
  const result = { magic: false, version: null, length: null, jsonChunk: false, binChunks: 0, json: null };
  if (bytes.length < 12) return result;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  result.magic = view.getUint32(0, true) === GLB_MAGIC;
  if (!result.magic) return result;
  result.version = view.getUint32(4, true);
  result.length = view.getUint32(8, true);
  if (result.length !== bytes.length) return result;
  let offset = 12;
  let chunkIndex = 0;
  let ok = true;
  while (offset < bytes.length) {
    if (offset + 8 > bytes.length) {
      ok = false;
      break;
    }
    const length = view.getUint32(offset, true);
    const type = view.getUint32(offset + 4, true);
    const start = offset + 8;
    if (length % 4 !== 0 || start + length > bytes.length) {
      ok = false;
      break;
    }
    if (chunkIndex === 0) {
      if (type !== CHUNK_JSON) {
        ok = false;
        break;
      }
      try {
        result.json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(start, start + length)));
      } catch {
        ok = false;
        break;
      }
    } else if (type === CHUNK_JSON || (type === CHUNK_BIN && chunkIndex !== 1)) {
      ok = false;
      break;
    } else if (type === CHUNK_BIN) result.binChunks += 1;
    chunkIndex += 1;
    offset = start + length;
  }
  result.jsonChunk = ok && result.json !== null && typeof result.json === 'object' && !Array.isArray(result.json);
  if (!result.jsonChunk) result.json = null;
  return result;
}

const isExternal = (uri) => typeof uri === 'string' && !uri.startsWith('data:');

/**
 * What the builder reads from the glTF JSON itself: the major version, the
 * external resource URIs, and draw calls, vertices and triangles. The counts
 * follow the Khronos validator's info definition: one draw call per mesh
 * primitive, over every mesh in the file, whether or not a node instances it.
 * Counts are null when the JSON does not allow a count.
 */
export function gltfSummary(json) {
  const summary = { major: null, externalUris: null, drawCalls: null, vertices: null, triangles: null };
  if (!json) return summary;
  const version = typeof json.asset?.version === 'string' ? /^(\d+)\.\d+$/.exec(json.asset.version) : null;
  summary.major = version ? Number(version[1]) : null;
  const resources = [...(Array.isArray(json.buffers) ? json.buffers : []), ...(Array.isArray(json.images) ? json.images : [])];
  summary.externalUris = resources.filter((r) => isExternal(r?.uri)).length;

  const meshes = Array.isArray(json.meshes) ? json.meshes : [];
  const accessors = Array.isArray(json.accessors) ? json.accessors : [];
  let drawCalls = 0;
  let vertices = 0;
  let triangles = 0;
  for (const mesh of meshes) {
    for (const primitive of Array.isArray(mesh?.primitives) ? mesh.primitives : []) {
      const positions = accessors[primitive?.attributes?.POSITION]?.count;
      const indices = primitive.indices === undefined ? positions : accessors[primitive.indices]?.count;
      if (!Number.isSafeInteger(positions) || !Number.isSafeInteger(indices)) return { ...summary };
      const mode = primitive.mode ?? MODE_TRIANGLES;
      drawCalls += 1;
      vertices += positions;
      if (mode === MODE_TRIANGLES) triangles += Math.floor(indices / 3);
      else if (mode === MODE_TRIANGLE_STRIP || mode === MODE_TRIANGLE_FAN) triangles += Math.max(0, indices - 2);
    }
  }
  return { ...summary, drawCalls, vertices, triangles };
}

/** One measurement; the outcome is computed here, never taken from a report. */
export function measurement(name, quantity, unit, expected, actual, tolerance) {
  const outcome = actual === null || expected === null ? 'unmeasured' : Math.abs(actual - expected) <= tolerance ? 'pass' : 'fail';
  return { name, quantity, unit, expected, actual: expected === null ? null : actual, tolerance, outcome };
}

export function receiptOutcome(measurements) {
  if (measurements.some((m) => m.outcome === 'fail')) return 'failed';
  if (measurements.every((m) => m.outcome === 'unmeasured')) return 'unavailable';
  if (measurements.some((m) => m.outcome === 'unmeasured')) return 'incomplete';
  return 'passed';
}

/** All .glb files under a directory, as sorted fixture-relative paths. */
function glbFiles(root, prefix = '') {
  const out = [];
  for (const entry of readdirSync(join(root, prefix), { withFileTypes: true })) {
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...glbFiles(root, path));
    else if (entry.isFile() && entry.name.endsWith('.glb')) out.push(path);
  }
  return out.sort();
}

function readReport(root) {
  let text;
  try {
    text = readFileSync(join(root, REPORT), 'utf8');
  } catch {
    refuse('MISSING_INPUT', `${REPORT} not found`);
  }
  let report;
  try {
    report = JSON.parse(text);
  } catch {
    refuse('MALFORMED_REPORT', `${REPORT} is not JSON`);
  }
  if (typeof report?.validator !== 'string' || !VERSION.test(report.validator)) refuse('MALFORMED_REPORT', 'validator version');
  if (!Array.isArray(report.results)) refuse('MALFORMED_REPORT', 'results');
  return { report, bytes: Buffer.from(text) };
}

/**
 * `export.gltf-validation` receipts for every GLB in a fixture directory.
 * @param {{ root: string, testedSha: string, measuredAt: string, repository?: string, run?: object | null, environment?: object }} options
 */
export function gltfReceipts(options) {
  const { root, testedSha, measuredAt, repository = 'Scenographist/scenographist', run = null } = options;
  if (typeof testedSha !== 'string' || !SHA40.test(testedSha)) throw new TypeError('testedSha must be 40 lowercase hex');
  if (typeof measuredAt !== 'string') throw new TypeError('measuredAt is required (UTC time)');
  const environment = options.environment ?? { kind: 'software', platform: null, backend: 'node', driver: null };
  const { report, bytes: reportBytes } = readReport(root);
  const oracle = { name: 'gltf-validator', version: report.validator, independent: true };

  const files = glbFiles(root);
  const entries = new Map();
  for (const [i, result] of report.results.entries()) {
    const uri = safePath(result?.uri, `results[${i}].uri`);
    if (entries.has(uri)) refuse('DUPLICATE_FIXTURE', `${uri} reported twice`);
    if (!files.includes(uri)) refuse('UNEXPECTED_FIXTURE', `${uri} is reported but not on disk`);
    if (result.validatorVersion !== report.validator) refuse('MALFORMED_REPORT', `${uri} validated by another validator version`);
    entries.set(uri, result);
  }
  if (files.length === 0) refuse('MISSING_INPUT', 'no GLB files');

  return files.map((path) => {
    safePath(path, 'GLB path');
    const bytes = readFileSync(join(root, path));
    const entry = entries.get(path) ?? null;
    if (entry) {
      if (typeof entry.sha256 !== 'string' || !SHA64.test(entry.sha256)) refuse('REPORT_UNBOUND', `${path} has no sha256 in the report`);
      if (entry.sha256 !== sha256(bytes)) refuse('REPORT_DIGEST_MISMATCH', `the report for ${path} describes other bytes`);
    }
    const glb = parseGlb(bytes);
    const own = gltfSummary(glb.json);
    const issues = entry ? entry.issues : null;
    const info = entry ? entry.info ?? null : null;
    const fromValidator = (value, where) => (value === null || value === undefined ? null : count(value, `${path} ${where}`));
    if (entry && (typeof issues !== 'object' || issues === null)) refuse('MALFORMED_REPORT', `${path} issues`);

    const measurements = [
      measurement('container.magic', 'count', 'count', 1, glb.magic ? 1 : 0, 0),
      measurement('container.version', 'count', 'count', 2, glb.version, 0),
      measurement('container.length', 'data-size', 'B', bytes.length, glb.length, 0),
      measurement('container.json-chunk', 'count', 'count', 1, glb.jsonChunk ? 1 : 0, 0),
      measurement('format.gltf-major', 'count', 'count', 2, own.major, 0),
      measurement('resources.external-uris', 'count', 'count', 0, own.externalUris, 0),
      measurement('validator.errors', 'count', 'count', 0, issues ? count(issues.numErrors, `${path} numErrors`) : null, 0),
      measurement('validator.warnings', 'count', 'count', 0, issues ? count(issues.numWarnings, `${path} numWarnings`) : null, 0),
      measurement('geometry.draw-calls', 'count', 'count', own.drawCalls, info ? fromValidator(info.drawCallCount, 'drawCallCount') : null, 0),
      measurement('geometry.vertices', 'count', 'count', own.vertices, info ? fromValidator(info.totalVertexCount, 'totalVertexCount') : null, 0),
      measurement('geometry.triangles', 'count', 'count', own.triangles, info ? fromValidator(info.totalTriangleCount, 'totalTriangleCount') : null, 0),
    ].sort((a, b) => (a.name < b.name ? -1 : 1));

    const inputs = [
      { role: 'asset', path, size: bytes.length, sha256: sha256(bytes) },
      { role: 'report', path: REPORT, size: reportBytes.length, sha256: sha256(reportBytes) },
    ].sort((a, b) => (a.path < b.path ? -1 : 1));

    return assertValidRecord('domain-receipt', {
      schema: 'sceno.intelligence.domain-receipt/v1',
      repository,
      testedSha,
      run,
      domain: 'export',
      check: GLTF_CHECK,
      measuredAt,
      inputs,
      oracle,
      // The validator is a conformance checker, not a receiving application.
      receiver: null,
      environment,
      measurements,
      outcome: receiptOutcome(measurements),
    });
  });
}

export function receiptFileName(doc) {
  const asset = doc.inputs.find((i) => i.role === 'asset').path.replace(/\.glb$/, '').replaceAll('/', '.');
  return `${doc.check}.${asset}.json`;
}

function ciRun(env) {
  if (env.GITHUB_ACTIONS !== 'true') return null;
  return { id: env.GITHUB_RUN_ID, attempt: Number(env.GITHUB_RUN_ATTEMPT), job: env.GITHUB_JOB };
}

function parseArgs(argv) {
  const args = { positional: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (['--out', '--tested-sha', '--measured-at', '--repository'].includes(arg)) {
      if (i + 1 >= argv.length) throw new TypeError(`${arg} needs a value`);
      args[arg.slice(2)] = argv[++i];
    } else if (arg.startsWith('--')) throw new TypeError(`unknown option ${arg}`);
    else args.positional.push(arg);
  }
  if (args.positional.length !== 1 || !args.out || !args['tested-sha']) throw new TypeError('usage: export-receipts.mjs <fixture-dir> --out <dir> --tested-sha <sha>');
  return args;
}

export function main(argv = process.argv.slice(2), env = process.env) {
  let receipts;
  let args;
  try {
    args = parseArgs(argv);
    receipts = gltfReceipts({
      root: resolve(args.positional[0]),
      testedSha: args['tested-sha'],
      measuredAt: args['measured-at'] ?? new Date().toISOString(),
      repository: args.repository ?? env.GITHUB_REPOSITORY ?? 'Scenographist/scenographist',
      run: ciRun(env),
      environment: { kind: 'software', platform: `${platform()} ${arch()}`, backend: 'node', driver: null },
    });
  } catch (error) {
    if (error instanceof ExportReceiptError || error instanceof TypeError || error?.code === 'INVALID_RECORD') {
      console.error(`export-receipts refused: ${error.message}`);
      for (const problem of error.errors ?? []) console.error(`  ${problem.code} ${problem.path}`);
      return 2;
    }
    throw error;
  }
  mkdirSync(args.out, { recursive: true });
  const summary = { passed: 0, failed: 0, incomplete: 0, unavailable: 0 };
  const written = [];
  for (const doc of receipts) {
    const name = receiptFileName(doc);
    writeFileSync(join(args.out, name), `${JSON.stringify(doc, null, 2)}\n`);
    summary[doc.outcome] += 1;
    written.push({ file: name, outcome: doc.outcome, digest: recordDigest(doc) });
  }
  console.log(JSON.stringify({ receipts: receipts.length, ...summary, written }, null, 2));
  return summary.passed === receipts.length ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) process.exitCode = main();
