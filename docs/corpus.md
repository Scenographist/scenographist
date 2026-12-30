# Experiential corpus and offline evaluation (#375 M2, #394 M3)

This is S11's data and evaluation program. All of it is **fixture evidence**: three authored synthetic examples, three authored held-out briefs, no client data, no downloads, no training and no model calls.

| Part | Code | Tests |
| --- | --- | --- |
| Example schema `scenographist.experiential-example/v1` | `shared/corpus/example.ts` | `worker/test/corpus-examples.test.ts` |
| Manifest `scenographist.corpus-manifest/v1`, splits and variants | `shared/corpus/corpus.ts` | same |
| Seed examples | `evals/corpus/examples.ts` | same |
| Evaluation runner `scenographist.corpus-evaluation/v1` | `shared/corpus/evaluate.ts`, `script/evaluate-corpus.ts` | `worker/test/corpus-evaluation.test.ts` |
| Held-out briefs and committed results | `evals/corpus/heldout.ts`, `evals/corpus/results.json` | same |

## An example

An example holds the following:

- **Brief.**
- **References.** Each one has a SHA-256 fingerprint, an origin (`authored`, `licensed`, `client` or `public-domain`) and a permission record (status, scope, basis, date, and the role that recorded it). The scope lists what the source may be used for: `evaluation`, `variants`, `training` and `publication`.
- **Measurements, per dimension.** Each records its provenance: `surveyed`, `drawing`, `brief`, `estimated` or `unmeasured`. An unmeasured value is null and stays null. A value read from the brief can carry a `span`: a UTF-16 range of the brief that must not split a surrogate pair and must state the value in metres. Variants drop spans, since their values are estimates.
- **Revisions of an editable recipe.** The recipe is today's native scene objects, checked by `validateScene`.
- **Inert sound and time references.** These carry S09 cue IDs and tick targets. They never hold tracks or levels.
- **Expert edits.** Each edit is a list of native `SceneOp`s that must turn the `before` revision into the `after` revision exactly.
- **Outcomes, per revision.**
- **Reviewer judgments.** These come from an anonymous `reviewer-…` code and are kept apart from machine checks.
- **Hard constraints.** These are `min-clearance`, `route-order` and `camera-inside`. A `min-clearance` whose required gap is not known yet has `metres: null`. `unknownConstraints` reports it, and `constraintFailures` never passes or fails it.
- **Borrowed recipes.** `derivedFrom` lists other families an example's recipe borrows from. They share its split group.

Refusals and defaults:

- **Permissions.** An example is refused if any reference has a permission that is `unresolved` or `revoked`.
- **Scope.** Variants are generated only when every reference's scope includes `variants`. An example is training-eligible only when every scope includes `training`.
- **Client work.** Client work (`privacy.client`) is excluded from training by default. It is included only with `trainingUse: "included"` and a consent record.

G2's composition document (#379, S03) is not published yet. When it is, recipe revisions gain definitions and instances. The provenance fields above do not change.

## Manifest

- **Splits.** Each family is assigned to train, validation or test (70/15/15) using SHA-256 of `seed:group`. Families that share any source fingerprint, or that are linked by `derivedFrom`, form one group, so a source never crosses splits.
- **Held-out families.** `buildManifest` takes the held-out family IDs. Any example whose group contains one is excluded with the reason `shares a split group with held-out family …`, along with its variants.
- **Variants.** Variants are produced by native `move` and `resize` operations on unlocked, non-camera objects. Shifts are bounded at ±0.5 m and sizes at ±10%. A variant that breaks `validateScene` or a hard constraint is dropped, not repaired. Variants inherit their parent's family, and so its split. Judgments and edits do not transfer to variants.
- **Revocation.** Revoking a fingerprint excludes every example that cites it, including records that still show a grant. Withdrawal follows `parentId` and borrowed recipes through `derivedFrom`. Keep withdrawn source links when assigning split groups so withdrawal preserves held-out isolation.
- **Reproducibility.** The manifest records the dataset version (`DATASET_VERSION`, now `corpus-2026-12-12.1`), its seed, the generator version (`native-variants/1`) and a SHA-256 digest over canonical JSON. The result does not depend on input order. Parents are handled before variants by ancestor depth, then by ID.
- **Counts.** `counts` gives entries per split and per domain, variants, training-eligible entries and exclusions.
- **Authored fixtures.** These are six authored examples. The Dec 12 additions are an exhibition whose route a plinth blocks until the recorded edit moves it, a film set whose source fingerprints are pinned (`PINNED_FILM_SOURCES`), and a venue whose required clearance is unknown. The stairwell's shot list is scoped to evaluation only, so it gets no variants and is not training-eligible. Conformance tests are in `worker/test/corpus-conformance.test.ts`.

## Withdrawal reports

Run the reporter against the archived example array used to build the prior manifest, including original variants and source and family links. Use the prior manifest digest from the published snapshot and supply that build's seed, held-out family IDs and earlier withdrawn fingerprints. Add the new fingerprints and the checkpoint inventory to a `scenographist.corpus-withdrawal-request/v1` JSON file.

| Request field | Value |
| --- | --- |
| `schema` | `scenographist.corpus-withdrawal-request/v1` |
| `priorManifestDigest` | Published SHA-256 digest of the prior manifest |
| `seed`, `heldOutFamilies`, `previouslyWithdrawn` | Inputs that reproduce the prior manifest |
| `withdrawn` | Array of newly withdrawn source fingerprints |
| `checkpoints` | Array of records with `id`, `trainingEntries` and `parents`. Training entry IDs refer to the prior manifest's eligible training split. Parents refer to other IDs in this inventory. |

```bash
node --import tsx script/report-corpus-withdrawal.ts archived-examples.json request.json > withdrawal.json
```

The output contains the replacement manifest and a digest-bearing report. The report lists entries removed from the prior manifest and every supplied checkpoint affected by its own training inputs or by a parent. Run it for each historical snapshot with its matching inventory and retain `report.withdrawnFingerprints` as the cumulative blocklist for later builds. Keep the withdrawn source and family links available to the build when later inputs still borrow from those families. Checkpoint coverage depends on the supplied inventory. The command operates offline and leaves checkpoint storage untouched.

## Evaluation

Every runner gets the same frozen held-out briefs: one venue, one game and one film brief. They are refused if they share a family with the corpus.

- **`authored-rules/2`.** A deterministic lexicon-and-layout baseline written by S11. **Caveat:** its lexicon and the held-out briefs come from the same author, so its 100% feature coverage is an upper bound, not evidence. Version 1 failed the venue's 1 m clearance. Version 2 places seating in front of the stage and equipment by its own rules (#1154), so it passes. The seating place is the Studio palette's own default.
- **Recorded baseline.** `recordedRunner` reads `scenographist.baseline-recordings/v1`: a pinned model ID, the assistance-list version (`docs/assistance-models.md`), and one response per brief. A brief without a recording is reported as `missing`. A recording marked `synthetic` is reported as synthetic, never as model evidence. **No recordings exist yet.** Making them needs the owner's model choice (#400) and an approved paid run.
- **Metrics.**
  - Requested features covered.
  - Hard failures by type: native violation codes, constraint kinds and `missing-reference`.
  - Edit survival: a designer move, then save and reload as canonical JSON.
  - Cue residual in seconds against the fixture tick targets.
  - Cost and latency: `"unknown"` unless every scored brief carries a measured value.
- **Export.** The export holds the aggregates per runner and per domain, plus up to *n* failure examples. Each example carries only IDs, the kind and a message of at most 200 characters; never brief text or a raw response.

Regenerate the committed results (the test fails if they drift):

```bash
npx tsx script/evaluate-corpus.ts > evals/corpus/results.json
```
