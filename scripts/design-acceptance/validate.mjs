import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { requirements } from './requirements.mjs';

// Validate a local, private inventory, never publish its input or reflected values.
// This checks coverage and recorded native frames, not visual fidelity or device behaviour.
export function validateInventory(input) {
  const required = requirements();
  if (!input || input.version !== 1 || !Array.isArray(input.boards)) return { valid: false, required: required.length, present: 0, problems: [{ code: 'invalid-inventory' }] };
  const expected = new Map(required.map(row => [row.key, row]));
  const seen = new Set(), nativeIds = new Set(), problems = [];
  for (const board of input.boards) {
    const row = board && expected.get(board.key);
    if (!row) { problems.push({ code: 'unknown-board' }); continue; }
    const problem = code => problems.push({ key: row.key, code });
    if (seen.has(row.key)) problem('duplicate-board');
    seen.add(row.key);
    if (typeof board.nativeId !== 'string' || !board.nativeId.trim()) problem('missing-native-id');
    else if (nativeIds.has(board.nativeId)) problem('reused-native-id');
    else nativeIds.add(board.nativeId);
    let url;
    try { url = new URL(board.privateUrl); } catch { /* Never include invalid input in diagnostics. */ }
    const nativeLink = url?.hash.match(/^#(?:artboard|play)-(.+)$/);
    if (!url || url.protocol !== 'https:' || url.hostname !== 'claude.ai' || nativeLink?.[1] !== board.nativeId) problem('invalid-private-link');
    if (board.width !== row.width || board.height !== row.height) problem('wrong-native-frame');
    if (!['editor-properties', 'native-export'].includes(board.frameObservedVia)) problem('unverified-native-frame');
    if (board.visibility !== 'only-you') problem('private-setting-unverified');
    if (!Array.isArray(board.checks) || row.checks.some(id => !board.checks.includes(id))) problem('missing-check-mapping');
    if (row.checks.includes('device') && board.physicalEvidence !== 'not-run' && board.physicalEvidence !== 'recorded-separately') problem('device-status-missing');
  }
  for (const row of required) if (!seen.has(row.key)) problems.push({ key: row.key, code: 'missing-board' });
  return { valid: problems.length === 0, required: required.length, present: seen.size, problems };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let result;
  try { result = validateInventory(JSON.parse(await readFile(process.argv[2], 'utf8'))); }
  catch { result = { valid: false, problems: [{ code: 'unreadable-inventory' }] }; }
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  process.exitCode = result.valid ? 0 : 1;
}
