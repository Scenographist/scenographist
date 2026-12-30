// One supervised path from a verified patch to installed knowledge and back
// (SCENO-INT-32 #612, SCENO-INT-37 #617, using #604, #605, #609, #615, #616).
//
//   isolatedProof   turns an isolated patch verification (#616) into the proof
//                   VerifiedMemory needs that a repair was checked by someone else.
//   signLearned     the reviewer signs exactly the memory generation that sealed
//                   evaluation promoted: no entry added, left out or swapped.
//   LearningLoop    the collector installs that package, and reads it only while
//                   it is still what the memory holds.
//
// Offline and single-writer, like the two stores it joins. It runs no model,
// trains nothing and holds no key. Contract: docs/intelligence/learning-loop.md.
import { PURPOSES } from './admission.mjs';
import { gitEvidence } from './evidence-git.mjs';
import { signGeneration } from './generation-sync.mjs';
import { knownQualification } from './repair-qualification.mjs';
import { recordDigest } from './schemas.mjs';
import { digest } from './sealed-eval.mjs';

export class LoopError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}
const requireThat = (ok, code) => { if (!ok) throw new LoopError(code); };

const ISOLATED = 'sceno.intelligence.isolated-verification/v1';
const SHA = /^[0-9a-f]{40}$/;
const ID = /^[a-z0-9][a-z0-9._-]{0,127}$/;
const isId = (value) => typeof value === 'string' && ID.test(value);

/**
 * The entry for VerifiedMemory's qualification catalogue: who verified this
 * repair, who wrote it, and the tasks it was learned from.
 *   trustedDigest  digest of the receipt, from the verifier and not from the
 *                  package that carries the receipt.
 *   sourceTasks    stated by the owner: a receipt cannot know them.
 * The receipt covers the repair when it starts at the failing commit and its
 * result is the exact tree of the fixed commit. Patch digests are not compared:
 * the two modules print the same change with different diff options.
 */
export function isolatedProof({ root, receipt, trustedDigest, qualification, sourceTasks }) {
  requireThat(receipt && digest(receipt) === trustedDigest, 'untrusted-verification');
  requireThat(receipt.schema === ISOLATED && receipt.outcome === 'pass' &&
    receipt.isolation?.filesystem === 'read-only-projection' && receipt.isolation.network === 'namespace', 'not-isolated-pass');
  requireThat(isId(receipt.producedBy) && isId(receipt.verifiedBy) && receipt.producedBy !== receipt.verifiedBy, 'not-independent');
  // The proof is filed under this digest, so it has to be the digest of these contents.
  const { digest: qualificationDigest, ...body } = qualification ?? {};
  requireThat(knownQualification(qualification) && qualificationDigest === recordDigest(body), 'untrusted-qualification');
  requireThat(qualification.status === 'verified' && SHA.test(qualification.afterSha ?? ''), 'not-verified');
  const tree = gitEvidence(root, ['rev-parse', '--verify', `${qualification.afterSha}^{tree}`]).toString().trim();
  requireThat(receipt.startSha === qualification.beforeSha && receipt.resultTree === tree, 'other-change');
  requireThat(Array.isArray(sourceTasks), 'source-tasks');
  return { verifier: receipt.verifiedBy, author: receipt.producedBy, sourceTasks: [...sourceTasks] };
}

/** What a package or the memory holds: each admission id with its evidence, in one order. */
const pairs = (ids, evidence) => ids.map((id, i) => `${id}:${recordDigest(evidence[i])}`).sort().join();

/** Whoever wrote one of the patches does not sign the package that installs it, even with a reviewer key of their own. */
const signedByAuthor = (active, keyId) => active.entries.some(({ author }) => author === keyId);

/** Reviewer side: a signed package of exactly the active, promoted memory generation. `options` are signGeneration's. */
export function signLearned({ memory, repository, predecessor = null, rights, expiresAt, keyId, privateKey }, options) {
  const active = memory.approved();
  requireThat(active, 'nothing-approved');
  requireThat(!signedByAuthor(active, keyId), 'not-independent');
  return signGeneration({
    repository, testedSha: active.baseSha, predecessor, rights, keyId, privateKey,
    entries: active.entries.map(({ admissionId, evidence }) => ({ admissionId, evidence, expiresAt })),
  }, options);
}

/** Collector side. `memory` is a VerifiedMemory and `store` a GenerationStore for the same repository and authority. */
export class LearningLoop {
  #memory;
  #store;
  /** Memory generation digest -> the last signed package installed for it. */
  #installed = new Map();
  #current = null;

  constructor({ memory, store }) {
    this.#memory = memory;
    this.#store = store;
  }

  /**
   * The active memory generation, if this signed content is exactly it: the same
   * evidence under the same admissions. Two producers can each have one record
   * admitted, and only one of those admissions is what the memory relies on.
   */
  #matching({ generation, evidence } = {}) {
    const active = this.#memory.approved();
    if (!active || !Array.isArray(evidence) || !Array.isArray(generation?.admissions) || generation.admissions.length !== evidence.length) return null;
    return active.baseSha === generation.testedSha &&
      pairs(active.entries.map((e) => e.admissionId), active.entries.map((e) => e.evidence)) === pairs(generation.admissions, evidence) ? active : null;
  }

  /** Install a signed package, only when it is the knowledge that sealed evaluation promoted. */
  install(bundle) {
    const active = this.#matching(bundle ?? undefined);
    requireThat(active, 'not-the-approved-generation');
    requireThat(!signedByAuthor(active, bundle.generation.signature?.keyId), 'not-independent');
    const result = this.#store.install(bundle);
    this.#installed.set(active.digest, result.digest);
    this.#current = active.digest;
    return { ...result, memory: active.digest };
  }

  /**
   * Installed evidence for one purpose. Refused as `out-of-step` when the
   * memory has moved since: a rollback or a revocation on that side must not
   * leave the old package readable here. The store makes its own checks.
   */
  read(purpose, testedSha) {
    const installed = this.#store.read(purpose, testedSha);
    if (installed === null) return null;
    const active = this.#matching(installed);
    requireThat(active, 'out-of-step');
    requireThat(!signedByAuthor(active, installed.generation.signature.keyId), 'not-independent');
    return installed;
  }

  /** Digest of the package in the store, if it is the memory's active generation and can be read for some purpose now. */
  #readable(active) {
    for (const purpose of PURPOSES) {
      if (purpose === 'training') continue;
      try {
        const installed = this.read(purpose, active.baseSha);
        if (installed) return recordDigest(installed.generation);
      } catch (error) {
        if (typeof error?.code !== 'string') throw error;
      }
    }
    return null;
  }

  /**
   * Bring the store back in line after the memory moved: keep the package if it
   * is already the right one, reactivate the one installed for the memory's
   * generation if it still passes every current check, otherwise disable the
   * store. Returns the digest of the package that can be read, or null.
   */
  follow() {
    const active = this.#memory.approved();
    const held = active && this.#readable(active);
    if (held) {
      this.#installed.set(active.digest, held);
      this.#current = active.digest;
      return held;
    }
    // The right package, refused for now (a new epoch, the kill switch): the store already refuses to read it.
    if (active && active.digest === this.#current) return null;
    const earlier = active && this.#installed.get(active.digest);
    this.#current = null;
    // Off first, so a refusal below leaves nothing readable.
    this.#store.rollback(null);
    if (!earlier) return null;
    try {
      this.#store.rollback(earlier);
    } catch (error) {
      if (typeof error?.code !== 'string') throw error;
      return null;
    }
    this.#current = active.digest;
    return earlier;
  }

  /**
   * Supervising operator only, as VerifiedMemory.rollback. The store is switched
   * off before the memory moves: if that fails nothing has moved, and if a later
   * step fails the old package is no longer readable, not even from the store.
   */
  rollback(target) {
    const result = this.#memory.rollback(target, () => {
      this.#store.rollback(null);
      this.#current = null;
    });
    if (!result.ok) return result;
    return { ok: true, installed: this.follow() };
  }
}
