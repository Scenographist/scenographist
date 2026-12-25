// From a measured gap to an admitted finding (SCENO-INT-37, #617).
//
// curriculum.mjs says which capability fails on fresh tasks. This decides what to do about it, in five steps:
//   diagnose      does the learner lack the knowledge, or fail to use it? Only the first is worth researching.
//   plan          bounded assignments, the riskiest first. They never name a task of the evaluation.
//   screenFinding does a finding repeat a hidden answer? Run by the evaluator; the result says only yes or no.
//   standing      what each finding counts as now, derived again from the records each time.
//   outcome       better or worse on fresh tasks, leaving out every task that a diagnosis exposed.
//
// It runs no model, reads no network, decides no right and signs nothing. Collecting, checking and approving are done
// by people and approved agents; this refuses what they may not combine. See docs/intelligence/research-loop.md.
import { AdmissionError, effectiveRights } from './admission.mjs';
import { compareGenerations, routeResearch, validateCurriculum } from './curriculum.mjs';
import { recordDigest, validate } from './schemas.mjs';
import { contamination, digest as sealedDigest, validateOracle, validateSuite } from './sealed-eval.mjs';

const NAME = 'sceno.intelligence.';
export const SCHEMAS = { assignment: `${NAME}research-assignment/v1`, finding: `${NAME}research-finding/v1`, verification: `${NAME}finding-verification/v1`, screen: `${NAME}finding-screen/v1`, outcome: `${NAME}research-outcome/v1` };
export const PURPOSES = ['retrieval', 'evaluation', 'repair-guidance', 'training'];
const ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{3})?Z$/;
const DAY = 86_400_000;

export class ResearchError extends Error {
  constructor(code, detail = code) { super(`${code}: ${detail}`); this.name = 'ResearchError'; this.code = code; }
}
const need = (ok, code, detail) => { if (!ok) throw new ResearchError(code, detail); };
const closed = (value, keys) => Boolean(value) && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
const id = (value) => typeof value === 'string' && ID.test(value);
const hex = (value) => typeof value === 'string' && HEX64.test(value);
const time = (value) => typeof value === 'string' && TIME.test(value) && !Number.isNaN(Date.parse(value));
const text = (value, max) => typeof value === 'string' && value.trim() !== '' && value.length <= max;
const whole = (value, least, most) => Number.isSafeInteger(value) && value >= least && value <= most;

/** The owner's choices. There are no defaults: a missing one is refused, never guessed. */
function checkPolicy(policy) {
  need(closed(policy, ['minRuns', 'maxFindings', 'maxDays', 'ratings']), 'policy');
  need(whole(policy.minRuns, 1, 100) && whole(policy.maxFindings, 1, 1000) && whole(policy.maxDays, 1, 365), 'policy', 'minRuns, maxFindings and maxDays are for the owner to set');
  need(policy.ratings && typeof policy.ratings === 'object' && !Array.isArray(policy.ratings), 'policy', 'ratings');
  for (const [capability, rating] of Object.entries(policy.ratings)) need(id(capability) && closed(rating, ['userImpact', 'correctnessRisk']) && whole(rating.userImpact, 1, 5) && whole(rating.correctnessRisk, 1, 5), 'policy', `ratings.${capability}: 1 to 5`);
}

/**
 * Why each failing task fails. Every trial repeats one task without help and again with the reference that holds the
 * missing fact. It passes only with the reference: knowledge is missing. It fails with it too: the reasoning is at
 * fault, and more reading won't help. Mixed or too few runs settle nothing.
 * Someone wrote a reference for each of these tasks, so all of them are `exposed` and must never measure progress.
 */
export function diagnose(trials, policy) {
  checkPolicy(policy);
  need(Array.isArray(trials) && new Set(trials.map((trial) => trial?.task)).size === trials.length, 'trials', 'one per task');
  const causes = {};
  for (const trial of trials) {
    need(closed(trial, ['task', 'without', 'supplied', 'reference']) && id(trial.task) && hex(trial.reference) && [trial.without, trial.supplied].every((runs) => Array.isArray(runs) && runs.every((run) => typeof run === 'boolean')), 'trials', String(trial?.task));
    const { without, supplied } = trial;
    causes[trial.task] = Math.min(without.length, supplied.length) < policy.minRuns ? 'undetermined'
      : without.some(Boolean) || new Set(supplied).size !== 1 ? 'unstable'
        : supplied[0] ? 'missing-knowledge' : 'failed-reasoning';
  }
  return { causes, exposed: Object.keys(causes).sort() };
}

/**
 * Research assignments for the open gaps of a gap report, most important first: user impact times correctness risk,
 * then risk, then the lower level, then the larger deficit. A gap without missing knowledge goes to a person, and a
 * capability that the owner has not rated waits for a rating. An assignment says how many tasks failed, never which.
 */
export function plan({ report, curriculum, diagnosis, policy, at }) {
  checkPolicy(policy);
  need(!validateCurriculum(curriculum).length && Array.isArray(report?.rows) && hex(report.generation), 'report');
  need(time(at), 'time');
  const out = { assignments: [], forPerson: [], unrated: [] };
  const ranked = [];
  for (const request of routeResearch(report, curriculum).filter((item) => item.kind === 'research')) {
    const { capability, level, deficit, evidence, allowedSources } = request;
    const causes = { 'missing-knowledge': 0, 'failed-reasoning': 0, unstable: 0, undetermined: 0 };
    for (const task of evidence) causes[Object.hasOwn(diagnosis.causes, task) ? diagnosis.causes[task] : 'undetermined']++;
    if (!causes['missing-knowledge']) { out.forPerson.push({ capability, level, causes }); continue; }
    if (!Object.hasOwn(policy.ratings, capability)) { out.unrated.push({ capability, level }); continue; }
    const { userImpact, correctnessRisk } = policy.ratings[capability];
    ranked.push({ rank: [-userImpact * correctnessRisk, -correctnessRisk, level, -deficit], assignment: {
      schema: SCHEMAS.assignment, generation: report.generation, capability, level, causes, userImpact, correctnessRisk,
      question: `What must be known to do ${capability} at level ${level}?`, allowedSources, maxFindings: policy.maxFindings, issuedAt: at, dueBy: new Date(Date.parse(at) + policy.maxDays * DAY).toISOString() } });
  }
  const compare = (a, b) => a.rank.reduce((order, value, i) => order || value - b.rank[i], 0) || (a.assignment.capability < b.assignment.capability ? -1 : 1);
  out.assignments = ranked.sort(compare).map(({ assignment }) => assignment);
  return out;
}

/** What is wrong with the form of a finding, or null. */
function malformed(finding) {
  if (!closed(finding, ['schema', 'assignment', 'topic', 'value', 'statement', 'source', 'rights', 'author', 'at', 'expiresAt']) || finding.schema !== SCHEMAS.finding) return 'fields';
  if (!hex(finding.assignment) || !id(finding.topic) || !text(finding.value, 500) || !text(finding.statement, 5000) || !id(finding.author)) return 'content';
  if (!closed(finding.source, ['id', 'locator', 'digest']) || !id(finding.source.id) || !text(finding.source.locator, 500) || !hex(finding.source.digest)) return 'source';
  if (!time(finding.at) || !time(finding.expiresAt) || Date.parse(finding.expiresAt) <= Date.parse(finding.at)) return 'time';
  const { rights } = finding;
  if (!closed(rights, ['basis', 'verifiedBy', ...PURPOSES]) || !PURPOSES.every((purpose) => ['granted', 'denied', 'unverified'].includes(rights[purpose])) || rights.training === 'granted') return 'rights';
  // A right nobody checked is not a right.
  if (PURPOSES.some((purpose) => rights[purpose] === 'granted') && !(text(rights.basis, 1000) && id(rights.verifiedBy) && rights.verifiedBy !== finding.author)) return 'rights-basis';
  return null;
}

/** Run by the evaluator, who holds the oracle. Says whether the finding is clean, and never which answer it holds. */
export function screenFinding(finding, { suite, oracle, by, at }) {
  need(!malformed(finding), 'finding', malformed(finding));
  need(!validateSuite(suite).length && !validateOracle(oracle, suite).length, 'oracle');
  need(id(by) && by !== finding.author && time(at), 'not-independent', 'the author cannot screen');
  const found = contamination(suite, oracle, { docs: [{ id: 'finding', text: [finding.topic, finding.value, finding.statement, finding.source.locator].join('\n') }] });
  const clean = !found.canary.includes('corpus doc finding') && !found.leaks.some((leak) => leak.where === 'corpus doc finding');
  // Answers too short to search for are only counted: naming them would point at the tasks.
  return { schema: SCHEMAS.screen, finding: recordDigest(finding), suite: sealedDigest(suite), by, at, clean, unchecked: found.unchecked.length };
}

const isVerification = (v) => closed(v, ['schema', 'finding', 'verifier', 'outcome', 'receipt', 'at']) && v.schema === SCHEMAS.verification && hex(v.finding) && id(v.verifier) && time(v.at) &&
  ['confirmed', 'refuted', 'not-run'].includes(v.outcome) && (v.outcome === 'not-run' ? v.receipt === null : hex(v.receipt));
const isScreen = (s) => closed(s, ['schema', 'finding', 'suite', 'by', 'at', 'clean', 'unchecked']) && s.schema === SCHEMAS.screen && hex(s.finding) && id(s.by) && typeof s.clean === 'boolean' && whole(s.unchecked, 0, 1e6);

/**
 * What every finding counts as at `now`. Only `admitted` may be used, and only for the rights listed with it.
 *   refused       malformed, from another source, late, over the limit, or it holds a hidden answer
 *   withdrawn, expired, refuted
 *   contradicted  another standing finding gives another value for the same topic. Both wait for a person.
 *   proposed      something is still missing; `needs` says what
 *   admitted      confirmed by a run, cleared for retrieval, screened, and approved by a separate reviewer
 * `authority` is an AdmissionAuthority, so a revoked decision or reviewer key counts at once. Each admission names the
 * manifest it approves, and that manifest must hold the finding's exact bytes: canonicalJson(finding).
 */
export function standing({ assignments, findings, verifications = [], screens = [], admissions = [], withdrawn = [], suite }, { authority, now }) {
  need(Number.isSafeInteger(now) && hex(suite), 'argument', 'now, and the digest of the suite in use');
  need([assignments, findings, verifications, screens, admissions, withdrawn].every(Array.isArray) && withdrawn.every(hex), 'argument', 'lists');
  need(verifications.every(isVerification) && screens.every(isScreen), 'argument', 'a malformed verification or screen');
  const issued = new Map(assignments.map((assignment) => [recordDigest(assignment), assignment]));
  const used = new Map();
  const rows = [...new Map(findings.map((finding) => [recordDigest(finding), finding])).entries()]
    .sort(([a, x], [b, y]) => (String(x?.at) === String(y?.at) ? (a < b ? -1 : 1) : String(x?.at) < String(y?.at) ? -1 : 1))
    .map(([digest, finding]) => ({ digest, finding, status: 'proposed', reasons: [], needs: [], rights: null }));
  const end = (row, status, reason) => { row.status = status; row.reasons.push(reason); };
  for (const row of rows) {
    const { digest, finding } = row;
    const wrong = malformed(finding);
    if (wrong) { end(row, 'refused', wrong); continue; }
    const assignment = issued.get(finding.assignment);
    if (!assignment) { end(row, 'refused', 'no-assignment'); continue; }
    if (!assignment.allowedSources.includes(finding.source.id)) { end(row, 'refused', 'source-not-allowed'); continue; }
    if (Date.parse(finding.at) > now || Date.parse(finding.at) < Date.parse(assignment.issuedAt) || Date.parse(finding.at) > Date.parse(assignment.dueBy)) { end(row, 'refused', 'outside-the-assignment-dates'); continue; }
    used.set(finding.assignment, (used.get(finding.assignment) ?? 0) + 1);
    if (used.get(finding.assignment) > assignment.maxFindings) { end(row, 'refused', 'over-the-limit'); continue; }
    if (withdrawn.includes(digest)) { end(row, 'withdrawn', 'withdrawn'); continue; }
    if (Date.parse(finding.expiresAt) <= now) { end(row, 'expired', 'expired'); continue; }
    const screened = screens.filter((screen) => screen.finding === digest && screen.suite === suite && screen.by !== finding.author);
    if (screened.some((screen) => !screen.clean)) { end(row, 'refused', 'holds-a-hidden-answer'); continue; }
    if (!screened.length) row.needs.push('screen');
    const checks = verifications.filter((v) => v.finding === digest && v.verifier !== finding.author);
    if (checks.some((v) => v.outcome === 'refuted')) { end(row, 'refuted', 'refuted'); continue; }
    if (!checks.some((v) => v.outcome === 'confirmed')) row.needs.push('verification');
    if (finding.rights.retrieval !== 'granted') row.needs.push('rights');
    row.people = [finding.author, ...checks.map((v) => v.verifier), ...screened.map((screen) => screen.by)];
  }
  // Only findings still in play can contradict. The same value from two sources is support.
  const live = rows.filter((row) => row.status === 'proposed');
  for (const row of live) row.clash = live.filter((other) => other.finding.topic === row.finding.topic && other.finding.value.trim() !== row.finding.value.trim()).map((other) => other.digest);
  for (const row of live) {
    if (row.clash.length) { row.status = 'contradicted'; row.reasons = row.clash; continue; }
    const granted = admissions.filter((item) => item?.finding === row.digest).map((item) => approvedRights(item, row, authority)).find(Boolean);
    if (!granted) row.needs.push('admission');
    if (!row.needs.length) { row.status = 'admitted'; row.rights = granted; }
  }
  return rows.map(({ digest, status, reasons, needs, rights }) => ({ finding: digest, status, reasons, needs: status === 'proposed' ? needs : [], rights }));
}

/** The rights that both the finding and a current, independent admission of its exact bytes give. */
function approvedRights({ admissionId, manifest }, { digest, finding, people }, authority) {
  if (validate('manifest', manifest).length || !manifest.members.some((member) => member.sha256 === digest)) return null;
  let record;
  try { record = authority.get(admissionId); } catch (error) { if (error instanceof AdmissionError) return null; throw error; }
  if (record?.state !== 'approved' || record.subject.kind !== 'manifest' || record.subject.digest !== recordDigest(manifest)) return null;
  if (record.repository !== manifest.repository || record.testedSha !== manifest.testedSha || people.includes(record.reviewer.principal)) return null;
  const given = effectiveRights(record);
  const rights = Object.fromEntries(PURPOSES.map((purpose) => [purpose, given[purpose] === 'granted' && finding.rights[purpose] === 'granted' ? 'granted' : 'denied']));
  return rights.retrieval === 'granted' ? rights : null;
}

/**
 * Compares the generation before and after on the same fresh tasks, without any task that a diagnosis exposed.
 * `summary` may be shared. `detail` names tasks and stays with the evaluator.
 */
export function outcome({ curriculum, before, after, approved, entries, tasks, results, exposed }) {
  need(Array.isArray(exposed) && exposed.every(id), 'exposed', 'the tasks of every earlier diagnosis');
  const left = tasks.filter((task) => !exposed.includes(task.id));
  const detail = compareGenerations({ curriculum, a: before, b: after, approved, entries, tasks: left, results });
  need(!detail.problems.length, 'comparison', detail.problems.map((problem) => problem.code).join(', '));
  need(detail.tasks > 0, 'no-fresh-tasks', 'every task was exposed, learned from or too old');
  const levels = detail.levels.map(({ capability, level, tasks: count, a, b }) => ({ capability, level, tasks: count, before: a, after: b }));
  return { summary: { schema: SCHEMAS.outcome, before: before.digest, after: after.digest, tasks: detail.tasks, removedAsExposed: tasks.length - left.length, improved: detail.improved.length, regressed: detail.regressed.length, levels }, detail };
}
