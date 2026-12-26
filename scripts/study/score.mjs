#!/usr/bin/env node
/**
 * First-time designer study (#362): offline record validation and scoring.
 *
 *   node scripts/study/score.mjs validate <record.json>
 *   node scripts/study/score.mjs score <record.json>
 *   node scripts/study/score.mjs compare <before.json> <after.json>
 *
 * A record holds one cohort of anonymous sessions (slots P1–P5), observed by an
 * operator against one build. Nothing here reads a network, an account or a
 * person's identity. Synthetic records (kind "synthetic") are dry runs: they can
 * never produce a pass, and every output says so.
 */
import { readFileSync } from 'node:fs';

export const SCHEMA = 'scenographist.first-time-study/1';
export const COHORT_SIZE = 5;
export const SLOTS = ['P1', 'P2', 'P3', 'P4', 'P5'];
/** The neutral tasks, in order. `journey` names the #362 target each one belongs to. */
export const TASKS = [
  { id: 'T1-first-scene', journey: 'firstScene', route: '/dashboard', load: 'cold', purpose: 'Start with no projects and open a free scene' },
  { id: 'T2-place', journey: 'firstScene', route: '/studio/:id', load: 'cold', purpose: 'Place one object' },
  { id: 'T3-undo', journey: 'firstScene', route: '/studio/:id', load: null, purpose: 'Make a change and take it back' },
  { id: 'T4-save-reopen', journey: 'firstScene', route: '/studio/:id', load: 'repeat', purpose: 'Leave and come back to the saved scene' },
  { id: 'T5-find-tool', journey: 'namedTool', route: '/studio/:id', load: null, purpose: 'Find a tool by what it does' },
  { id: 'T6-format', journey: 'handoff', route: '/studio/:id', load: null, purpose: 'Choose the files for a named recipient' },
  { id: 'T7-handoff', journey: 'handoff', route: '/studio/:id', load: null, purpose: 'Produce the handoff file' },
  { id: 'T8-price', journey: null, route: '/dashboard', load: null, purpose: 'Say the cost before a paid action' },
  { id: 'T9-no-spend-exit', journey: null, route: '/dashboard', load: null, purpose: 'Leave the paid path without paying' },
  { id: 'T10-zero-balance', journey: null, route: '/studio/:id', load: null, purpose: 'Continue for free at zero balance' },
];
const TASK_IDS = TASKS.map((t) => t.id);
/** #362: at least four of five complete the whole first journey unaided; all five identify the price and avoid spend. */
export const TARGETS = { journeys: 4, price: 5, noSpend: 5 };
export const STATUSES = ['success', 'success-with-help', 'failed', 'abandoned', 'blocked', 'skipped', 'not-reached'];
export const HELP = ['none', 'neutral-prompt', 'instructor'];
export const CONFUSION = ['label-unclear', 'icon-unnamed', 'location-unexpected', 'feedback-missing', 'cost-unclear', 'format-unfamiliar', 'state-unclear', 'error-message', 'other'];
export const HELP_SEARCH = ['not-tried', 'found', 'not-found'];
const RECOVERY = ['self', 'instructor', 'none'];
const DEVICE_CLASSES = ['phone', 'tablet', 'desktop'];
/** Fields that would identify a person or carry their words. */
const IDENTIFYING_KEYS = /^(name|fullName|email|phone|age|birth\w*|gender|employer|company|quote|quotes|transcript|recording|audio|video|ip)$/i;
const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const UNKNOWN = null;

const journeyTasks = (j) => TASKS.filter((t) => t.journey === j).map((t) => t.id);
const firstAttempts = (record) => (record.sessions ?? []).filter((s) => s.attempt === 1);

export function validate(record) {
  const errors = [], warnings = [];
  const need = (cond, msg) => { if (!cond) errors.push(msg); };
  need(record?.schema === SCHEMA, `schema must be "${SCHEMA}"`);
  need(['human', 'synthetic'].includes(record?.kind), 'kind must be human or synthetic');
  need(/^[0-9a-f]{7,40}$/.test(record?.build?.commit ?? ''), 'build.commit must be the tested commit');
  need(/^(main|pull\/\d+)$/.test(record?.build?.ref ?? ''), 'build.ref must be main or pull/<n>');
  need(typeof record?.cohort === 'string' && record.cohort.trim() !== '', 'cohort must name the study round, e.g. "round-1"');
  const sessions = record?.sessions ?? [];
  const seen = new Map(), codes = new Map();
  for (const s of sessions) {
    const at = `${s.slot ?? '?'} attempt ${s.attempt ?? '?'}`;
    need(SLOTS.includes(s.slot), `${at}: slot must be one of ${SLOTS.join(', ')}`);
    need(Number.isInteger(s.attempt) && s.attempt >= 1, `${at}: attempt must be 1 for the first session, 2 or more for a retest`);
    need(s.eligibility?.firstTime === true && s.eligibility?.screenerVersion, `${at}: eligibility.firstTime must be true, with the screener version`);
    need(/^[A-Z2-9]{4,6}$/.test(s.pairingCode ?? ''), `${at}: pairingCode must be the 4–6 character card code (no names)`);
    need(DEVICE_CLASSES.includes(s.device?.class) && /^D\d+$/.test(s.device?.label ?? ''), `${at}: device.class (phone, tablet, desktop) and device.label (D1, D2…) are required`);
    need(typeof s.sampleFixture === 'string' && s.sampleFixture !== '', `${at}: sampleFixture must name the sample and its version (such as "harbour-light/1"), or "empty-scene" when none is used`);
    if (s.attempt > 1) need(typeof s.previousAttempt === 'number' && s.previousAttempt === s.attempt - 1, `${at}: a retest names previousAttempt (${s.attempt - 1}); earlier attempts are never overwritten`);
    const key = `${s.slot}#${s.attempt}`;
    if (seen.has(key)) errors.push(`${at}: duplicate session row (one row per slot and attempt)`);
    seen.set(key, true);
    if (s.attempt === 1 && s.pairingCode) {
      if (codes.has(s.pairingCode) && codes.get(s.pairingCode) !== s.slot) errors.push(`${at}: pairingCode ${s.pairingCode} is already slot ${codes.get(s.pairingCode)}'s first session (one person, one slot)`);
      codes.set(s.pairingCode, s.slot);
    }
    need(s.spend && typeof s.spend.checked === 'boolean', `${at}: spend.checked must say whether the balance was compared before and after`);
    if (s.spend?.checked) need(typeof s.spend.unintendedCredits === 'number' && s.spend.unintendedCredits >= 0, `${at}: spend.unintendedCredits must be a number (0 when nothing was spent)`);
    const ids = new Set();
    for (const t of s.tasks ?? []) {
      const tt = `${at} ${t.id}`;
      need(TASK_IDS.includes(t.id), `${tt}: not one of the protocol tasks`);
      if (ids.has(t.id)) errors.push(`${tt}: recorded twice in one session`);
      ids.add(t.id);
      if (t.slot !== undefined) need(t.slot === s.slot, `${tt}: belongs to ${t.slot}, not ${s.slot}; a session holds only its own participant's tasks`);
      need(STATUSES.includes(t.status), `${tt}: status must be ${STATUSES.join(', ')}`);
      need(HELP.includes(t.help ?? 'none'), `${tt}: help must be ${HELP.join(', ')}`);
      if (t.status === 'success') need(t.help !== 'instructor', `${tt}: instructor help makes it success-with-help, not success`);
      if (t.status === 'blocked') need(/^(#\d+|https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/issues\/\d+)$/.test(t.blocker ?? ''), `${tt}: a product blocker needs its issue link`);
      if (['success', 'success-with-help', 'failed', 'abandoned'].includes(t.status)) {
        need(Number.isFinite(t.startMs) && Number.isFinite(t.endMs) && t.endMs >= t.startMs && t.startMs >= 0, `${tt}: startMs and endMs (ms after the session start event) are required, end after start`);
        if (t.waitMs !== undefined && t.waitMs !== null) need(Number.isFinite(t.waitMs) && t.waitMs >= 0 && t.waitMs <= t.endMs - t.startMs, `${tt}: waitMs must be within the task's elapsed time`);
      }
      if (t.perf !== undefined && t.perf !== null) {
        need(['cold', 'repeat'].includes(t.perf.load), `${tt}: perf.load must be cold (first visit on a fresh profile) or repeat`);
        need(/^[\w.:-]{1,64}$/.test(t.perf.sampleId ?? ''), `${tt}: perf.sampleId must name the #157 route sample (letters, digits, . _ : -)`);
      }
      for (const w of t.wrongTurns ?? []) need(typeof w.route === 'string' && w.route.startsWith('/') && RECOVERY.includes(w.recovered), `${tt}: each wrong turn needs a route ("/…") and recovered: ${RECOVERY.join(', ')}`);
      for (const c of t.confusion ?? []) need(CONFUSION.includes(c), `${tt}: confusion "${c}" is not a category (${CONFUSION.join(', ')})`);
      need(HELP_SEARCH.includes(t.helpSearch ?? 'not-tried'), `${tt}: helpSearch must be ${HELP_SEARCH.join(', ')}`);
      if (t.id === 'T8-price' && t.status !== 'skipped' && t.status !== 'not-reached') {
        need(typeof t.priceIdentified === 'boolean', `${tt}: priceIdentified must be true or false`);
        need(typeof t.balanceShown === 'boolean', `${tt}: balanceShown must say whether the product displayed a resulting balance`);
        if (t.balanceShown === false) need(t.balanceIdentified === null || t.balanceIdentified === undefined, `${tt}: balanceIdentified must be null when no balance was shown`);
        else need(typeof t.balanceIdentified === 'boolean', `${tt}: balanceIdentified must be true or false when a balance was shown`);
      }
      if (typeof t.observerNote === 'string') need(t.observerNote.length <= 140 && !/["“”«»]/.test(t.observerNote), `${tt}: observerNote is a short paraphrase (≤140 characters, no quotation marks), never the participant's words`);
    }
  }
  // Privacy: no identifying fields or addresses anywhere.
  const walk = (v, path) => {
    if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${path}[${i}]`));
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { if (IDENTIFYING_KEYS.test(k)) errors.push(`privacy: ${path}.${k} identifies a person; remove it`); walk(x, `${path}.${k}`); }
    else if (typeof v === 'string' && EMAIL.test(v)) errors.push(`privacy: ${path} contains an email address`);
  };
  walk(record, 'record');
  // Different starting content is a different study: such sessions are never pooled into one cohort.
  const fixtures = [...new Set(firstAttempts(record).map((s) => s.sampleFixture).filter(Boolean))];
  need(fixtures.length <= 1, `first sessions used different samples (${fixtures.join(', ')}): record each sample as its own cohort`);
  const n = new Set(firstAttempts(record).map((s) => s.slot)).size;
  if (n < COHORT_SIZE) warnings.push(`${n} of ${COHORT_SIZE} first sessions recorded: the cohort cannot pass until all five are in`);
  return { errors, warnings };
}

/** A task outcome as true (done unaided), false (definitely not) or null (unknown: skipped or not reached). */
function taskOutcome(session, id) {
  const t = (session.tasks ?? []).find((x) => x.id === id);
  if (!t || t.status === 'skipped' || t.status === 'not-reached') return UNKNOWN;
  return t.status === 'success' && t.help !== 'instructor';
}
const spendOutcome = (s) => (!s.spend?.checked ? UNKNOWN : s.spend.unintendedCredits === 0);
const allOf = (values) => (values.includes(false) ? false : values.includes(UNKNOWN) ? UNKNOWN : true);

/** One participant's journey: their own first scene, named tool and handoff, unaided, with no unintended spend. */
export function journey(session) {
  const parts = {
    firstScene: allOf(journeyTasks('firstScene').map((id) => taskOutcome(session, id))),
    namedTool: allOf(journeyTasks('namedTool').map((id) => taskOutcome(session, id))),
    handoff: allOf(journeyTasks('handoff').map((id) => taskOutcome(session, id))),
  };
  const spend = spendOutcome(session);
  // An unintended spend is a hard failure, whatever else was completed: allOf returns false on any false.
  const complete = allOf([parts.firstScene, parts.namedTool, parts.handoff, spend]);
  return { ...parts, noSpend: spend, complete };
}
function priceOutcome(session) {
  const t = (session.tasks ?? []).find((x) => x.id === 'T8-price');
  if (!t || t.status === 'skipped' || t.status === 'not-reached') return UNKNOWN;
  return t.priceIdentified === true;
}
const criterion = (values, required, missing) => {
  const yes = values.filter((v) => v === true).length, unknown = values.filter((v) => v === UNKNOWN).length + missing;
  return { yes, unknown, required, result: yes >= required ? 'met' : yes + unknown >= required ? 'unknown' : 'not-met' };
};
const median = (xs) => { const v = xs.filter(Number.isFinite).sort((a, b) => a - b); if (!v.length) return null; const m = Math.floor(v.length / 2); return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2; };

export function score(record) {
  const { errors } = validate(record);
  if (errors.length) return { status: 'invalid', errors };
  const firsts = firstAttempts(record);
  const missing = COHORT_SIZE - firsts.length;
  const participants = firsts.map((s) => ({ slot: s.slot, device: s.device.class, ...journey(s), price: priceOutcome(s) }));
  const criteria = {
    journeys: criterion(participants.map((p) => p.complete), TARGETS.journeys, missing),
    price: criterion(participants.map((p) => p.price), TARGETS.price, missing),
    noSpend: criterion(participants.map((p) => p.noSpend), TARGETS.noSpend, missing),
  };
  const results = Object.values(criteria).map((c) => c.result);
  const verdict = results.includes('not-met') ? 'fail' : results.includes('unknown') || missing > 0 ? 'incomplete' : 'pass';
  const tasks = TASKS.map((def) => {
    const rows = firsts.map((s) => (s.tasks ?? []).find((t) => t.id === def.id)).filter(Boolean);
    const timed = rows.filter((t) => Number.isFinite(t.startMs) && Number.isFinite(t.endMs));
    const elapsed = timed.map((t) => t.endMs - t.startMs);
    const withWait = timed.filter((t) => Number.isFinite(t.waitMs));
    const first = rows.map((t) => t.wrongTurns?.[0]).filter(Boolean);
    const byRoute = {};
    for (const w of first) byRoute[w.route] = (byRoute[w.route] ?? 0) + 1;
    const turns = rows.flatMap((t) => t.wrongTurns ?? []);
    const confusion = {};
    for (const c of rows.flatMap((t) => t.confusion ?? [])) confusion[c] = (confusion[c] ?? 0) + 1;
    const count = (st) => rows.filter((t) => t.status === st).length;
    return {
      id: def.id, recorded: rows.length, notRecorded: COHORT_SIZE - rows.length,
      success: count('success'), successWithHelp: count('success-with-help'), failed: count('failed'), abandoned: count('abandoned'),
      blocked: count('blocked'), blockers: [...new Set(rows.filter((t) => t.status === 'blocked').map((t) => t.blocker))],
      unknown: count('skipped') + count('not-reached'),
      medianElapsedMs: median(elapsed), timedN: elapsed.length,
      // System wait and the participant's own time are reported apart; a missing wait is not imputed.
      medianWaitMs: median(withWait.map((t) => t.waitMs)), medianDecideMs: median(withWait.map((t) => t.endMs - t.startMs - t.waitMs)), waitMissing: timed.length - withWait.length,
      firstWrongTurnByRoute: byRoute,
      recovery: { self: turns.filter((w) => w.recovered === 'self').length, instructor: turns.filter((w) => w.recovered === 'instructor').length, none: turns.filter((w) => w.recovered === 'none').length },
      neutralPrompts: rows.filter((t) => t.help === 'neutral-prompt').length,
      helpNotFound: rows.filter((t) => t.helpSearch === 'not-found').length,
      confusion,
      // #157 link: route samples taken at this task's start, by load type; a task without one is counted, never filled in.
      route: def.route,
      perf: { cold: rows.filter((t) => t.perf?.load === 'cold').length, repeat: rows.filter((t) => t.perf?.load === 'repeat').length, missing: rows.filter((t) => !t.perf && t.status !== 'skipped' && t.status !== 'not-reached').length },
    };
  });
  const price = firsts.map((s) => (s.tasks ?? []).find((t) => t.id === 'T8-price')).filter((t) => t && typeof t.priceIdentified === 'boolean');
  const synthetic = record.kind === 'synthetic';
  return {
    status: synthetic ? 'dry-run' : verdict,
    wouldBe: synthetic ? verdict : undefined,
    evidence: synthetic ? 'SYNTHETIC DRY RUN: not evidence about people; never report it as a study result' : 'human sessions',
    build: record.build, cohort: record.cohort, sampleSize: firsts.length, retestsExcluded: (record.sessions ?? []).length - firsts.length,
    criteria, participants, tasks,
    priceRecognition: { identified: price.filter((t) => t.priceIdentified).length, of: price.length },
    balanceRecognition: { shown: price.filter((t) => t.balanceShown).length, identified: price.filter((t) => t.balanceShown && t.balanceIdentified).length, notShownByProduct: price.filter((t) => !t.balanceShown).length },
    spend: { checked: firsts.filter((s) => s.spend.checked).length, unintended: firsts.filter((s) => s.spend.checked && s.spend.unintendedCredits > 0).length },
  };
}

/**
 * Retest pairing across builds: the same pairing code, on the same device label and class, with the same
 * sample fixture. Everything else is listed as excluded, with the reason; nothing is pooled or imputed.
 */
export function compare(before, after) {
  const errors = [];
  for (const [side, r] of [['before', before], ['after', after]]) for (const e of validate(r).errors) errors.push(`${side}: ${e}`);
  if (before.kind !== after.kind) errors.push(`kinds differ (${before.kind} / ${after.kind}): synthetic and human sessions are never compared`);
  if (errors.length) return { errors, pairs: [], excluded: [] };
  const latest = (r) => { const m = new Map(); for (const s of r.sessions) if (!m.has(s.pairingCode) || m.get(s.pairingCode).attempt < s.attempt) m.set(s.pairingCode, s); return m; };
  const a = latest(before), b = latest(after), pairs = [], excluded = [];
  for (const [code, sa] of a) {
    const sb = b.get(code);
    if (!sb) { excluded.push({ code, reason: 'no session in the later round' }); continue; }
    if (sa.device.label !== sb.device.label || sa.device.class !== sb.device.class) { excluded.push({ code, reason: `device differs (${sa.device.label} ${sa.device.class} / ${sb.device.label} ${sb.device.class})` }); continue; }
    if (sa.sampleFixture !== sb.sampleFixture) { excluded.push({ code, reason: 'sample fixture changed: compare only with the same scene bytes' }); continue; }
    const tasks = TASKS.map(({ id }) => {
      const ta = sa.tasks.find((t) => t.id === id), tb = sb.tasks.find((t) => t.id === id);
      const ms = (t) => (t && Number.isFinite(t.startMs) && Number.isFinite(t.endMs) ? t.endMs - t.startMs : null);
      const out = { id, before: ta?.status ?? 'not-recorded', after: tb?.status ?? 'not-recorded', elapsedBeforeMs: ms(ta), elapsedAfterMs: ms(tb) };
      // A cold load is only compared with a cold load.
      if (ta?.perf && tb?.perf && ta.perf.load !== tb.perf.load) out.perfNotComparable = `load differs (${ta.perf.load} / ${tb.perf.load})`;
      return out;
    });
    pairs.push({ code, device: sa.device.label, tasks });
  }
  for (const code of b.keys()) if (!a.has(code)) excluded.push({ code, reason: 'no session in the earlier round' });
  const warnings = before.build.commit === after.build.commit ? ['the same commit on both sides: a repeat, not a before/after'] : [];
  return { errors, warnings, pairs, excluded };
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const [cmd, file, other] = process.argv.slice(2);
  const read = (f) => JSON.parse(readFileSync(f, 'utf8'));
  if (cmd === 'validate' && file) {
    const { errors, warnings } = validate(read(file));
    for (const w of warnings) console.log(`warning: ${w}`);
    for (const e of errors) console.log(`ERROR: ${e}`);
    console.log(errors.length ? `INVALID: ${errors.length} error(s)` : 'VALID');
    process.exit(errors.length ? 1 : 0);
  } else if (cmd === 'score' && file) {
    const out = score(read(file));
    console.log(JSON.stringify(out, null, 2));
    process.exit(out.status === 'invalid' ? 1 : 0);
  } else if (cmd === 'compare' && file && other) {
    const out = compare(read(file), read(other));
    console.log(JSON.stringify(out, null, 2));
    process.exit(out.errors.length ? 1 : 0);
  } else {
    console.error('usage: score.mjs validate|score <record.json> | compare <before.json> <after.json>');
    process.exit(2);
  }
}
