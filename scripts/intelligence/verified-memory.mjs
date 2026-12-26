// Single-writer, offline integration for #612 and #617. Trust callbacks and
// catalogues are installed by the owner outside the candidate's process.
import { AdmissionError, effectiveRights } from './admission.mjs';
import { compareGenerations, discoverGaps, progress, routeResearch, validateCurriculum } from './curriculum.mjs';
import {
  LIMITS, SCHEMAS, buildGeneration, consolidate, digest, emptyStore, evaluateLongitudinal,
  install, isRevoked, lineage, revoke, rollback, validateEntry, validateGeneration,
} from './memory.mjs';
import { recordDigest, validate } from './schemas.mjs';

const HEX64 = /^[0-9a-f]{64}$/;
const ID = /^[a-z0-9][a-z0-9._-]{0,127}$/;
/** A string only: a pattern alone also accepts null and ['name'], which then equals no principal. */
const isId = (value) => typeof value === 'string' && ID.test(value);
const denied = (code) => ({ ok: false, code });
const DAY = 86_400_000;
const subjectOf = (repair) => ({ kind: 'repair', digest: recordDigest(repair) });
const approvedFor = (admission, purpose) => effectiveRights(admission)[purpose] === 'granted';

function hasOwnKeys(value, keys) {
  return value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).sort().join(',') === keys;
}

export class VerifiedMemory {
  #authority;
  #qualificationOf;
  #evaluationOf;
  #repository;
  #curriculum;
  #tasks;
  #entries = new Map();
  #store = emptyStore();
  #admissionEpoch;
  #learner = {};
  #measured = new Set();
  #promotions = new Set();
  #limits;
  /** Why the last #refresh() refused. */
  #why;
  #clock;

  constructor({ authority, qualificationOf, evaluationOf, repository, baselineSha, tasks, curriculum, limits = {}, clock = Date.now, saved }) {
    const root = buildGeneration({ parent: null, round: 0, baseSha: baselineSha, entries: [] });
    const taskIds = new Set(tasks.map((task) => task.id));
    const validTasks = tasks.length <= 10_000 && taskIds.size === tasks.length && tasks.every((task) =>
      ID.test(task.id) && ID.test(task.capability) && Number.isSafeInteger(task.level) && task.level >= 1 &&
      Number.isSafeInteger(task.introducedRound) && task.introducedRound >= 1);
    if (!validTasks || root.problems.length || validateCurriculum(curriculum).length) throw new TypeError('invalid memory baseline');
    this.#authority = authority;
    this.#qualificationOf = qualificationOf;
    this.#evaluationOf = evaluationOf;
    this.#repository = repository;
    this.#curriculum = structuredClone(curriculum);
    this.#tasks = structuredClone(tasks);
    // A misspelt limit would otherwise be no limit at all.
    if (!Object.entries(limits).every(([key, value]) => ['minFreshTasks', 'maxNewFailures', 'maxCapabilityDrop', 'maxAgeDays'].includes(key) && value !== undefined)) throw new TypeError('invalid memory policy');
    const policy = { minFreshTasks: 5, maxNewFailures: 0, maxCapabilityDrop: 0.05, ...limits };
    if (!Number.isSafeInteger(policy.minFreshTasks) || policy.minFreshTasks < 1 ||
        !Number.isSafeInteger(policy.maxNewFailures) || policy.maxNewFailures < 0 ||
        !(policy.maxCapabilityDrop >= 0 && policy.maxCapabilityDrop <= 1) ||
        // How long an approval lasts is the owner's choice. Without one, nothing expires.
        (policy.maxAgeDays !== undefined && !(Number.isSafeInteger(policy.maxAgeDays) && policy.maxAgeDays >= 1 && policy.maxAgeDays <= 3650))) throw new TypeError('invalid memory policy');
    this.#limits = policy;
    this.#clock = clock;
    this.#admissionEpoch = authority.epoch();
    this.#store = install(this.#store, root.generation, {
      schema: SCHEMAS.decision, candidate: root.generation.digest, outcome: 'promote',
    }, []).store;
    if (saved) this.#restore(structuredClone(saved));
  }

  /**
   * Everything a restart must not forget, as plain data: entries with their repair
   * records, generations, revocations, learner levels and the receipts already used.
   * memory-store.mjs keeps it on disk.
   */
  snapshot() {
    return structuredClone({
      repository: this.#repository, tasks: this.#tasks, curriculumDigest: recordDigest(this.#curriculum), admissionEpoch: this.#admissionEpoch,
      entries: [...this.#entries.values()], store: this.#store, learner: this.#learner,
      measured: [...this.#measured], promotions: [...this.#promotions],
      ...(this.#limits.maxAgeDays === undefined ? {} : { maxAgeDays: this.#limits.maxAgeDays }),
    });
  }

  /** A saved state for the same repository and baseline. Rights are not taken from it: the next call checks every admission again. */
  #restore(saved) {
    const { store, entries, tasks } = saved;
    if (saved.repository !== this.#repository || store.approvedRoot !== this.#store.approvedRoot) throw new TypeError('saved memory has another repository or baseline');
    // The owner may change how long an approval lasts, but forgetting to say so must not mean forever.
    if (saved.maxAgeDays !== undefined && this.#limits.maxAgeDays === undefined) throw new TypeError('this memory was kept with maxAgeDays; give it again');
    // Tasks may be added. Changing or dropping one could make a task a repair was learned from count as fresh.
    const now = new Map(this.#tasks.map((task) => [task.id, recordDigest(task)]));
    if (!tasks.every((task) => now.get(task.id) === recordDigest(task))) throw new TypeError('a saved task was changed or removed');
    // The rules may have moved on since this was written.
    const usable = entries.every(({ entry, repair }) => validateEntry(entry).length === 0 && validate('repair', repair).length === 0 && entry.evidence.repair === repair.id) &&
      Object.entries(store.generations).every(([id, generation]) => id === generation.digest && validateGeneration(generation).length === 0);
    if (!usable) throw new TypeError('saved memory does not pass the current checks');
    this.#store = store;
    this.#entries = new Map(entries.map((item) => [item.entry.id, item]));
    this.#admissionEpoch = saved.admissionEpoch;
    this.#measured = new Set(saved.measured);
    this.#promotions = new Set(saved.promotions);
    // Levels are only meaningful for the curriculum they were measured against.
    this.#learner = saved.curriculumDigest === recordDigest(this.#curriculum) ? saved.learner : {};
  }

  #admission(id) {
    try {
      return this.#authority.get(id);
    } catch (error) {
      if (!(error instanceof AdmissionError)) throw error;
      return null;
    }
  }

  /** Whether an approval is too old, or null when the clock can't be right: it says the approval is still to come. */
  #expired(admission) {
    if (this.#limits.maxAgeDays === undefined) return false;
    const age = this.#clock() - Date.parse(admission.history.find((step) => step.to === 'approved').at);
    return age >= 0 ? age >= this.#limits.maxAgeDays * DAY : null;
  }

  admit(qualification, admissionId) {
    if (!this.#refresh()) return denied(this.#why);
    const repair = qualification?.record;
    if (!hasOwnKeys(qualification, 'afterSha,beforeSha,digest,fingerprint,patchSha256,reason,record,regression,reproduction,schema,status') ||
        qualification.schema !== 'sceno.intelligence.repair-qualification/v1' ||
        !repair || validate('repair', repair).length || repair.repository !== this.#repository ||
        qualification.fingerprint !== repair.failure.fingerprint || qualification.status !== repair.status ||
        qualification.beforeSha !== repair.failure.beforeSha || qualification.afterSha !== repair.testedSha ||
        qualification.patchSha256 !== repair.fix.patchSha256) return denied('invalid-qualification');
    const { digest: qualificationDigest, ...body } = qualification;
    if (qualificationDigest !== recordDigest(body)) return denied('invalid-qualification');
    const proof = this.#qualificationOf(qualificationDigest);
    if (!proof || !isId(proof.verifier) || !Array.isArray(proof.sourceTasks) ||
        proof.sourceTasks.length > LIMITS.sourceTasks || new Set(proof.sourceTasks).size !== proof.sourceTasks.length ||
        !proof.sourceTasks.every(isId)) return denied('untrusted-qualification');

    const admission = this.#admission(admissionId);
    const subject = subjectOf(repair);
    if (!approvedFor(admission, 'repair-guidance') || admission.subject?.kind !== subject.kind ||
        admission.subject.digest !== subject.digest || admission.testedSha !== repair.testedSha ||
        admission.repository !== repair.repository) return denied('admission-or-rights');
    // Once expired, always expired: a clock put back doesn't renew an approval.
    const known = [...this.#entries.values()].find((item) => item.admissionId === admissionId);
    const expired = known?.expired ?? this.#expired(admission);
    if (expired !== false) return denied(expired ? 'expired' : 'clock');
    if (proof.verifier === admission.producer.principal || proof.verifier === admission.reviewer.principal) {
      return denied('not-independent');
    }
    // Who wrote the patch, when the proof says (learning-loop.mjs): not the reviewer who approved it, nor its verifier.
    if (proof.author !== undefined && (!isId(proof.author) || proof.author === admission.reviewer.principal || proof.author === proof.verifier)) {
      return denied('not-independent');
    }

    const entryBody = {
      schema: SCHEMAS.entry, kind: repair.status === 'verified' ? 'repair' : 'negative', fingerprint: repair.failure.fingerprint,
      patchDigest: repair.fix.patchSha256, sha: repair.testedSha, summary: 'Qualified repair ' + repair.id,
      sourceTasks: [...proof.sourceTasks].sort(),
      evidence: { repair: repair.id, reviewer: 'reviewer:' + admission.reviewer.principal, receiptDigest: qualificationDigest },
    };
    const entry = { ...entryBody, id: digest(entryBody) };
    if (isRevoked(this.#store, entry)) return denied('revoked-claim');
    if (!this.#entries.has(entry.id) && this.#entries.size >= LIMITS.entries) return denied('capacity');
    const current = this.#entries.get(entry.id);
    if (current && current.admissionId !== admissionId) return denied('admission-conflict');
    this.#entries.set(entry.id, { entry, admissionId, admissionDigest: recordDigest(admission), repair: structuredClone(repair), ...(proof.author === undefined ? {} : { author: proof.author }) });
    return { ok: true, entry: structuredClone(entry) };
  }

  #eligible(id, purpose) {
    const item = this.#entries.get(id);
    if (!item || isRevoked(this.#store, item.entry)) return false;
    const admission = this.#admission(item.admissionId);
    return approvedFor(admission, purpose) && recordDigest(admission) === item.admissionDigest && !item.expired && this.#expired(admission) === false;
  }

  #refresh() {
    const epoch = this.#authority.epoch();
    this.#why = 'stale-authority';
    if (!Number.isSafeInteger(epoch) || epoch < this.#admissionEpoch) return false;
    const active = this.#store.active;
    const old = new Set();
    for (const [id, { entry, admissionId, expired: before }] of this.#entries) {
      if (isRevoked(this.#store, entry) || this.#limits.maxAgeDays === undefined) continue;
      const admission = this.#admission(admissionId);
      if (!approvedFor(admission, 'repair-guidance')) continue;
      const expired = before ?? this.#expired(admission);
      // Refuse, and forget nothing: once the clock is right again, so is the memory.
      if (expired === null) { this.#why = 'clock'; return false; }
      if (expired) old.add(id);
    }
    // Written down only now, so that a refusal above changes nothing.
    for (const id of old) this.#entries.get(id).expired = true;
    let changed = epoch !== this.#admissionEpoch;
    for (const [id, item] of this.#entries) {
      const { entry } = item;
      // Asked of every entry: withdrawing one record of a failure may already have withdrawn the claim of another.
      if (!item.mistaken && this.#admission(item.admissionId)?.revocation?.reason === 'incorrect') {
        item.mistaken = true;
        changed = true;
      }
      if (!isRevoked(this.#store, entry) && !old.has(id) && !this.#eligible(id, 'repair-guidance')) {
        this.#store = revoke(this.#store, entry, this.#store.epoch + 1, 'Admission changed').store;
        changed = true;
      }
    }
    // An expired claim is not withdrawn: it may come back when someone has checked and approved it again.
    // The baseline holds no entries, so there is always a generation to go back to.
    const usable = lineage(this.#store).find((id) => !this.#store.generations[id].entries.some((entry) => old.has(entry) || isRevoked(this.#store, this.#entries.get(entry).entry)));
    if (usable !== this.#store.active) {
      const back = rollback(this.#store, usable);
      if (back.problems.length) throw new Error('no generation to go back to');
      this.#store = back.store;
      changed = true;
    }
    if (changed) {
      this.#admissionEpoch = epoch;
      this.#measured.clear();
    }
    if (this.#store.active !== active) this.#learner = {};
    return true;
  }

  #entriesFor(generations) {
    const ids = [...new Set(generations.flatMap((generation) => generation.entries))];
    if (!ids.every((id) => this.#eligible(id, 'evaluation'))) return null;
    return ids.map((id) => this.#entries.get(id).entry);
  }

  #results(receiptDigest, purpose, generations) {
    if (!HEX64.test(receiptDigest ?? '')) return null;
    const receipt = this.#evaluationOf(receiptDigest);
    const expected = [...new Set(generations.map((generation) => generation.digest))].sort();
    if (!hasOwnKeys(receipt, 'admissionEpoch,generations,purpose,repository,results,tasksDigest') ||
        receipt.repository !== this.#repository || receipt.purpose !== purpose ||
        receipt.admissionEpoch !== this.#admissionEpoch || receipt.tasksDigest !== recordDigest(this.#tasks) ||
        !Array.isArray(receipt.generations) || JSON.stringify(receipt.generations) !== JSON.stringify(expected) ||
        !Array.isArray(receipt.results) || receipt.results.length > this.#tasks.length * expected.length ||
        recordDigest(receipt) !== receiptDigest) return null;
    const known = new Set(this.#tasks.map(({ id }) => id));
    const seen = new Set();
    for (const row of receipt.results) {
      if (!hasOwnKeys(row, 'generation,passed,score,task') || !expected.includes(row.generation) ||
          !known.has(row.task) || typeof row.passed !== 'boolean' ||
          !Number.isFinite(row.score) || row.score < 0 || row.score > 1) return null;
      const key = row.generation + ':' + row.task;
      if (seen.has(key)) return null;
      seen.add(key);
    }
    return receipt.results;
  }

  /**
   * What each entry counts as now. Only `verified` is in use. `proposed` was admitted, but no evaluation has promoted
   * it, or the memory went back to before it. A repair that nobody admitted isn't here at all.
   */
  standing() {
    if (!this.#refresh()) return null;
    const used = new Set(this.#store.generations[this.#store.active].entries);
    return [...this.#entries].map(([id, { entry, admissionId, expired }]) => ({ id, kind: entry.kind, repair: entry.evidence.repair, admissionId,
      state: isRevoked(this.#store, entry) ? 'withdrawn' : expired ? 'expired' : used.has(id) ? 'verified' : 'proposed' }));
  }

  active() {
    if (!this.#refresh()) return null;
    return structuredClone(this.#store.generations[this.#store.active]);
  }

  /** The promoted knowledge in use, with the admission, repair record and patch author (when known) behind each entry. Null for the empty baseline. */
  approved() {
    if (!this.#refresh()) return null;
    const { digest: id, baseSha, entries } = this.#store.generations[this.#store.active];
    if (!entries.length || !entries.every((entry) => this.#eligible(entry, 'repair-guidance'))) return null;
    return { digest: id, baseSha, entries: entries.map((entry) => {
      const { admissionId, repair, author } = this.#entries.get(entry);
      return { admissionId, evidence: structuredClone(repair), author };
    }) };
  }

  promote(generation, receiptDigest) {
    if (!this.#refresh()) return denied(this.#why);
    const parent = this.#store.generations[this.#store.active];
    const anchor = this.#store.generations[this.#store.approvedRoot];
    if (validateGeneration(generation).length || generation.parent !== parent.digest ||
        generation.round !== parent.round + 1) return denied('stale-or-invalid-generation');
    const entries = this.#entriesFor([generation, parent, anchor]);
    if (!entries) return denied('unadmitted-or-rights');
    const held = new Set(entries.map((entry) => entry.fingerprint + ':' + entry.patchDigest));
    // Only a claim that was withdrawn as incorrect says nothing any more. One that expired, or lost its rights or its
    // reviewer's key, may still be a true warning.
    const related = [...this.#entries.values()].filter(({ entry, mistaken }) => held.has(entry.fingerprint + ':' + entry.patchDigest) && !mistaken).map(({ entry }) => entry);
    const overlap = consolidate(related);
    if (overlap.conflicts.length || overlap.problems.length) return denied('conflicting-knowledge');
    if (this.#promotions.has(receiptDigest) || this.#promotions.size >= 10_000) return denied('evaluation-used');
    const results = this.#results(receiptDigest, 'promotion', [generation, parent, anchor]);
    if (!results) return denied('untrusted-evaluation');
    const decision = evaluateLongitudinal({
      candidate: generation, entries, tasks: this.#tasks, results, limits: this.#limits,
      references: [{ label: 'parent', digest: parent.digest, generation: parent }, { label: 'anchor', digest: anchor.digest, generation: anchor }],
    });
    const installed = install(this.#store, generation, decision, entries);
    if (installed.problems.length) return { ...denied('not-promoted'), decision };
    this.#store = structuredClone(installed.store);
    this.#promotions.add(receiptDigest);
    this.#measured.clear();
    return { ok: true, decision };
  }

  assess(receiptDigest) {
    if (!this.#refresh()) return denied(this.#why);
    const generation = this.#store.generations[this.#store.active];
    const entries = this.#entriesFor([generation]);
    const results = this.#results(receiptDigest, 'curriculum', [generation]);
    if (!entries || !results) return denied('untrusted-evaluation');
    if (this.#measured.size >= 10_000 || this.#measured.has(receiptDigest)) return denied('evaluation-used');
    const report = discoverGaps({ curriculum: this.#curriculum, generation, approved: [generation.digest], entries, tasks: this.#tasks, results });
    const next = progress(this.#learner, report, this.#curriculum);
    this.#learner = next.state;
    this.#measured.add(receiptDigest);
    return { ok: true, report, progression: structuredClone(next), requests: routeResearch(report, this.#curriculum) };
  }

  compare(ancestorId, receiptDigest) {
    if (!this.#refresh()) return denied(this.#why);
    const chain = lineage(this.#store);
    if (!chain.slice(1).includes(ancestorId)) return denied('not-approved');
    const a = this.#store.generations[ancestorId];
    const b = this.#store.generations[this.#store.active];
    const entries = this.#entriesFor([a, b]);
    const results = this.#results(receiptDigest, 'comparison', [a, b]);
    if (!entries || !results) return denied('untrusted-evaluation');
    return { ok: true, report: compareGenerations({ curriculum: this.#curriculum, a, b, approved: chain, entries, tasks: this.#tasks, results }) };
  }

  // Invoked only by the supervising operator. The candidate API omits this method.
  // `before` runs once the target is known to be valid; if it throws, the memory has not moved.
  rollback(target, before) {
    if (!this.#refresh()) return denied(this.#why);
    const result = rollback(this.#store, target);
    if (result.problems.length || !this.#store.generations[target].entries.every((id) => this.#eligible(id, 'repair-guidance'))) return denied('invalid-rollback');
    before?.();
    this.#store = result.store;
    this.#learner = {};
    this.#measured.clear();
    return { ok: true };
  }
}
