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
- **References.** Each one has a SHA-256 fingerprint, an origin (`authored`, `licensed`, `client` or `public-domain`) and a permission record (status, basis, date, and the role that recorded it).
- **Measurements, per dimension.** Each records its provenance: `surveyed`, `drawing`, `brief`, `estimated` or `unmeasured`. An unmeasured value is null and stays null.
- **Revisions of an editable recipe.** The recipe is today's native scene objects, checked by `validateScene`.
- **Inert sound and time references.** These carry S09 cue IDs and tick targets. They never hold tracks or levels.
- **Expert edits.** Each edit is a list of native `SceneOp`s that must turn the `before` revision into the `after` revision exactly.
- **Outcomes, per revision.**
- **Reviewer judgments.** These come from an anonymous `reviewer-…` code and are kept apart from machine checks.
- **Hard constraints.** These are `min-clearance`, `route-order` and `camera-inside`.

Refusals and defaults:

- **Permissions.** An example is refused if any reference has a permission that is `unresolved` or `revoked`.
- **Client work.** Client work (`privacy.client`) is excluded from training by default. It is included only with `trainingUse: "included"` and a consent record.

G2's composition document (#379, S03) is not published yet. When it is, recipe revisions gain definitions and instances. The provenance fields above do not change.

## Manifest

- **Splits.** Each family is assigned to train, validation or test (70/15/15) using SHA-256 of `seed:group`. Families that share any source fingerprint form one group, so a source never crosses splits.
- **Variants.** Variants are produced by native `move` and `resize` operations on unlocked, non-camera objects. Shifts are bounded at ±0.5 m and sizes at ±10%. A variant that breaks `validateScene` or a hard constraint is dropped, not repaired. Variants inherit their parent's family, and so its split. Judgments and edits do not transfer to variants.
- **Revocation.** Revoking a fingerprint excludes every example that cites it and every descendant of those examples. A variant whose parent is absent is never admitted.
- **Reproducibility.** The manifest records its seed, the generator version (`native-variants/1`) and a SHA-256 digest over canonical JSON.

## Evaluation

Every runner gets the same frozen held-out briefs: one venue, one game and one film brief. They are refused if they share a family with the corpus.

- **`authored-rules/1`.** A deterministic lexicon-and-layout baseline written by S11. **Caveat:** its lexicon and the held-out briefs come from the same author, so its 100% feature coverage is an upper bound, not evidence. It still fails the venue's 1 m clearance, which is a real finding of the baseline.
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
