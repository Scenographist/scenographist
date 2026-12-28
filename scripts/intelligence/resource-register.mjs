#!/usr/bin/env node
// One record per research resource: where it came from, and what it may be used for (SCENO-INT-33, #613).
//
// Reads the private crosswalk of research-catalogue.py and, once a person has checked something, a reviews file.
// What a source says about its own licence stays a claim. A use is `eligible` only when a named reviewer, who did not
// collect the resource, recorded the exact bytes, the licence text, the access and that use, and nothing has ended it.
// Eligible is not admitted: a signed admission (admission.mjs) decides. Training is never eligible here.
//
// The register holds historical source text, so it stays private. Only counts are printed.
//
//   node scripts/intelligence/resource-register.mjs --crosswalk catalogue.json --out register.json [--reviews reviews.json]
// Exit 0 written; 1 written, and nothing is eligible; 2 nothing written.
import { createHash } from 'node:crypto';
import { closeSync, constants, existsSync, fstatSync, fsyncSync, openSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { canonicalJson, recordDigest } from './schemas.mjs';
import { samePerson } from './sealed-eval.mjs';

export const CROSSWALK_SCHEMA = 'sceno.intelligence.research-crosswalk/v1';
export const REVIEWS_SCHEMA = 'sceno.intelligence.resource-reviews/v1';
export const SCHEMA = 'sceno.intelligence.resource-register/v1';
/** `read`: a person may open it. The others put it to work, and are the uses an admission knows. */
export const USES = Object.freeze(['read', 'retrieval', 'evaluation', 'repair-guidance', 'training']);
export const ACCESS = Object.freeze(['public', 'account', 'purchased', 'private']);
const REPOSITORY = fileURLToPath(new URL('../../', import.meta.url));
const MAX_BYTES = 32 * 1024 * 1024;
const MAX_DAYS = 366;
const matches = (pattern, value) => typeof value === 'string' && pattern.test(value);
const HEX64 = /^[0-9a-f]{64}$/;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const RESOURCE = /^SCENO-CHATGPT2-LOCAL-INTEL-\d{3}$/;
const TEST_FILE = /^(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_][A-Za-z0-9_./-]{0,254}\.test\.(?:ts|tsx|mjs|js)$/;
const RIGHTS_COLUMN = /licen[cs]e|rights|permission|terms/i;

export class RegisterError extends Error {}
const must = (ok, message) => { if (!ok) throw new RegisterError(message); };
const closed = (value, keys) => Boolean(value) && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
const time = (value) => (typeof value === 'string' && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value ? Date.parse(value) : null);
const sum = (value) => createHash('sha256').update(value).digest('hex');

/** The crosswalk, only if it is the one its own digest names. */
export function readCrosswalk(doc) {
  must(doc?.schema === CROSSWALK_SCHEMA && Array.isArray(doc.catalogue) && Array.isArray(doc.records) && doc.sources && Array.isArray(doc.unmatchedResourceIds), 'not a research crosswalk');
  const { digest, ...body } = doc;
  must(digest === sum(canonicalJson(body)), 'the crosswalk was changed after it was written');
  return doc;
}

const REVIEW = ['id', 'reviewer', 'reviewedAt', 'expiresAt', 'contentSha256', 'licence', 'access', 'uses', 'duplicateOf', 'tests', 'revokedAt'];
export function validateReviews(doc, crosswalk) {
  if (!closed(doc, ['schema', 'crosswalk', 'collectedBy', 'reviews']) || doc.schema !== REVIEWS_SCHEMA || !matches(NAME, doc.collectedBy) || !Array.isArray(doc.reviews)) return ['reviews: fields'];
  if (doc.crosswalk !== crosswalk.digest) return ['reviews: they are for another crosswalk'];
  const known = new Set(crosswalk.catalogue.map((entry) => entry.id));
  const out = [];
  const seen = new Set();
  for (const r of doc.reviews) {
    const at = `review of ${matches(RESOURCE, r?.id) ? r.id : 'an unknown resource'}`;
    if (!closed(r, REVIEW)) { out.push(`${at}: fields`); continue; }
    if (!known.has(r.id)) out.push(`${at}: not in the catalogue`);
    if (seen.has(r.id)) out.push(`${at}: reviewed twice`);
    seen.add(r.id);
    if (!matches(NAME, r.reviewer)) out.push(`${at}: reviewer`);
    else if (samePerson(r.reviewer, doc.collectedBy)) out.push(`${at}: whoever collected it cannot review it`);
    const [from, to] = [time(r.reviewedAt), time(r.expiresAt)];
    if (from === null || to === null || to <= from || to - from > MAX_DAYS * 86_400_000) out.push(`${at}: it needs a date and an end within ${MAX_DAYS} days`);
    if (r.revokedAt !== null && time(r.revokedAt) === null) out.push(`${at}: revokedAt`);
    if (r.contentSha256 !== null && !matches(HEX64, r.contentSha256)) out.push(`${at}: contentSha256`);
    if (r.licence !== null && !(closed(r.licence, ['name', 'textSha256']) && typeof r.licence.name === 'string' && r.licence.name.trim() && !/^(unknown|none|unclear|tbd|n\/a)$/i.test(r.licence.name.trim()) && matches(HEX64, r.licence.textSha256))) out.push(`${at}: a licence is its name and the SHA-256 of its text`);
    if (!ACCESS.includes(r.access)) out.push(`${at}: access is one of ${ACCESS.join(', ')}`);
    if (!Array.isArray(r.uses) || new Set(r.uses).size !== r.uses.length || !r.uses.every((use) => USES.includes(use))) out.push(`${at}: uses`);
    if (r.duplicateOf !== null && (!known.has(r.duplicateOf) || r.duplicateOf === r.id)) out.push(`${at}: duplicateOf is another resource of the catalogue`);
    if (!Array.isArray(r.tests) || !r.tests.every((path) => matches(TEST_FILE, path) && existsSync(join(REPOSITORY, path)))) out.push(`${at}: tests are test files of this repository`);
  }
  if (out.length) return out;
  const first = new Map(doc.reviews.map((r) => [r?.id, r?.duplicateOf]));
  for (const [id, of] of first) if (of && first.get(of)) out.push(`review of ${id}: ${of} is itself a duplicate`);
  return out;
}

/** Every web address in one cell, written the way two rows would share it. */
function addresses(cell) {
  const found = [...cell.matchAll(/https?:\/\/[^\s<>"'|]+/gi)].map(([text]) => text);
  for (const [, doi] of cell.matchAll(/\bdoi:\s*(10\.[^\s<>"'|]+)/gi)) found.push(`https://doi.org/${doi}`);
  const whole = cell.trim();
  if (!found.length && /^(?:www\.\S+|[a-z0-9-]+(?:\.[a-z0-9-]+)+\/\S*)$/i.test(whole)) found.push(`https://${whole}`);
  return found.flatMap((text) => {
    let url;
    try { url = new URL(text.replace(/[.,;:)\]}]+$/, '')); } catch { return []; }
    const host = url.hostname.replace(/\.$/, '').replace(/^www\./, '').replace(/^dx\.doi\.org$/, 'doi.org');
    // Letters that need no escape mean the same with one.
    const plain = (part) => part.replace(/%[0-9a-f]{2}/gi, (code) => { const char = String.fromCharCode(parseInt(code.slice(1), 16)); return /[A-Za-z0-9._~-]/.test(char) ? char : code.toUpperCase(); });
    const path = plain(url.pathname).replace(/\/+$/, '');
    const query = plain(url.search.slice(1)).split('&').filter(Boolean).sort().join('&');
    return [`${host}${['', '80', '443'].includes(url.port) ? '' : `:${url.port}`}${host === 'doi.org' ? path.toLowerCase() : path}${query ? `?${query}` : ''}`];
  });
}

/** The register for one crosswalk. `now` decides which reviews have ended. */
export function buildRegister(crosswalkDoc, reviewsDoc = null, now = Date.now()) {
  const crosswalk = readCrosswalk(crosswalkDoc);
  const bad = reviewsDoc ? validateReviews(reviewsDoc, crosswalk) : [];
  must(!bad.length, bad.join('; '));
  const rows = new Map(crosswalk.records.map((row) => [`${row.source}:${row.line}`, row]));
  const reviews = new Map((reviewsDoc?.reviews ?? []).map((r) => [r.id, r]));
  const evidence = new Map();
  for (const row of crosswalk.records) if (row.association === 'source-asserted') evidence.set(row.linkedResourceId, (evidence.get(row.linkedResourceId) ?? 0) + 1);

  // The same address, or the same reviewed bytes, under two IDs.
  const holders = new Map();
  const hold = (key, id) => { if (!holders.has(key)) holders.set(key, new Set()); holders.get(key).add(id); };
  for (const entry of crosswalk.catalogue) {
    for (const at of [entry.original, entry.latest]) {
      const row = rows.get(at);
      // Many resources share the address of one licence, which makes them no copies.
      (row?.cells ?? []).forEach((cell, k) => { if (!RIGHTS_COLUMN.test(crosswalk.sources[row.source].header[k] ?? '')) for (const url of addresses(cell)) hold(`url ${url}`, entry.id); });
    }
    const bytes = reviews.get(entry.id)?.contentSha256;
    if (bytes) hold(`bytes ${bytes}`, entry.id);
  }
  const twins = new Map();
  for (const ids of holders.values()) if (ids.size > 1) for (const id of ids) twins.set(id, new Set([...(twins.get(id) ?? []), ...ids].filter((other) => other !== id)));

  /** Why a review no longer, or does not yet, count. Null for a current one. */
  const endedBy = (review) => (review.revokedAt !== null && Date.parse(review.revokedAt) <= now ? 'review-withdrawn' : Date.parse(review.reviewedAt) > now ? 'review-in-the-future' : Date.parse(review.expiresAt) <= now ? 'review-expired' : null);
  const isCopyOf = (id, original) => { const review = reviews.get(id); return Boolean(review) && review.duplicateOf === original && !endedBy(review); };

  const resources = crosswalk.catalogue.map((entry) => {
    const place = (at) => {
      const row = rows.get(at);
      must(row, `${entry.id}: its source row is missing`);
      const source = crosswalk.sources[row.source];
      return { archiveSha256: source.archiveSha256, memberSha256: source.sha256, member: row.source, line: row.line, rowDigest: row.rowDigest, header: source.header, cells: row.cells };
    };
    const strip = ({ header: _, cells: __, ...rest }) => rest;
    const original = place(entry.original);
    const latest = place(entry.latest);
    const review = reviews.get(entry.id) ?? null;
    const duplicates = [...(twins.get(entry.id) ?? [])].sort();
    const ended = review && endedBy(review);
    // Every twin that was not itself settled as the copy of this one leaves open which of them is meant.
    const open = duplicates.filter((id) => !isCopyOf(id, entry.id));
    const general = [
      ...(!review ? ['not-reviewed'] : ended ? [ended] : []),
      ...(review && !review.contentSha256 ? ['content-not-identified'] : []),
      ...(review?.duplicateOf ? ['a-copy-of-another'] : open.length ? ['duplicate-not-settled'] : []),
    ];
    const uses = Object.fromEntries(USES.map((use) => {
      const reasons = [...general];
      if (review && !review.uses.includes(use)) reasons.push('use-not-granted');
      if (use !== 'read' && review && !review.licence) reasons.push('licence-not-verified');
      if (use === 'training') reasons.push('training-is-held-by-the-owner');
      return [use, { state: reasons.length ? 'denied' : 'eligible', reasons }];
    }));
    return {
      id: entry.id,
      origin: entry.latest === entry.original ? 'original' : 'original, later revised by its source',
      provenance: { original: strip(original), latest: strip(latest), history: entry.history },
      contentSha256: review?.contentSha256 ?? null,
      licence: { claims: [original, latest].flatMap((row, i) => (i && entry.latest === entry.original ? [] : row.header.map((column, k) => ({ column, text: row.cells[k] ?? '', member: row.member })).filter((x) => RIGHTS_COLUMN.test(x.column) && x.text))), verified: review?.licence ?? null },
      access: review?.access ?? 'unknown',
      duplicates: { of: review?.duplicateOf ?? null, sameSource: duplicates },
      verification: { state: ended ?? (review ? 'reviewed' : 'unreviewed'), reviewer: review?.reviewer ?? null, reviewedAt: review?.reviewedAt ?? null },
      testCoverage: { evidenceRows: evidence.get(entry.id) ?? 0, tests: review?.tests ?? [] },
      uses,
      retention: { until: review?.expiresAt ?? null, revokedAt: review?.revokedAt ?? null, endsWhen: ['the review expires or is withdrawn', 'the bytes differ from the reviewed ones', 'a newer crosswalk replaces this one'] },
    };
  });
  const eligible = (use) => resources.filter((r) => r.uses[use].state === 'eligible').length;
  const body = {
    schema: SCHEMA, crosswalk: crosswalk.digest, reviews: reviewsDoc ? recordDigest(reviewsDoc) : null, at: new Date(now).toISOString(),
    resources,
    // Named by a source, but no original row was ever supplied. They are asked for, never filled in.
    missingOriginals: crosswalk.unmatchedResourceIds,
    unresolvedEvidence: crosswalk.records.filter((row) => row.association === 'unresolved' || row.association === 'conflicting').map((row) => ({ source: row.source, line: row.line, rowDigest: row.rowDigest, association: row.association, candidates: row.associationCandidates })),
    counts: {
      resources: resources.length, revised: resources.filter((r) => r.origin !== 'original').length, reviewed: resources.filter((r) => r.verification.state === 'reviewed').length,
      withLicenceClaim: resources.filter((r) => r.licence.claims.length).length, licenceVerified: resources.filter((r) => r.licence.verified && r.verification.state === 'reviewed').length,
      sharingASource: resources.filter((r) => r.duplicates.sameSource.length).length, withEvidence: resources.filter((r) => r.testCoverage.evidenceRows).length, withTests: resources.filter((r) => r.testCoverage.tests.length).length,
      eligible: Object.fromEntries(USES.map((use) => [use, eligible(use)])), admitted: 0,
      missingOriginals: crosswalk.unmatchedResourceIds.length, unresolvedEvidence: crosswalk.records.filter((row) => row.association === 'unresolved').length, conflictingEvidence: crosswalk.records.filter((row) => row.association === 'conflicting').length,
    },
  };
  return { ...body, digest: recordDigest(body) };
}

function readPrivate(path) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const { size } = fstatSync(fd);
    must(fstatSync(fd).isFile() && size <= MAX_BYTES, 'an input is not a file of at most 32 MiB');
    return JSON.parse(readFileSync(fd, 'utf8'));
  } finally { closeSync(fd); }
}

export function main(argv, now = Date.now()) {
  const known = ['--crosswalk', '--reviews', '--out'];
  const option = (name) => { const at = argv.indexOf(name); return at < 0 ? null : argv[at + 1]; };
  try {
    must(argv.length % 2 === 0 && argv.every((arg, i) => i % 2 || known.includes(arg)) && option('--crosswalk') && option('--out'), 'usage: --crosswalk <file> --out <new file> [--reviews <file>]');
    const register = buildRegister(readPrivate(option('--crosswalk')), option('--reviews') ? readPrivate(option('--reviews')) : null, now);
    const out = join(realpathSync(dirname(resolve(option('--out')))), basename(option('--out')));
    // Any working copy will do harm, not only this one: another worktree could commit the file.
    for (let at = dirname(out); ; at = dirname(at)) { must(!existsSync(join(at, '.git')), 'the register holds private source text: choose a place outside every repository'); if (dirname(at) === at) break; }
    const fd = openSync(out, 'wx', 0o600);
    try { writeFileSync(fd, `${canonicalJson(register)}\n`); fsyncSync(fd); } finally { closeSync(fd); }
    console.log(JSON.stringify({ schema: SCHEMA, counts: register.counts }));
    return Object.values(register.counts.eligible).some(Boolean) ? 0 : 1;
  } catch (error) {
    // Paths and source text stay out of the message.
    console.error(`register refused: ${error instanceof RegisterError ? error.message : error?.code === 'EEXIST' ? 'the output already exists' : 'an input or the output place cannot be used'}`);
    return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main(process.argv.slice(2));
