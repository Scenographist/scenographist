// Replay check for the domain receipts (#592, #619, #620).
//
// The closed validators check that a receipt is well formed and consistent
// with itself. That is not enough to use it as evidence: a receipt with one
// invented case that agrees with itself is also well formed. This check
// rebuilds the receipt from the checked-out source and compares everything:
// the complete list of cases, inputs, expected and actual values, file
// digests, findings and not-run areas. The revision must be the one the caller
// already trusts, and it must be a clean checkout.
//
// A match proves the receipt describes this source. It does not prove who
// produced the file: signing belongs to the ingestion work (#584, #586).
const HEX40 = /^[0-9a-f]{40}$/;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
/** Math.sin and friends may differ in the last bits between machines; integers and text may not. */
const close = (a, b) => a === b || (typeof a === 'number' && typeof b === 'number' && Number.isFinite(a) && Number.isFinite(b) &&
  !(Number.isInteger(a) && Number.isInteger(b)) && Math.abs(a - b) <= 1e-12 * Math.max(1, Math.abs(a), Math.abs(b)));

/**
 * @param {any} doc the receipt under test
 * @param {any} fresh the same receipt rebuilt from the trusted checkout
 * @param {string} revision the commit the caller trusts
 */
export function compareReplay(doc, fresh, revision) {
  const problems = [];
  const p = (code, where) => problems.push({ code, where });
  if (!HEX40.test(revision ?? '')) return p('untrusted-revision', 'caller'), problems;
  if (doc?.revision !== revision) p('revision-mismatch', 'revision');
  if (!Array.isArray(doc?.dirtyFiles) || doc.dirtyFiles.length) p('dirty-evidence', 'dirtyFiles');
  if (fresh.dirtyFiles.length) p('dirty-checkout', fresh.dirtyFiles.join(','));
  for (const k of Object.keys(fresh))
    if (!['revision', 'dirtyFiles', 'measurements'].includes(k) && !same(doc?.[k], fresh[k])) p('replay-mismatch', k);

  const got = new Map((Array.isArray(doc?.measurements) ? doc.measurements : []).map((m) => [m?.id, m]));
  if (got.size !== (doc?.measurements?.length ?? 0)) p('duplicate-case', 'measurements');
  for (const want of fresh.measurements) {
    const m = got.get(want.id);
    if (!m) { p('missing-case', want.id); continue; }
    got.delete(want.id);
    for (const k of Object.keys(want)) {
      const ok = k === 'expected' || k === 'actual' ? close(m[k], want[k]) : same(m[k], want[k]);
      if (!ok) p('case-mismatch', `${want.id}.${k}`);
    }
  }
  for (const id of got.keys()) p('unknown-case', String(id));
  return problems;
}
