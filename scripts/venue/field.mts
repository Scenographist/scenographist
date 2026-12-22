import { randomUUID } from 'node:crypto';
import { link, lstat, mkdir, open, readFile, realpath, unlink } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { sha256Hex } from '../../shared/export/take-publication';
import { fieldId, findingAcknowledgement, findingRecord, pinPendingFinding, syncFinding, type FindingSync } from '../../shared/venue/operations';
import { restoreTour } from '../../shared/venue/custody';

async function bounded(path: string, max: number): Promise<Buffer> {
  const stat = await lstat(path);
  if (!stat.isFile() || stat.size > max) throw new Error('Local file is not a regular file within its size limit');
  const bytes = await readFile(path);
  if (bytes.byteLength > max) throw new Error('Local file exceeded its size limit');
  return bytes;
}

const maxEntry = 29 * 1024 * 1024;
const jsonFile = async (path: string, max: number): Promise<unknown> => JSON.parse((await bounded(path, max)).toString('utf8'));

async function syncFolder(directory: string) {
  const folder = await open(directory, 'r');
  try { await folder.sync(); }
  finally { await folder.close(); }
}

async function storeOnce(path: string, bytes: Buffer) {
  const directory = dirname(path);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const temporary = join(directory, `.${randomUUID()}.tmp`);
  const file = await open(temporary, 'wx', 0o600);
  try {
    try {
      await file.writeFile(bytes);
      await file.sync();
    } finally { await file.close(); }
    try { await link(temporary, path); }
    catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      if (!(await bounded(path, maxEntry)).equals(bytes)) throw new Error('Local field record already exists with different bytes');
    }
    await syncFolder(directory);
  } finally { await unlink(temporary); }
}

function names(root: string, rawProjectId: string, rawFindingId: string) {
  const projectId = fieldId.parse(rawProjectId);
  const findingId = fieldId.parse(rawFindingId);
  const base = join(root, projectId, findingId);
  return { projectId, findingId, pending: `${base}.finding.json`, receipt: `${base}.receipt.json` };
}

/** Save the record and the photo as one immutable local write, before reconnecting. */
export async function saveLocalFinding(root: string, metadata: unknown, bytes: Uint8Array) {
  const { finding, payloadSha256 } = await pinPendingFinding({ finding: findingRecord.parse(metadata), bytes });
  const path = names(root, finding.source.projectId, finding.id);
  await storeOnce(path.pending, Buffer.from(JSON.stringify({ finding, photo: Buffer.from(bytes).toString('base64') })));
  return { id: finding.id, payloadSha256 };
}

export async function sendLocalFinding(root: string, projectId: string, findingId: string, port: FindingSync) {
  const path = names(root, projectId, findingId);
  const raw = await jsonFile(path.pending, maxEntry) as { finding: unknown; photo: string };
  if (typeof raw.photo !== 'string') throw new Error('Missing local photograph');
  const entry = await pinPendingFinding({ finding: findingRecord.parse(raw.finding), bytes: Buffer.from(raw.photo, 'base64') });
  if (entry.finding.id !== path.findingId || entry.finding.source.projectId !== path.projectId) throw new Error('Local finding scope differs');
  const previous = await jsonFile(path.receipt, 1024).catch(err => {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  });
  if (previous) {
    const ack = findingAcknowledgement.parse(previous);
    if (ack.id !== findingId || ack.payloadSha256 !== entry.payloadSha256) throw new Error('Recorded acknowledgement differs');
    return { status: 'recorded' as const, ack };
  }
  const result = await syncFinding(entry, port);
  if (result.status === 'recorded') await storeOnce(path.receipt, Buffer.from(JSON.stringify(result.ack)));
  return result;
}

async function restoreLocal(inventoryPath: string, expectedDigest: string, directory: string) {
  const inventory = await jsonFile(inventoryPath, 6 * 1024 * 1024);
  // Validate structure and the out-of-band identity before opening any listed path.
  const input = await restoreTour(inventory, expectedDigest, new Map());
  const root = await realpath(directory);
  const files = new Map<string, Uint8Array>();
  const wrongSize = new Set<string>();
  let total = 0;
  for (const item of input.inventory.items) {
    const path = resolve(root, item.path);
    try {
      const actual = await realpath(path);
      if (!actual.startsWith(root + sep) || actual !== path) throw new Error('Inventory path may not traverse a symbolic link');
      const stat = await lstat(actual);
      if (stat.size !== item.bytes) { wrongSize.add(item.id); continue; }
      total += stat.size;
      if (total > 512 * 1024 * 1024) throw new Error('Local restore exceeded its 512 MiB read limit');
      files.set(item.path, await bounded(actual, item.bytes));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
  }
  const result = await restoreTour(inventory, expectedDigest, files);
  return { source: result.inventory.source, ready: result.ready, rows: result.rows.map(row => wrongSize.has(row.id)
    ? { ...row, reasons: row.reasons.map(reason => reason === 'missing file' ? 'file size differs' : reason) } : row) };
}

async function run(args: string[]) {
  const [action, a, b, c] = args;
  if (args.length !== 4) throw new Error('Usage: field.mts save <private-outbox> <finding.json> <photo> | restore <inventory.json> <digest> <media-dir>');
  if (action === 'save') {
    const metadata = findingRecord.parse(await jsonFile(b, 64 * 1024));
    const bytes = await bounded(c, metadata.photo.size);
    if (metadata.photo.sha256 !== await sha256Hex(bytes)) throw new Error('Photograph digest differs');
    await mkdir(a, { recursive: true, mode: 0o700 });
    if (((await lstat(a)).mode & 0o077) !== 0) throw new Error('Outbox must be private');
    return saveLocalFinding(a, metadata, bytes);
  }
  if (action === 'restore') {
    const result = await restoreLocal(a, b, c);
    if (!result.ready) process.exitCode = 2;
    return result;
  }
  throw new Error('Unknown field command');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { console.log(JSON.stringify(await run(process.argv.slice(2)), null, 2)); }
  catch { console.error('Field operation refused. Review the local inputs and file permissions.'); process.exitCode = 1; }
}
