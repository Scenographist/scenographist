// Which standing approvals no longer verify (SCENO-INT-35 #615).
//
// Every offline consumer verifies a decision again on each use, so a revoked
// reviewer key withdraws its approvals at once (admission.mjs). The Worker checks
// a signature only when the decision arrives: admission_rights_current goes on
// saying "granted". This lists what is affected on both sides. Read-only: it
// signs, revokes and sends nothing. See docs/intelligence/admission-recheck.md.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { checkRegistry, effectiveRights, FileStore, verifyAdmission } from './admission.mjs';

const PURPOSES = ['retrieval', 'evaluation', 'repair-guidance'];
const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * `state` is what an admission store's read() returns, `publicKeys` the current
 * registry, and `serverRows` the rows of admission_rights_current when they were
 * exported, otherwise null.
 */
export function recheck(state, publicKeys, serverRows = null) {
  checkRegistry(publicKeys);
  const report = { checked: 0, valid: 0, withdrawn: [], damaged: [], server: serverRows && [] };
  const rights = new Map();
  for (const [id, doc] of Object.entries(state.records)) {
    report.checked++;
    const verdict = doc?.id === id ? verifyAdmission(doc, publicKeys) : { ok: false, code: 'invalid-record' };
    rights.set(id, effectiveRights(verdict.ok ? doc : null));
    if (verdict.ok) report.valid++;
    else if (verdict.code === 'revoked-key' || verdict.code === 'unknown-key') {
      // Only an approval gave anyone a right that is now gone.
      if (doc.state === 'approved') report.withdrawn.push({ id, kind: doc.subject.kind, keyId: doc.signature.keyId, code: verdict.code });
    } else report.damaged.push({ id, code: verdict.code });
  }
  for (const row of serverRows ?? []) {
    const allowed = rights.get(row.admission_id);
    const extra = PURPOSES.filter((p) => row[p.replace('-', '_')] === 'granted' && allowed?.[p] !== 'granted');
    if (extra.length) report.server.push({ id: row.admission_id, purposes: extra, code: allowed ? 'no-longer-granted' : 'not-in-store' });
  }
  for (const list of [report.withdrawn, report.damaged, report.server ?? []]) list.sort(byId);
  return { ...report, ok: !report.withdrawn.length && !report.damaged.length && !report.server?.length };
}

/** The rows in `wrangler d1 execute --json` output, or a plain array of rows. */
export function serverRows(doc) {
  const rows = Array.isArray(doc) && doc.length === 1 && Array.isArray(doc[0]?.results) ? doc[0].results : doc;
  const columns = ['retrieval', 'evaluation', 'repair_guidance'];
  if (!Array.isArray(rows) || !rows.every((r) => typeof r?.admission_id === 'string' && columns.every((c) => ['granted', 'denied'].includes(r[c])))) throw new TypeError('not an export of admission_rights_current');
  return rows;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [store, registry, server, ...rest] = process.argv.slice(2);
  const json = (path) => JSON.parse(readFileSync(resolve(path), 'utf8'));
  try {
    if (!store || !registry || rest.length) throw new TypeError('usage: admission-recheck.mjs <store.json> <public-keys.json> [server-rows.json]');
    readFileSync(resolve(store)); // FileStore reads a missing file as an empty store
    const report = recheck(new FileStore(resolve(store)).read(), json(registry), server ? serverRows(json(server)) : null);
    console.log(JSON.stringify(report, null, 2));
    process.exitCode = report.ok ? 0 : 1;
  } catch (error) {
    console.error(`admission-recheck: ${error.message}`);
    process.exitCode = 2;
  }
}
