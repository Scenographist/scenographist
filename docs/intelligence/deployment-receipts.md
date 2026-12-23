# Deployment receipts (SCENO-INT-28, #608)

`scripts/deployment/receipt.ts` records three fixture-only receipts about a
release. It reuses the existing release checks and does not change them:

| Receipt | Built from | Answers |
|---|---|---|
| `identity` | the commit, the client's `build.json` (`build-manifest.ts`), and the migration history read from Git objects by `readHistoryBase()` (`history.ts`, #486) | which release this is |
| `health` | the GET-only `smoke()` (`smoke.ts`, #474) run against a **loopback** origin | what the smoke found, check by check |
| `rollback` | two identity receipts, with each side's history read again from its commit and compared by `compareD1()` and `compareDurableObjects()` | can the earlier release's code be restored over the current one? |

Nothing here deploys, reads a token, calls a provider or opens a socket to
anything but loopback. Every receipt has `mode: "fixture"`. The validator
refuses `live`, and `healthReceipt()` refuses any origin that is not
`http://127.0.0.1`, `http://localhost` or `http://[::1]` before it makes a
request.

The shared schemas of #583 have no deployment kind, so `validateReceipt()` is
the closed check of these receipts. Digests use the same canonical JSON as
#583's `recordDigest()`.

## Receipt source and environment

`release-evidence.ts` adds `sceno.intelligence.release-evidence/v1` for offline
qualification. `simulatedReleaseEvidence(receipt)` wraps the existing fixture
receipt with a `simulated` evidence label and a `fixture-only` qualification.
A simulation can target production-like configuration and still carries only
simulation evidence.

`observedReleaseEvidence(root, { manifest, bytes }, trusted)` qualifies an
already collected observation. The collector supplies the manifest digest and
the exact GitHub repository, revision, workflow, run, attempt, job, artifact and
member expected from independently obtained metadata. Trusted release metadata
additionally names the deployment ID, observation time, environment, operation,
build and the prior commit for a rollback. The cited member is closed
`sceno.intelligence.deployment-observation/v1` JSON with those matching
observation fields and the normalized smoke outcome, check flags and release
pair. The verifier reads the declared migration history from the pinned Git
commit and applies preview Durable Object overrides for staging and production
overrides for production.

For an observed receipt, passing compatible release attribution plus completed
hydration yields `verified`. Failed health yields `failed`. Static-only
checks or unknown release attribution yield `inconclusive`. Rollback evidence
retains the distinct prior and restored revisions. The observed mode requires
an authorized historical artifact and separate trusted metadata for the same
operation. An ordinary fixture or dry run cannot supply those facts.

`validateReleaseEvidence(document)` is the closed check of a stored document. It
recomputes the digest and the qualification. It refuses a simulation relabelled
as staging or production, a staging document relabelled as production, a
qualification its health does not support, and an observation without
provenance. It checks consistency only: an invented observation that agrees with
itself passes. To authenticate one, run `observedReleaseEvidence()` again on the
artifact and trusted metadata.

The implementation reads only local Git objects and supplied evidence. It
does not run deployments, network smoke or migrations. The history describes
declared migrations from Git. It does not attest the database contents.
Workflows and release gates do not consume these receipts. Local testing used
synthetic observations for both target environments. Actual staging and
production acceptance still requires separately authorized readback.

## Use

```bash
node --import tsx scripts/deployment/receipt.ts identity <commit> dist/public/build.json current.json
node --import tsx scripts/deployment/receipt.ts identity <earlier-commit> <earlier build.json> target.json
node --import tsx scripts/deployment/receipt.ts rollback current.json target.json rollback.json
```

`--root <repo>` reads Git objects from another checkout. The health receipt
has no command-line entry. It is a function that tests call with a stub
`fetch`, so no command can point it at a live deployment.

| Exit | Meaning |
|---|---|
| 0 | written |
| 1 | written; the rollback is `blocked` |
| 2 | nothing written: invalid commit, build manifest, identity receipt or history |

Errors print a fixed message. Refs, paths and Git output are not echoed.

## Fields

All three receipts have `schema` (`sceno.intelligence.deployment-receipt/v1`),
`mode` (`fixture`), `kind` and `digest`. The `digest` is the SHA-256 of the
receipt's canonical JSON (keys sorted, no whitespace) without `digest`.
Unknown fields are refused.

- **identity:** `commit` (40 hex), `build {buildId, entry, entrySha256}`
  (checked by `parseBuildManifest`), and `migrations {d1Count, d1Digest,
  durableObjectCount, durableObjectDigest}`. `d1Digest` covers the sorted
  `(name, sha256)` list. The Durable Object list is the top-level
  `[[migrations]]` of `wrangler.toml` at that commit.
- **health:**
  - `release` is the identity digest.
  - `environment`.
  - `origin` is always `"loopback"`. The URL itself is not stored.
  - `outcome` is `passed` or `failed`.
  - `code` is one of the smoke codes, `SMOKE` for an error with no code (a refused connection, a timeout), or `null`.
  - `checks {health, unauthorized, spa, buildId, asset, deepLink, hydration}`.
  - `releasePair` is the state of `probeReleasePair`.

  A failed smoke keeps true only the checks that ran before the failing one. A failure inside the browser keeps all the static checks. A `passed` outcome with any false check, or with a code, is refused.
- **rollback:** `current` and `target` identity digests; `verdict` is `code-only` or `blocked`; `reasons` is a sorted subset of the values below; `d1Added` lists the sorted migration names; `durableObjectsAdded`.
  - `same-release`: informational, not blocking.
  - `d1-migrations-added`: blocking.
  - `durable-object-migrations-added`: blocking.
  - `history-diverged`: blocking. A migration was edited, deleted, renamed or reordered between the two commits.

  The validator checks that the verdict, the reasons and the added lists agree.

D1 and Durable Object migrations are never rolled back here. A rollback is
`code-only` only when the target has every migration the current release has.
Otherwise the earlier code would run against a newer schema, and whether that
is acceptable is an owner decision, so the receipt says `blocked`.

## Evidence (actual runs, 19 December 2026)

Base `9f0cde63ad632c58d2c03a0cfa8896b4de8438ce`, Node v22.23.5:

- `node --import tsx --test scripts/deployment/receipt.test.ts`: 15 of 15 passed.
- `npm run test:deployment` (the existing CI step, which now includes the new file): 146 tests, 141 passed, 0 failed. The other 5 are the existing browser-hydration cases, which are skipped locally without `SCENOGRAPHIST_SMOKE_HYDRATE`.
- `npm run check:deployment`: no errors.
- Real commits, with a **fixture** `build.json` because no client was built or deployed:
  - identity at `9f0cde6`: 30 D1 migrations, 2 Durable Object migrations;
  - identity at `5e6d4f6` (the parent of `0a62256`, which added credit reservations): 29 D1 migrations;
  - rollback `9f0cde6 → 5e6d4f6`: `blocked`, `d1-migrations-added`, `d1Added: ["0029_workspace_credit_reservations.sql"]`, exit 1;
  - rollback `9f0cde6 → 9f0cde6`: `code-only`, `same-release`, exit 0;
  - the identity receipt was written three times and was byte-identical each time (SHA-256 `71bd3863…5f0b89`).

Negative controls in the test file:
- six broken stub deployments, each failing with its own code and keeping only the earlier checks;
- a hydration mismatch;
- a refused connection, which is a failure with every check false;
- seven non-loopback or malformed origins, refused before any request;
- a `live` identity;
- a tampered digest, an unknown field, a code-only verdict over an added migration, unsorted reasons and an unsafe migration name;
- a health pass that has a false check or carries a code;
- a history that does not match its identity receipt.

## Limitations

- A fixture receipt says nothing about a real deployment. It shows that the
  receipt logic is correct against stubs and real Git history. A receipt from a
  live release would need its own owner-approved mode, which this module does
  not have.
- Hydration runs only when the caller passes a probe. By default the health
  receipt records `hydration: "not-run"`, and does not start a browser.
- Only the top-level Durable Object migrations are read, as in
  `durableObjectHistory(config, "local")`. Per-environment overrides in
  `[env.*]` are not compared.
- `code-only` means that no migration stands in the way. It does not show that
  the earlier code works.

## Failure handling and rollback

Any invalid input throws or exits 2, and nothing is written. Problems in a
receipt are listed by code and never repeat the input. To roll this change
back, revert the commit that adds `receipt.ts`, `receipt.test.ts` and this
page. No workflow, gate, smoke, preflight or history behaviour changes. The
test file runs under the existing `test:deployment` step only because it
matches that step's glob.
