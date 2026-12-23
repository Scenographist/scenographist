// Verified memory and learning loop (SCENO-INT-32, #612).
//
// The loop turns verified repairs into knowledge generations and decides,
// on fresh tasks only, whether a new generation may replace the active one.
// It never trains or changes model weights: a generation is a list of
// content-addressed knowledge entries, and any record that carries a
// training or weights field is refused.
//
//   admitRepair       an independent reviewer admits a verified repair as
//                     knowledge. A rejected approach becomes negative
//                     knowledge, never positive. Self-approval, missing
//                     reproduction and inconsistent evidence are refused.
//   consolidate       deduplicates entries, checks each id against its
//                     content and holds back contradictions.
//   buildGeneration   a content-addressed generation that names its parent.
//   evaluateLongitudinal
//                     compares a candidate with its parent, and with the
//                     first approved generation, on fresh, uncontaminated
//                     tasks under regression limits.
//   install / revoke / rollback
//                     the local store: install only a promoted, untampered
//                     child of the active generation; a revocation epoch only
//                     goes up; revoking an entry invalidates every generation
//                     holding it and rolls back to the newest valid ancestor.
//
// Inputs come from SCENO-INT-25 (#605, repairs), SCENO-INT-35 (#615, reviews),
// SCENO-INT-29 (#609, sealed evaluation results) and SCENO-INT-24 (#604,
// generation sync). None of those has landed, so the input shapes here are
// small provisional contracts (v0). SCENO-INT-03 (#583) owns the closed
// schemas; these validators are the closed checks until it lands.
//
// Everything is deterministic: no clock, no randomness, no network, no
// filesystem. Functions return new objects and never mutate their inputs.
import { createHash } from 'node:crypto';

export const SCHEMAS = {
  repair: 'sceno.intelligence.repair/v0',
  review: 'sceno.intelligence.review/v0',
  entry: 'sceno.intelligence.memory-entry/v0',
  generation: 'sceno.intelligence.generation/v0',
  decision: 'sceno.intelligence.longitudinal-decision/v0',
};

const SHA = /^[0-9a-f]{40}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const ID = /^[a-z0-9][a-z0-9._-]{0,127}$/;
// Identities follow the separate roles of SCENO-INT-02 (#582).
const IDENTITY = /^(producer|collector|reviewer|agent):[a-z0-9][a-z0-9._-]{0,63}$/;
const TRAINING = /weight|checkpoint|lora|adapter|fine.?tun|gradient|optimizer|train/i;
export const LIMITS = { summary: 500, command: 300, sourceTasks: 64, entries: 10_000 };

/** JSON with object keys sorted at every level and no whitespace. */
export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object')
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`)
      .join(',')}}`;
  return JSON.stringify(value);
}

export const digest = (value) => createHash('sha256').update(canonical(value)).digest('hex');

const problem = (code, message) => ({ code, message });
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const roleOf = (identity) => identity.split(':')[0];
const nameOf = (identity) => identity.split(':')[1];

/** Unknown fields, and any field that would carry training or weights, are refused. */
function closed(obj, required, where, out) {
  if (!isObject(obj)) {
    out.push(problem('not-object', `${where} is not an object`));
    return false;
  }
  for (const key of Object.keys(obj)) {
    if (required.includes(key)) continue;
    out.push(
      TRAINING.test(key)
        ? problem('training-not-allowed', `${where}.${key}: the memory loop carries no training or weights`)
        : problem('unknown-field', `${where}.${key} is not part of the contract`),
    );
  }
  for (const key of required) if (!(key in obj)) out.push(problem('missing-field', `${where}.${key} is missing`));
  return true;
}

const check = (ok, out, code, message) => {
  if (!ok) out.push(problem(code, message));
};

const text = (v, max) => typeof v === 'string' && v.length > 0 && v.length <= max && !/[\u0000-\u001f]/.test(v);

/** Reasons a repair record is not a closed repair/v0. Empty when valid. */
export function validateRepair(r) {
  const out = [];
  const keys = ['schema', 'id', 'fingerprint', 'beforeSha', 'afterSha', 'patchDigest', 'producer', 'sourceTasks', 'reproduction', 'regression', 'summary', 'outcome'];
  if (!closed(r, keys, 'repair', out)) return out;
  check(r.schema === SCHEMAS.repair, out, 'schema', `repair.schema must be ${SCHEMAS.repair}`);
  check(ID.test(r.id ?? ''), out, 'id', 'repair.id is not a plain id');
  check(HEX64.test(r.fingerprint ?? ''), out, 'digest', 'repair.fingerprint is not a SHA-256');
  check(HEX64.test(r.patchDigest ?? ''), out, 'digest', 'repair.patchDigest is not a SHA-256');
  check(SHA.test(r.beforeSha ?? ''), out, 'sha', 'repair.beforeSha is not a 40-hex commit');
  check(SHA.test(r.afterSha ?? ''), out, 'sha', 'repair.afterSha is not a 40-hex commit');
  check(r.beforeSha !== r.afterSha, out, 'same-revision', 'repair.beforeSha and afterSha are the same commit');
  check(IDENTITY.test(r.producer ?? '') && roleOf(r.producer) !== 'reviewer', out, 'identity', 'repair.producer must be a producer, collector or agent identity');
  check(text(r.summary, LIMITS.summary), out, 'summary', `repair.summary must be 1-${LIMITS.summary} printable characters`);
  check(['proposed', 'abandoned'].includes(r.outcome), out, 'outcome', 'repair.outcome must be proposed or abandoned');
  const tasks = r.sourceTasks;
  check(
    Array.isArray(tasks) && tasks.length <= LIMITS.sourceTasks && tasks.every((t) => ID.test(t)) && new Set(tasks).size === tasks.length,
    out,
    'source-tasks',
    'repair.sourceTasks must be distinct plain ids',
  );
  if (closed(r.reproduction, ['command', 'beforeExit', 'afterExit'], 'repair.reproduction', out)) {
    const p = r.reproduction;
    check(text(p.command, LIMITS.command), out, 'command', 'repair.reproduction.command must be printable text');
    check(Number.isInteger(p.beforeExit) && p.beforeExit >= 0 && p.beforeExit <= 255, out, 'exit', 'reproduction.beforeExit must be an exit code');
    check(Number.isInteger(p.afterExit) && p.afterExit >= 0 && p.afterExit <= 255, out, 'exit', 'reproduction.afterExit must be an exit code');
  }
  if (closed(r.regression, ['receiptDigest', 'sha', 'verdict', 'checker'], 'repair.regression', out)) {
    const g = r.regression;
    check(HEX64.test(g.receiptDigest ?? ''), out, 'digest', 'regression.receiptDigest is not a SHA-256');
    check(SHA.test(g.sha ?? ''), out, 'sha', 'regression.sha is not a 40-hex commit');
    check(['pass', 'fail'].includes(g.verdict), out, 'verdict', 'regression.verdict must be pass or fail');
    check(IDENTITY.test(g.checker ?? ''), out, 'identity', 'regression.checker is not an identity');
  }
  return out;
}

/** Reasons a review is not a closed review/v0. Empty when valid. */
export function validateReview(v) {
  const out = [];
  if (!closed(v, ['schema', 'subject', 'reviewer', 'decision', 'reason'], 'review', out)) return out;
  check(v.schema === SCHEMAS.review, out, 'schema', `review.schema must be ${SCHEMAS.review}`);
  check(ID.test(v.subject ?? ''), out, 'id', 'review.subject is not a plain id');
  check(IDENTITY.test(v.reviewer ?? ''), out, 'identity', 'review.reviewer is not an identity');
  check(['approve', 'reject'].includes(v.decision), out, 'decision', 'review.decision must be approve or reject');
  check(text(v.reason, LIMITS.summary), out, 'reason', 'review.reason must be printable text');
  return out;
}

function makeEntry(kind, repair, review) {
  const body = {
    schema: SCHEMAS.entry,
    kind,
    fingerprint: repair.fingerprint,
    patchDigest: repair.patchDigest,
    sha: kind === 'repair' ? repair.afterSha : repair.beforeSha,
    summary: repair.summary,
    sourceTasks: [...repair.sourceTasks].sort(),
    evidence: { repair: repair.id, reviewer: review.reviewer, receiptDigest: repair.regression.receiptDigest },
  };
  return { ...body, id: digest(body) };
}

/**
 * Independent admission of one repair.
 *   admitted  the reviewer approved, the failure reproduced before the change,
 *             the reproduction passes after it, and a passing regression
 *             receipt was taken at the after commit by someone other than the
 *             producer.
 *   negative  an independent reviewer rejected it, or its own evidence shows
 *             it did not work: kept as an approach not to repeat.
 *   refused   not knowledge of any kind: malformed, self-approved, reviewed
 *             under another subject, or the failure never reproduced.
 */
export function admitRepair(repair, review) {
  const problems = [...validateRepair(repair), ...validateReview(review)];
  if (problems.length) return { status: 'refused', problems };
  if (review.subject !== repair.id) return { status: 'refused', problems: [problem('review-subject', `review is for ${review.subject}, not ${repair.id}`)] };
  if (roleOf(review.reviewer) !== 'reviewer')
    return { status: 'refused', problems: [problem('reviewer-role', `${review.reviewer} is not a reviewer identity`)] };
  const people = [repair.producer, repair.regression.checker].map(nameOf);
  if (people.includes(nameOf(review.reviewer)))
    return { status: 'refused', problems: [problem('self-approval', `${review.reviewer} produced or checked this repair and cannot admit it`)] };
  if (nameOf(repair.regression.checker) === nameOf(repair.producer))
    return { status: 'refused', problems: [problem('self-checked', 'the regression receipt was taken by the producer')] };
  if (repair.reproduction.beforeExit === 0)
    return { status: 'refused', problems: [problem('not-reproduced', 'the reproduction passed before the change, so it shows no failure')] };

  const failures = [];
  if (review.decision === 'reject') failures.push(problem('reviewer-rejected', review.reason));
  if (repair.outcome === 'abandoned') failures.push(problem('abandoned', 'the producer abandoned this approach'));
  if (repair.reproduction.afterExit !== 0) failures.push(problem('still-failing', 'the reproduction still fails after the change'));
  if (repair.regression.verdict !== 'pass') failures.push(problem('regression-failed', 'the regression receipt failed'));
  if (repair.regression.sha !== repair.afterSha) failures.push(problem('receipt-revision', 'the regression receipt was not taken at the after commit'));

  if (failures.length) {
    // A receipt from another revision says nothing about this change: refuse
    // instead of recording it as a failed approach.
    if (failures.some((f) => f.code === 'receipt-revision') && review.decision === 'approve' && repair.outcome === 'proposed')
      return { status: 'refused', problems: failures };
    return { status: 'negative', problems: failures, entry: makeEntry('negative', repair, review) };
  }
  return { status: 'admitted', problems: [], entry: makeEntry('repair', repair, review) };
}

/** Reasons an entry is not a closed, untampered memory-entry/v0. */
export function validateEntry(e) {
  const out = [];
  const keys = ['schema', 'kind', 'fingerprint', 'patchDigest', 'sha', 'summary', 'sourceTasks', 'evidence', 'id'];
  if (!closed(e, keys, 'entry', out)) return out;
  check(e.schema === SCHEMAS.entry, out, 'schema', `entry.schema must be ${SCHEMAS.entry}`);
  check(['repair', 'negative'].includes(e.kind), out, 'kind', 'entry.kind must be repair or negative');
  closed(e.evidence, ['repair', 'reviewer', 'receiptDigest'], 'entry.evidence', out);
  if (out.length) return out;
  const { id, ...body } = e;
  check(id === digest(body), out, 'tampered', `entry ${String(id).slice(0, 12)} does not match its content`);
  return out;
}

/**
 * Consolidates entries into the set a generation may hold.
 * Exact duplicates collapse. An approach recorded both as working and as not
 * working for the same failure is a contradiction: both are held back and
 * reported, never silently resolved.
 */
export function consolidate(entries) {
  const problems = [];
  const byId = new Map();
  let invalid = 0;
  for (const e of entries) {
    const p = validateEntry(e);
    if (p.length) {
      invalid++;
      problems.push(...p);
    } else byId.set(e.id, e);
  }
  const key = (e) => `${e.fingerprint}:${e.patchDigest}`;
  const kinds = new Map();
  for (const e of byId.values()) kinds.set(key(e), new Set([...(kinds.get(key(e)) ?? []), e.kind]));
  const conflicts = [...kinds].filter(([, k]) => k.size > 1).map(([k]) => k).sort();
  const kept = [...byId.values()]
    .filter((e) => !conflicts.includes(key(e)))
    .sort((a, b) => a.fingerprint.localeCompare(b.fingerprint) || a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id));
  if (kept.length > LIMITS.entries) problems.push(problem('too-many', `more than ${LIMITS.entries} entries`));
  return { entries: kept, conflicts, problems, duplicates: entries.length - byId.size - invalid };
}

/** A content-addressed generation: parent digest, round, base commit and sorted entry ids. */
export function buildGeneration({ parent, round, baseSha, entries }) {
  const out = [];
  check(parent === null || HEX64.test(parent ?? ''), out, 'parent', 'parent must be null or a generation digest');
  check(Number.isSafeInteger(round) && round >= 0, out, 'round', 'round must be a non-negative integer');
  check(SHA.test(baseSha ?? ''), out, 'sha', 'baseSha is not a 40-hex commit');
  const ids = entries.map((e) => e.id);
  check(ids.length <= LIMITS.entries && ids.every((id) => HEX64.test(id ?? '')), out, 'entries', 'expected bounded content-addressed entries');
  check(new Set(ids).size === ids.length, out, 'duplicate-entry', 'an entry appears twice');
  if (out.length) return { problems: out };
  const body = { schema: SCHEMAS.generation, parent, round, baseSha, entries: [...ids].sort() };
  return { problems: [], generation: { ...body, digest: digest(body) } };
}

/** Reasons a generation is not closed or does not match its digest. */
export function validateGeneration(g) {
  const out = [];
  if (!closed(g, ['schema', 'parent', 'round', 'baseSha', 'entries', 'digest'], 'generation', out)) return out;
  check(g.schema === SCHEMAS.generation, out, 'schema', `generation.schema must be ${SCHEMAS.generation}`);
  if (out.length) return out;
  check(g.parent === null || HEX64.test(g.parent ?? ''), out, 'parent', 'invalid generation parent');
  check(Number.isSafeInteger(g.round) && g.round >= 0, out, 'round', 'invalid generation round');
  check(SHA.test(g.baseSha ?? ''), out, 'sha', 'invalid generation base SHA');
  check(Array.isArray(g.entries) && g.entries.length <= LIMITS.entries &&
    g.entries.every((id, i) => HEX64.test(id ?? '') && (i === 0 || g.entries[i - 1] < id)),
  out, 'entries', 'entry digests must be unique and sorted');
  if (out.length) return out;
  const { digest: d, ...body } = g;
  check(d === digest(body), out, 'tampered', 'generation does not match its digest');
  return out;
}

/**
 * Tasks that are fresh for every given generation: introduced after its round
 * and not a source of any entry it holds. Everything else is returned in
 * `excluded` with the reason (`not-fresh` or `contaminated`), sorted by id.
 */
export function freshTasks(generations, entries, tasks) {
  const held = new Set(generations.flatMap((g) => g.entries));
  const learnedFrom = new Set(entries.filter((e) => held.has(e.id)).flatMap((e) => e.sourceTasks));
  const latest = Math.max(...generations.map((g) => g.round));
  const excluded = [];
  const fresh = [];
  for (const t of [...tasks].sort((a, b) => a.id.localeCompare(b.id))) {
    if (!(t.introducedRound > latest)) excluded.push({ task: t.id, reason: 'not-fresh' });
    else if (learnedFrom.has(t.id)) excluded.push({ task: t.id, reason: 'contaminated' });
    else fresh.push(t);
  }
  return { fresh, excluded };
}

const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const round6 = (x) => Math.round(x * 1e6) / 1e6;

/**
 * Fresh-task longitudinal evaluation.
 *
 * A task counts only if it was introduced after the candidate's round and no
 * candidate entry was learned from it; everything else is listed as excluded
 * with its reason. The candidate is compared with every reference (its parent
 * and, when given, the first approved generation), so a slow drift that stays
 * under the per-step limit is still caught against the anchor.
 *
 * Outcome: reject on any limit breach; hold when there are too few fresh tasks
 * or a result is missing; promote when at least one fresh task newly passes
 * against the parent it would replace and the mean score falls against no
 * reference; otherwise hold. A tie is never promoted. The parent must be one
 * of the references. The other references only guard against regression, so a
 * candidate may still repair a parent that fell behind the anchor.
 */
export function evaluateLongitudinal({ candidate, entries, references, tasks, results, limits }) {
  const lim = { minFreshTasks: 5, maxNewFailures: 0, maxCapabilityDrop: 0.05, ...limits };
  const compared = [candidate, ...references.flatMap((ref) => ref.generation ? [ref.generation] : [])];
  const { fresh, excluded } = freshTasks(compared, entries, tasks);
  const score = new Map(results.map((r) => [`${r.generation}:${r.task}`, r]));
  const missing = [];
  const scoreOf = (gen, task) => {
    const r = score.get(`${gen}:${task}`);
    if (!r) missing.push(`${gen.slice(0, 12)}:${task}`);
    return r;
  };
  const breaches = [];
  const comparisons = references.map(({ label, digest: ref }) => {
    const byCap = new Map();
    let newFailures = 0;
    let newPasses = 0;
    for (const t of fresh) {
      const a = scoreOf(ref, t.id);
      const b = scoreOf(candidate.digest, t.id);
      if (!a || !b) continue;
      if (a.passed && !b.passed) newFailures++;
      if (!a.passed && b.passed) newPasses++;
      const c = byCap.get(t.capability) ?? { reference: [], candidate: [] };
      c.reference.push(a.score);
      c.candidate.push(b.score);
      byCap.set(t.capability, c);
    }
    const capabilities = [...byCap.keys()].sort().map((cap) => {
      const c = byCap.get(cap);
      const delta = round6(mean(c.candidate) - mean(c.reference));
      if (-delta > lim.maxCapabilityDrop) breaches.push(problem('capability-drop', `${cap} drops ${-delta} against ${label}`));
      return { capability: cap, tasks: c.candidate.length, reference: round6(mean(c.reference)), candidate: round6(mean(c.candidate)), delta };
    });
    if (newFailures > lim.maxNewFailures) breaches.push(problem('new-failures', `${newFailures} fresh tasks newly fail against ${label}`));
    const all = (k) => capabilities.flatMap((c) => byCap.get(c.capability)[k]);
    return { label, reference: ref, newFailures, newPasses, capabilities, meanDelta: round6(mean(all('candidate')) - mean(all('reference'))) };
  });
  let outcome;
  const reasons = [...breaches];
  if (breaches.length) outcome = 'reject';
  else if (fresh.length < lim.minFreshTasks || missing.length) {
    outcome = 'hold';
    if (fresh.length < lim.minFreshTasks) reasons.push(problem('too-few-fresh', `${fresh.length} fresh tasks, ${lim.minFreshTasks} needed`));
    if (missing.length) reasons.push(problem('missing-results', `no result for ${[...new Set(missing)].join(', ')}`));
  } else {
    const parent = comparisons.find((c) => c.reference === candidate.parent);
    if (!parent) reasons.push(problem('no-parent', 'the parent generation is not among the references'));
    else if (parent.newPasses === 0) reasons.push(problem('no-improvement', `no fresh task newly passes against ${parent.label}`));
    if (comparisons.some((c) => c.meanDelta < 0)) reasons.push(problem('no-gain', 'the mean score falls against a reference'));
    outcome = reasons.length ? 'hold' : 'promote';
  }
  return { schema: SCHEMAS.decision, candidate: candidate.digest, outcome, reasons, fresh: fresh.map((t) => t.id), excluded, comparisons, limits: lim };
}

// ---- Local store: install, revoke, rollback --------------------------------

/**
 * What an entry asserts, whatever its wording or evidence: that this patch
 * works (`repair`) or does not work (`negative`) for this failure. Revocation
 * applies to the claim, so a reworded or re-evidenced copy stays revoked.
 */
export const claimOf = (entry) => `${entry.kind}:${entry.fingerprint}:${entry.patchDigest}`;

/**
 * An empty store. `generations` maps digest to generation, `claims` maps each
 * installed entry id to its claim and `revoked` maps a claim to its
 * revocation; `active` is a digest or null.
 */
export const emptyStore = () => ({ epoch: 0, active: null, approvedRoot: null, generations: {}, claims: {}, revoked: {} });

export const isRevoked = (store, entry) => Object.hasOwn(store.revoked, claimOf(entry));

const validIn = (store, g) => g && !g.entries.some((id) => Object.hasOwn(store.revoked, store.claims[id]));

/**
 * Install a promoted child of the active generation. `entries` must hold every
 * entry the generation names, so that its claims can be checked against the
 * revocations. Returns { store, problems }.
 */
export function install(store, generation, decision, entries = []) {
  const problems = validateGeneration(generation);
  if (problems.length) return { store, problems };
  if (decision?.schema !== SCHEMAS.decision || decision.candidate !== generation.digest)
    problems.push(problem('decision-subject', 'the decision is not for this generation'));
  else if (decision.outcome !== 'promote') problems.push(problem('not-promoted', `the decision is ${decision.outcome}`));
  if (generation.parent !== store.active) problems.push(problem('stale', 'the generation is not a child of the active generation'));
  const known = new Map(entries.filter((e) => validateEntry(e).length === 0).map((e) => [e.id, e]));
  const unknown = generation.entries.filter((id) => !known.has(id));
  if (unknown.length) problems.push(problem('unknown-entry', `no valid entry given for ${unknown.map((id) => id.slice(0, 12)).join(', ')}`));
  const held = generation.entries.filter((id) => known.has(id)).map((id) => known.get(id));
  const revoked = held.filter((e) => isRevoked(store, e));
  if (revoked.length) problems.push(problem('revoked-entry', `holds revoked claims in entries ${revoked.map((e) => e.id.slice(0, 12)).join(', ')}`));
  if (problems.length) return { store, problems };
  return {
    problems,
    store: {
      ...store,
      active: generation.digest,
      approvedRoot: store.approvedRoot ?? generation.digest,
      generations: { ...store.generations, [generation.digest]: generation },
      claims: { ...store.claims, ...Object.fromEntries(held.map((e) => [e.id, claimOf(e)])) },
    },
  };
}

/** The active generation's chain, newest first. */
export function lineage(store, from = store.active) {
  const chain = [];
  const seen = new Set();
  for (let d = from; d && store.generations[d] && !seen.has(d); d = store.generations[d].parent) {
    seen.add(d);
    chain.push(d);
  }
  return chain;
}

/**
 * Revoke an entry's claim at a new epoch. The epoch must be higher than any
 * before it, so a replayed or out-of-order revocation is refused. If the active
 * generation holds the claim in any entry, the store rolls back to the newest
 * ancestor that does not. A revocation is permanent for that store.
 */
export function revoke(store, entry, epoch, reason) {
  const invalid = validateEntry(entry);
  if (invalid.length) return { store, problems: invalid };
  if (!Number.isSafeInteger(epoch) || epoch <= store.epoch) return { store, problems: [problem('stale-epoch', `epoch ${epoch} is not above ${store.epoch}`)] };
  if (!text(reason, LIMITS.summary)) return { store, problems: [problem('reason', 'a revocation needs a reason')] };
  const next = { ...store, epoch, revoked: { ...store.revoked, [claimOf(entry)]: { epoch, reason } } };
  const target = lineage(next).find((d) => validIn(next, next.generations[d])) ?? null;
  return { problems: [], store: { ...next, active: target }, rolledBackFrom: target === store.active ? null : store.active };
}

/** Roll back to an ancestor of the active generation that holds no revoked entry. */
export function rollback(store, target) {
  if (!lineage(store).includes(target)) return { store, problems: [problem('not-ancestor', 'target is not in the active lineage')] };
  if (!validIn(store, store.generations[target])) return { store, problems: [problem('revoked-entry', 'target holds a revoked entry')] };
  return { store: { ...store, active: target }, problems: [] };
}
