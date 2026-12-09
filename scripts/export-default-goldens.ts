/** Run against the recorded main checkout, never regenerate from a changed
 * writer to make CI pass. TZ=UTC; no network, credentials or provider needed. */
import { mock } from 'node:test';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { defaultExportFiles, FIXED_DATE } from '../worker/test/fixtures/export-defaults';
const output = process.argv[2];
if (!output) throw new Error('Usage: TZ=UTC node --import tsx scripts/export-default-goldens.ts OUTPUT_JSON');
const sourceRevision = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
if (sourceRevision !== 'dcd087ef4e380bd20017e3cbf2245442db17433e')
  throw new Error('Generate only from the recorded unchanged main checkout');
mock.timers.enable({ apis: ['Date'], now: Date.parse(FIXED_DATE) });
try {
  const files = await defaultExportFiles();
  const hashes = Object.fromEntries(Object.entries(files).map(([path, bytes]) => [path, { bytes: bytes.byteLength, sha256: createHash('sha256').update(bytes).digest('hex') }]));
  await writeFile(output, JSON.stringify({ sourceRevision, fixedDate: FIXED_DATE, clockPolicy: 'UTC Date frozen; deterministic MVR UUIDs. Production PDF/MVR timestamps are not claimed identical across separate wall-clock runs.', files: hashes }, null, 2) + '\n');
} finally { mock.timers.reset(); }
