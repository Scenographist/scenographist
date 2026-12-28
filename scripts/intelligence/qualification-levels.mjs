#!/usr/bin/env node
// Which of the levels L0-L5 are met (SCENO-INT-33, #613).
//
// docs/intelligence/qualification-levels.json lists every requirement of the owner's thresholds, one row each. A row
// is met only by an accepted receipt from real work, measured at the exact commit, by one party and reviewed by
// another. Made-up data never counts. A row whose threshold leaves something open cannot be met until the owner
// answers it, and a level needs every level before it. Such a row carries a proposal, which never counts as an answer. `answer`
// says what settled a question, and where the owner or the specification says it. The measure must then hold any number.
//
//   node scripts/intelligence/qualification-levels.mjs [--commit <sha> --receipts receipts.json --accepted digests.json]
//   node scripts/intelligence/qualification-levels.mjs --register     the text of docs/intelligence/programme-register.md
//   node scripts/intelligence/qualification-levels.mjs --manifest     the text of docs/intelligence/acceptance-manifest.json
// Exit 0 when every level is met, 1 when not, 2 for unusable input.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { recordDigest } from './schemas.mjs';

export const SCHEMA = 'sceno.intelligence.qualification-levels/v1';
export const RECEIPT_SCHEMA = 'sceno.intelligence.qualification-receipt/v1';
const HEX64 = /^[0-9a-f]{64}$/;
const SHA = /^[0-9a-f]{40}$/;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const LEVELS = ['L0', 'L1', 'L2', 'L3', 'L4', 'L5'];
/** none, partly and implemented are the author's own word; tested means that another session exercised it on made-up data. */
const STATES = ['none', 'partly', 'implemented', 'tested'];
const PROPOSAL = ['definition', 'threshold', 'rationale', 'test'];
const ANSWER = ['text', 'source'];
const MEASURES = { ratio: ['kind', 'metric', 'min', 'minTrials'], count: ['kind', 'metric', 'min'], none: ['kind', 'metric', 'minTrials'], done: ['kind', 'metric'] };

const closed = (value, keys) => Boolean(value) && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
const texts = (value) => Array.isArray(value) && value.every((text) => typeof text === 'string' && text);
const whole = (value, least = 0) => Number.isSafeInteger(value) && value >= least;

export function validateLevels(doc) {
  if (!closed(doc, ['schema', 'thresholds', 'levels']) || doc.schema !== SCHEMA || !closed(doc.thresholds, ['setBy', 'on', 'recordedIn', 'specificationRead', 'sectionTenQuotedByOwner'])) return ['fields or schema'];
  if (!Array.isArray(doc.levels) || doc.levels.map((level) => level?.id).join() !== LEVELS.join()) return ['levels: L0 to L5 in order'];
  const out = [];
  const seen = new Set();
  doc.levels.forEach((level, i) => {
    if (!closed(level, ['id', 'after', 'requirements']) || !Array.isArray(level.requirements) || !level.requirements.length) return out.push(`${level.id}: fields`);
    if (level.after?.join() !== LEVELS.slice(Math.max(0, i - 1), i).join()) out.push(`${level.id}: it must follow the level before it`);
    for (const row of level.requirements) {
      const m = row?.measure;
      if (!closed(row, ['id', 'text', 'measure', 'software', 'blockedBy', 'openQuestions', 'proposal', 'answer', 'softwareState', 'external']) || !row.id.startsWith(`${level.id}-`) || seen.has(row.id) || !row.text || ![row.software, row.blockedBy, row.openQuestions].every(texts)) { out.push(`${row?.id}: fields`); continue; }
      seen.add(row.id);
      if (!Object.hasOwn(MEASURES, m?.kind) || !closed(m, MEASURES[m.kind]) || !m.metric ||
        (m.kind === 'ratio' && m.min !== null && !(m.min >= 0.0001 && m.min <= 1 && Number.isInteger(Number((m.min * 10_000).toFixed(6))))) || (m.kind === 'count' && !whole(m.min, 1)) ||
        ('minTrials' in m && m.minTrials !== null && !whole(m.minTrials, 1))) out.push(`${row.id}: measure`);
      else if (!STATES.includes(row.softwareState) || !(row.external === null || (typeof row.external === 'string' && row.external))) out.push(`${row.id}: state`);
      else if (row.openQuestions.length ? !closed(row.proposal, PROPOSAL) || !texts(Object.values(row.proposal)) : row.proposal !== null) out.push(`${row.id}: a proposal belongs to an open question, and is complete`);
      else if (row.answer !== null && (row.openQuestions.length || !closed(row.answer, ANSWER) || !texts(Object.values(row.answer)))) out.push(`${row.id}: an answer settles the question, and names its source`);
      // A null trial count is an open question, unless the share is of a whole list (`minTrials: 1`).
      else if ([m.min, m.minTrials].includes(null) && !row.openQuestions.length) out.push(`${row.id}: an open threshold needs its question`);
    }
  });
  return out;
}

function receiptProblem(receipt, row, { commit, isAccepted, now }) {
  if (!closed(receipt, ['schema', 'requirement', 'commit', 'evidence', 'measured', 'artifact', 'producer', 'reviewer', 'reviewedAt', 'expiresAt'])) return 'fields';
  if (receipt.schema !== RECEIPT_SCHEMA || !HEX64.test(receipt.artifact) || ![receipt.producer, receipt.reviewer].every((name) => typeof name === 'string' && NAME.test(name))) return 'fields';
  if (receipt.evidence !== 'real') return 'made-up data never counts';
  if (receipt.commit !== commit) return 'measured at another commit';
  if (receipt.producer.toLowerCase() === receipt.reviewer.toLowerCase()) return 'the producer reviewed it';
  const [from, to] = [receipt.reviewedAt, receipt.expiresAt].map(Date.parse);
  if (!(from <= now && now < to)) return 'not reviewed yet, or expired';
  const v = receipt.measured;
  const m = row.measure;
  if (m.kind === 'done' ? !closed(v, ['done']) || v.done !== true : !closed(v, ['passed', 'of']) || !whole(v.passed) || !whole(v.of, 1) || v.passed > v.of) return 'measured value';
  let accepted = false;
  try { accepted = isAccepted(recordDigest(receipt)) === true; } catch { /* unreadable is not accepted */ }
  if (!accepted) return 'not accepted';
  if (m.kind === 'done') return null;
  if (m.minTrials && v.of < m.minTrials) return `needs ${m.minTrials} trials, has ${v.of}`;
  // `count`: passed is the number that qualify. `none`: passed is the trials without the event, so all must pass.
  if (m.kind === 'count') return v.passed >= m.min ? null : `needs ${m.min}, has ${v.passed}`;
  if (m.kind === 'none') return v.passed === v.of ? null : `${v.of - v.passed} found`;
  // Integers, so that 17 of 20 is exactly 85%.
  return v.passed * 10_000 >= Math.round(m.min * 10_000) * v.of ? null : `needs ${m.min * 100}%, has ${v.passed} of ${v.of}`;
}

/** Every requirement and level. `isAccepted` is (receipt digest) => boolean, from the owner's own channel. A failed receipt is not hidden by another that passed. */
export function assess(doc, { commit = null, receipts = [], isAccepted = () => false, now = Date.now() } = {}) {
  const bad = validateLevels(doc);
  if (bad.length) throw new Error(`invalid levels: ${bad.join('; ')}`);
  if (receipts.length && !SHA.test(commit ?? '')) throw new Error('receipts need the exact commit');
  const known = new Set(doc.levels.flatMap((level) => level.requirements.map((row) => row.id)));
  const strange = receipts.filter((receipt) => !known.has(receipt?.requirement));
  if (strange.length) throw new Error('a receipt names no requirement');
  const met = new Set();
  return doc.levels.map((level) => {
    const requirements = level.requirements.map((row) => {
      const reasons = row.openQuestions.map((question) => `open question: ${question}`);
      const own = receipts.filter((receipt) => receipt.requirement === row.id);
      if (!own.length) reasons.push('no receipt');
      for (const receipt of own) { const problem = receiptProblem(receipt, row, { commit, isAccepted, now }); if (problem) reasons.push(`receipt: ${problem}`); }
      return { id: row.id, met: !reasons.length, reasons };
    });
    const before = level.after.filter((id) => !met.has(id));
    const ok = !before.length && requirements.every((row) => row.met);
    if (ok) met.add(level.id);
    return { id: level.id, met: ok, waitsFor: before, requirements };
  });
}

/** The programme register, as Markdown. `docs/intelligence/programme-register.md` is this text. */
export function register(doc) {
  const levels = assess(doc);
  const rows = doc.levels.flatMap((level) => level.requirements);
  const met = new Map(levels.flatMap((level) => level.requirements).map((row) => [row.id, row.met]));
  const open = rows.filter((row) => row.openQuestions.length);
  const have = (row) => ({ none: ['No', 'No'], partly: ['Partly', 'No'], implemented: ['Yes', 'No'], tested: ['Yes', 'Yes'] })[row.softwareState];
  const count = (state) => rows.filter((row) => row.softwareState === state).length;
  return [
    '# Programme register, L0 to L5', '',
    'Written by `node scripts/intelligence/qualification-levels.mjs --register` from [qualification-levels.json](qualification-levels.json). Change that file, not this one.', '',
    `**No level is met.** Of ${rows.length} requirements, ${rows.filter((row) => met.get(row.id)).length} are met, ${open.length} need an owner decision and ${rows.filter((row) => row.external).length} wait for something outside this repository. No approved real model has been run, so nothing here is evidence of any agent's ability.`, '',
    `The software for ${count('implemented') + count('tested')} of them exists. A session other than its author has tested ${count('tested')} of those, on made-up data or on this repository. That is not independent qualification.`, '',
    '| Requirement of section 10 | Implemented | Independently software-tested | Tested with an approved real model | Independently qualified | Owner decision | Waits for |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...rows.map((row) => `| **${row.id}** ${row.text} | ${have(row).join(' | ')} | No | ${met.get(row.id) ? 'Yes' : 'No'} | ${row.openQuestions.length ? 'Needed' : '–'} | ${row.external ?? '–'} |`), '',
    '## Settled from what the owner has said', '',
    'Change these in the JSON file if they are not what was meant.', '',
    ...rows.filter((row) => row.answer).map((row) => `- **${row.id}**: ${row.answer.text} ${row.answer.source}`), '',
    '## Decisions for the owner', '',
    '**These are proposals, not requirements.** Section 10 of the specification states the requirements above. It does not state the definitions and numbers below, and the check treats each row as unmet until the owner approves an answer.', '',
    ...open.flatMap((row) => [`### ${row.id}: ${row.text}`, '', `**Question:** ${row.openQuestions.join(' ')}`, '', `- **Definition:** ${row.proposal.definition}`, `- **Recommended threshold:** ${row.proposal.threshold}`, `- **Why:** ${row.proposal.rationale}`, `- **How to test it:** ${row.proposal.test}`, '']),
  ].join('\n');
}

export const MANIFEST_SCHEMA = 'sceno.intelligence.acceptance-manifest/v1';
/** What a row is besides a rate. Each ID must exist, so a renamed row is noticed. */
const REVIEW_ROWS = ['L0-restore', 'L2-tasks', 'L2-review', 'L3-approval', 'L5-repairs'];
const SECURITY_ROWS = ['L0-rights', 'L1-stale', 'L2-gates', 'L2-checks', 'L3-security', 'L3-authority', 'L4-unauthorized', 'L5-recovery'];
const BASELINE_ROWS = ['L3-baselines'];

/** What each level asks for and how it stands without any receipt, as one closed record. `null` means that nobody has set it, not zero. */
export function acceptanceManifest(doc) {
  const levels = assess(doc);
  const rows = doc.levels.flatMap((level) => level.requirements);
  const lost = [...REVIEW_ROWS, ...SECURITY_ROWS, ...BASELINE_ROWS].filter((id) => !rows.some((row) => row.id === id));
  if (lost.length) throw new Error(`no such requirement: ${lost.join(', ')}`);
  const among = (level, ids) => level.requirements.filter((row) => ids.includes(row.id)).map((row) => row.id);
  const body = {
    schema: MANIFEST_SCHEMA, from: recordDigest(doc), thresholds: doc.thresholds,
    // The same for every level: assess() refuses a receipt without them.
    evidence: { kind: 'real', commit: 'exact', artifact: 'sha256', producerIsReviewer: false, expires: true, acceptedBy: 'owner', receipt: RECEIPT_SCHEMA },
    levels: doc.levels.map((level, i) => ({
      id: level.id, dependsOn: level.after,
      requirements: level.requirements.map((row, k) => ({
        id: row.id, text: row.text, kind: row.measure.kind, metric: row.measure.metric,
        requiredRate: row.measure.kind === 'ratio' ? row.measure.min : row.measure.kind === 'none' ? 1 : null,
        requiredCount: row.measure.kind === 'count' ? row.measure.min : null,
        minimumTrials: row.measure.minTrials ?? null,
        software: row.software, softwareState: row.softwareState,
        result: { met: levels[i].requirements[k].met, receipts: 0 },
        blockers: [...row.blockedBy, ...(row.external ? [`waits for: ${row.external}`] : [])], ownerQuestions: row.openQuestions,
      })),
      independentReview: among(level, REVIEW_ROWS), securityGates: among(level, SECURITY_ROWS),
      performanceBaseline: among(level, BASELINE_ROWS)[0] ?? null,
      result: { met: levels[i].met, requirementsMet: levels[i].requirements.filter((row) => row.met).length, of: level.requirements.length },
    })),
  };
  return { ...body, digest: recordDigest(body) };
}

export function main(argv) {
  const option = (name) => { const at = argv.indexOf(`--${name}`); return at < 0 ? undefined : argv[at + 1]; };
  const json = (path) => JSON.parse(readFileSync(path, 'utf8'));
  try {
    const doc = json(new URL('../../docs/intelligence/qualification-levels.json', import.meta.url));
    if (argv.includes('--register')) { process.stdout.write(register(doc)); return 0; }
    if (argv.includes('--manifest')) { process.stdout.write(`${JSON.stringify(acceptanceManifest(doc), null, 1)}\n`); return 0; }
    const accepted = new Set(option('accepted') ? json(option('accepted')) : []);
    const levels = assess(doc, { commit: option('commit'), receipts: option('receipts') ? json(option('receipts')) : [], isAccepted: (digest) => accepted.has(digest) });
    for (const level of levels) {
      console.log(`${level.id} ${level.met ? 'met' : 'NOT met'} (${level.requirements.filter((row) => row.met).length} of ${level.requirements.length} requirements)`);
      const rows = new Map(doc.levels.find((l) => l.id === level.id).requirements.map((row) => [row.id, row]));
      for (const row of level.requirements.filter((r) => !r.met)) console.log(`  ${row.id}: ${[...row.reasons, ...rows.get(row.id).blockedBy].join('; ')}`);
    }
    return levels.every((level) => level.met) ? 0 : 1;
  } catch (error) {
    console.error(error.message);
    return 2;
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main(process.argv.slice(2));
