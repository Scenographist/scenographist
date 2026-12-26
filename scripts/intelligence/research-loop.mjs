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
import { validateEntry, validateGeneration } from './memory.mjs';
import { recordDigest, validate } from './schemas.mjs';
import { digest as sealedDigest, MIN_LEAK_CHARS, normalise, validateOracle, validateSuite } from './sealed-eval.mjs';

const NAME = 'sceno.intelligence.';
export const SCHEMAS = { assignment: `${NAME}research-assignment/v1`, finding: `${NAME}research-finding/v1`, verification: `${NAME}finding-verification/v1`, screen: `${NAME}finding-screen/v1`, outcome: `${NAME}research-outcome/v1` };
export const PURPOSES = ['retrieval', 'evaluation', 'repair-guidance', 'training'];
const ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;
/** Task ids follow sealed-eval.mjs, which allows capitals. Two that differ only in case are one task here. */
const TASK = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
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
/** Date.parse() turns 30 February into 2 March. */
const time = (value) => typeof value === 'string' && TIME.test(value) && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 19) === value.slice(0, 19);
const taskId = (value) => typeof value === 'string' && TASK.test(value);
const unique = (list) => new Set(list.map((item) => item.toLowerCase())).size === list.length;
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
export function diagnose(trials, policy, generation) {
  checkPolicy(policy);
  need(hex(generation), 'generation', 'the digest of the generation that ran the trials');
  need(Array.isArray(trials) && trials.every((trial) => taskId(trial?.task)) && unique(trials.map((trial) => trial.task)), 'trials', 'one per task');
  const causes = {};
  for (const trial of trials) {
    need(closed(trial, ['task', 'without', 'supplied', 'reference']) && hex(trial.reference) && [trial.without, trial.supplied].every((runs) => Array.isArray(runs) && runs.every((run) => typeof run === 'boolean')), 'trials', String(trial?.task));
    const { without, supplied } = trial;
    causes[trial.task] = Math.min(without.length, supplied.length) < policy.minRuns ? 'undetermined'
      : without.some(Boolean) || new Set(supplied).size !== 1 ? 'unstable'
        : supplied[0] ? 'missing-knowledge' : 'failed-reasoning';
  }
  return { generation, minRuns: policy.minRuns, causes, exposed: Object.keys(causes).sort() };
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
  need(diagnosis?.generation === report.generation && diagnosis.minRuns >= policy.minRuns, 'diagnosis', 'of another generation, or with fewer runs than the owner asks');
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

const ASSIGNMENT = ['schema', 'generation', 'capability', 'level', 'causes', 'userImpact', 'correctnessRisk', 'question', 'allowedSources', 'maxFindings', 'issuedAt', 'dueBy'];
/** The form that plan() gives. That it was really issued is for the caller to know. */
const isAssignment = (a) => closed(a, ASSIGNMENT) && a.schema === SCHEMAS.assignment && hex(a.generation) && id(a.capability) && whole(a.maxFindings, 1, 1000) &&
  Array.isArray(a.allowedSources) && a.allowedSources.every(id) && time(a.issuedAt) && time(a.dueBy) && Date.parse(a.dueBy) > Date.parse(a.issuedAt);

const strings = (value) => (typeof value === 'string' ? [value] : value && typeof value === 'object' ? Object.values(value).flatMap(strings) : []);
/** Cyrillic, Greek and a few Latin letters that look like a plain one, and the punctuation that does. */
const LOOKALIKE = new Map([...'аaвbсcԁdеeһhнhіiјjкkӏlмmоoрpԛqѕsтtуyѵvԝwхxαaβbεeηnιiκkνvοoρpτtυuχxωwζzςcıiɑaɡgᴀaʙbᴄcᴅdᴇeꜰfɢgʜhɪiᴊjᴋkʟlᴍmɴnᴏoᴘpʀrꜱsᴛtᴜuᴠvᴡwʏyᴢz‐-‑-‒-–-—-−-⁄/∕/’\'‘\'“"”"'].reduce((pairs, char, i, all) => (i % 2 ? [...pairs, [all[i - 1], char]] : pairs), []));
/** Text without what can hide a match: invisible characters, accents, and other forms of the same letter. */
const bare = (words) => words.normalize('NFKC').toLowerCase().normalize('NFKD').replace(/[\p{M}\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]/gu, '');
/** The letters and digits that are drawn alike become one: capital I, small l, 1 and |, and 0 and o. */
const fold = (words) => [...bare(words)].map((char) => LOOKALIKE.get(char) ?? char).join('').replace(/[i1|]/g, 'l').replace(/0/g, 'o');
/** How a text is searched: as written, folded, and folded without any spaces, since one can be put inside a word. */
const FORMS = [(words) => words, fold, (words) => fold(words).replace(/\s+/gu, '')];
/** Control characters, private and unassigned ones, and the stand-in for an embedded object, have no business in a finding. */
const UNPRINTABLE = /[\p{Co}\p{Cn}\uFFFC]|(?![\n\t\r])\p{Cc}/u;
/** A Latin letter next to one from a script full of look-alikes. The list above can't name them all, so such a word is never clean, even an honest one. */
const DISGUISED = /\p{Script=Latin}[\p{Script=Cyrillic}\p{Script=Armenian}\p{Script=Cherokee}\p{Script=Coptic}\p{Script=Lisu}]|[\p{Script=Cyrillic}\p{Script=Armenian}\p{Script=Cherokee}\p{Script=Coptic}\p{Script=Lisu}]\p{Script=Latin}/u;

/**
 * Run by the evaluator, who holds the oracle. Says whether the finding is clean, and never which answer it holds.
 * Even yes or no helps someone who may ask again and again, so an assignment gets `maxFindings` screens and no more:
 * `screened` is the evaluator's own list of the findings already screened for it.
 */
export function screenFinding(finding, { suite, oracle, assignment, screened, by, at }) {
  need(!malformed(finding), 'finding', malformed(finding));
  need(!validateSuite(suite).length && !validateOracle(oracle, suite).length, 'oracle');
  need(id(by) && by !== finding.author && time(at), 'not-independent', 'the author cannot screen');
  need(isAssignment(assignment) && finding.assignment === recordDigest(assignment), 'assignment');
  need(Array.isArray(screened) && screened.every(hex), 'screened', 'the findings already screened for this assignment');
  need(new Set([...screened, recordDigest(finding)]).size <= assignment.maxFindings, 'too-many-screens');
  const written = strings(finding).join('\n');
  // Both sides take the same form: an answer may itself hold a character that folding changes.
  const texts = FORMS.map((form) => normalise(form(written)));
  const holds = (words) => FORMS.some((form, i) => { const part = normalise(form(words)); return part !== '' && texts[i].includes(part); });
  // Measured before spaces and accents go, which would make some texts look too short to search for.
  const long = (words) => [words, fold(words)].some((form) => normalise(form).length >= MIN_LEAK_CHARS);
  const answers = Object.values(oracle.answers).map((answer) => [answer].flat());
  // Copying a question into the knowledge spoils it as much as copying its answer.
  const hidden = [...answers.flat(), ...suite.tasks.flatMap((task) => [task.id, task.prompt])].filter(long);
  const clean = !UNPRINTABLE.test(written) && !DISGUISED.test(bare(written)) && ![oracle.canary, ...hidden].some(holds);
  // Answers too short to search for are only counted: naming them would point at the tasks.
  return { schema: SCHEMAS.screen, finding: recordDigest(finding), suite: sealedDigest(suite), oracle: sealedDigest(oracle), by, at, clean, unchecked: answers.filter((parts) => !parts.every(long)).length };
}

const isVerification = (v) => closed(v, ['schema', 'finding', 'verifier', 'outcome', 'receipt', 'source', 'at']) && v.schema === SCHEMAS.verification && hex(v.finding) && id(v.verifier) && time(v.at) &&
  ['confirmed', 'refuted', 'not-run'].includes(v.outcome) && (v.outcome === 'not-run' ? v.receipt === null && v.source === null : hex(v.receipt) && hex(v.source));
const isScreen = (s) => closed(s, ['schema', 'finding', 'suite', 'oracle', 'by', 'at', 'clean', 'unchecked']) && s.schema === SCHEMAS.screen && [s.finding, s.suite, s.oracle].every(hex) && id(s.by) && time(s.at) && typeof s.clean === 'boolean' && whole(s.unchecked, 0, 1e6);

/**
 * What every finding counts as at `now`. Only `admitted` may be used, and only for the rights listed with it.
 *   refused       malformed, from another source, late, over the limit, or it holds a hidden answer
 *   withdrawn, expired, refuted
 *   contradicted  another standing finding gives another value for the same topic. Both wait for a person.
 *   proposed      something is still missing; `needs` says what
 *   admitted      confirmed by a run, cleared for retrieval, screened, and approved by a separate reviewer
 * `authority` is an AdmissionAuthority, so a revoked decision or reviewer key counts at once. Each admission names the
 * manifest it approves, and that manifest must hold the finding's exact bytes: canonicalJson(finding).
 * `assignments` are those really issued. `findings` are in the order they were received, which decides who is over the
 * limit: a date that a collector wrote must not push out someone else's finding.
 * Independence is needed to clear a finding, not to stop one: a warning counts whoever gives it and whatever its date.
 */
export function standing({ assignments, findings, verifications = [], screens = [], admissions = [], withdrawn = [], suite, oracle }, { authority, now }) {
  need(Number.isSafeInteger(now) && hex(suite) && hex(oracle), 'argument', 'now, and the digests of the suite and oracle in use');
  need([assignments, findings, verifications, screens, admissions, withdrawn].every(Array.isArray) && withdrawn.every(hex), 'argument', 'lists');
  need(verifications.every(isVerification) && screens.every(isScreen), 'argument', 'a malformed verification or screen');
  need(assignments.every(isAssignment), 'argument', 'a malformed assignment');
  const issued = new Map(assignments.map((assignment) => [recordDigest(assignment), assignment]));
  const used = new Map();
  const seen = new Set();
  const rows = [];
  for (const finding of findings) {
    let digest = null;
    // Text that has no canonical bytes has no digest either. It spoils this finding only.
    try { digest = recordDigest(finding); } catch { /* refused below */ }
    if (digest && seen.has(digest)) continue;
    seen.add(digest);
    rows.push({ digest, finding, status: 'proposed', reasons: [], needs: [], rights: null, unchecked: null });
  }
  const receiptsOf = new Map();
  for (const v of verifications) if (v.receipt) receiptsOf.set(v.receipt, (receiptsOf.get(v.receipt) ?? new Set()).add(v.finding));
  const end = (row, status, reason) => { row.status = status; row.reasons.push(reason); };
  for (const row of rows) {
    const { digest, finding } = row;
    const wrong = digest === null ? 'content' : malformed(finding);
    if (wrong) { end(row, 'refused', wrong); continue; }
    const assignment = issued.get(finding.assignment);
    if (!assignment) { end(row, 'refused', 'no-assignment'); continue; }
    if (!assignment.allowedSources.includes(finding.source.id)) { end(row, 'refused', 'source-not-allowed'); continue; }
    if (Date.parse(finding.at) > now || Date.parse(finding.at) < Date.parse(assignment.issuedAt) || Date.parse(finding.at) > Date.parse(assignment.dueBy)) { end(row, 'refused', 'outside-the-assignment-dates'); continue; }
    used.set(finding.assignment, (used.get(finding.assignment) ?? 0) + 1);
    if (used.get(finding.assignment) > assignment.maxFindings) { end(row, 'refused', 'over-the-limit'); continue; }
    if (withdrawn.includes(digest)) { end(row, 'withdrawn', 'withdrawn'); continue; }
    if (Date.parse(finding.expiresAt) <= now) { end(row, 'expired', 'expired'); continue; }
    row.dated = (when) => Date.parse(when) >= Date.parse(finding.at) && Date.parse(when) <= now;
    const looked = screens.filter((screen) => screen.finding === digest);
    if (looked.some((screen) => !screen.clean)) { end(row, 'refused', 'holds-a-hidden-answer'); continue; }
    const screened = looked.filter((screen) => screen.suite === suite && screen.oracle === oracle && screen.by !== finding.author && row.dated(screen.at));
    if (!screened.length) row.needs.push('screen');
    else row.unchecked = Math.max(...screened.map((screen) => screen.unchecked));
    const checks = verifications.filter((v) => v.finding === digest);
    if (checks.some((v) => v.outcome === 'refuted')) { end(row, 'refuted', 'refuted'); continue; }
    // The verifier read the same source, has a run for this finding alone, and is not the only one who screened it.
    const confirmed = checks.some((v) => v.outcome === 'confirmed' && v.verifier !== finding.author && v.source === finding.source.digest && ![digest, finding.source.digest, finding.assignment].includes(v.receipt) &&
      receiptsOf.get(v.receipt).size === 1 && row.dated(v.at) && (!screened.length || screened.some((screen) => screen.by !== v.verifier)));
    if (!confirmed) row.needs.push('verification');
    if (finding.rights.retrieval !== 'granted') row.needs.push('rights');
    row.people = [finding.author, ...checks.map((v) => v.verifier), ...screened.map((screen) => screen.by)];
  }
  // Only findings still in play can contradict. The same value from two sources is support.
  const live = rows.filter((row) => row.status === 'proposed');
  for (const row of live) row.clash = live.filter((other) => other.finding.topic === row.finding.topic && other.finding.value.trim() !== row.finding.value.trim()).map((other) => other.digest);
  for (const row of live) {
    if (row.clash.length) { row.status = 'contradicted'; row.reasons = row.clash; continue; }
    const decisions = admissions.filter((item) => item?.finding === row.digest).map((item) => approvedRights(item, row, authority));
    // One reviewer's no is not undone by asking another.
    const refused = decisions.includes('refused');
    const granted = refused ? null : decisions.find(Boolean);
    if (refused) row.reasons.push('rejected-or-revoked');
    if (!granted) row.needs.push('admission');
    if (!row.needs.length) { row.status = 'admitted'; row.rights = granted; }
  }
  return rows.map(({ digest, status, reasons, needs, rights, unchecked }) => ({ finding: digest, status, reasons, needs: status === 'proposed' ? needs : [], rights, unchecked }));
}

/** The rights that both the finding and a current, independent admission of its exact bytes give, or 'refused' when a reviewer said no. */
function approvedRights({ admissionId, manifest }, { digest, finding, people, dated }, authority) {
  if (validate('manifest', manifest).length || !manifest.members.some((member) => member.sha256 === digest)) return null;
  let record;
  try { record = authority.get(admissionId); } catch (error) { 
    // It can't be read any more, for example because the reviewer's key was revoked. It may have been a no.
    if (error instanceof AdmissionError) return 'refused';
    throw error;
  }
  if (record?.subject.kind !== 'manifest' || record.subject.digest !== recordDigest(manifest)) return null;
  if (['rejected', 'revoked'].includes(record.state)) return 'refused';
  if (record.state !== 'approved' || !dated(record.history.find((step) => step.to === 'approved').at)) return null;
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
  need(Array.isArray(exposed) && exposed.every(taskId), 'exposed', 'the tasks of every earlier diagnosis');
  need(Array.isArray(tasks) && tasks.every((task) => taskId(task?.id)) && unique(tasks.map((task) => task.id)), 'tasks', 'one of each');
  need(!validateGeneration(before).length && !validateGeneration(after).length && after.round > before.round, 'generations', 'the later one comes after');
  // Without its entry, a task that the knowledge was learned from would count as fresh.
  const supplied = new Set(entries.filter((entry) => !validateEntry(entry).length).map((entry) => entry.id));
  need([...before.entries, ...after.entries].every((entry) => supplied.has(entry)), 'entries', 'every entry of both generations');
  need(Array.isArray(results) && results.every((result) => typeof result?.passed === 'boolean') && new Set(results.map((result) => `${result.generation}:${result.task}`)).size === results.length, 'results', 'one per task and generation');
  const spent = new Set(exposed.map((task) => task.toLowerCase()));
  const known = new Set(tasks.map((task) => task.id.toLowerCase()));
  const unknownExposed = [...spent].filter((task) => !known.has(task));
  const left = tasks.filter((task) => !spent.has(task.id.toLowerCase()));
  const detail = compareGenerations({ curriculum, a: before, b: after, approved, entries, tasks: left, results });
  need(!detail.problems.length, 'comparison', detail.problems.map((problem) => problem.code).join(', '));
  need(detail.tasks > 0, 'no-fresh-tasks', 'every task was exposed, learned from or too old');
  const levels = detail.levels.map(({ capability, level, tasks: size, a, b }) => (
    // The rate of a very small group gives away single tasks. The curriculum calls such a group unmeasured too.
    size < curriculum.mastery.minTasks ? { capability, level, tasks: size, before: null, after: null } : { capability, level, tasks: size, before: a, after: b }));
  // The totals count the same groups. With all of them, the small ones could be worked out.
  const shown = new Set(levels.filter((group) => group.before !== null).map((group) => `${group.capability}:${group.level}`));
  const count = (list) => list.filter((task) => { const { capability, level } = left.find((item) => item.id === task); return shown.has(`${capability}:${level}`); }).length;
  return { summary: { schema: SCHEMAS.outcome, before: before.digest, after: after.digest, tasks: detail.tasks, removedAsExposed: tasks.length - left.length, unknownExposed: unknownExposed.length, improved: count(detail.improved), regressed: count(detail.regressed), levels }, detail: { ...detail, unknownExposed } };
}
