# Trusted local pull collector (SCENO-INT-15, #595)

`scripts/intelligence/collector.mjs` collects one GitHub Actions run attempt
from outside the run: its metadata and its artifacts. It is read-only, and
nothing from the run is executed, imported or rendered. Contract
`sceno.intelligence.collection/v1`.

It builds on:
- **#586**, `manifest.mjs`: binds an artifact's files to the run that produced it.
- **#587**, `bounded-input.mjs` and `redact.mjs`: byte caps, strict parsing, the
  zip reader and redaction.

Durable backfill over many runs, checkpoints and retries is #596. Publishing a
manifest digest from the producing job is #588. Record schemas are #583.

## Trust model

The collector believes only:
- what the caller already holds: the repository, run ID, attempt and, per
  artifact, the manifest digest and job (`expect`);
- what the REST API says about the run and its artifacts.

Nothing inside a downloaded zip is a source of truth, including its own
`manifest.json`. The zip is evidence, checked against those two sources.

| Check | Against | On failure |
|---|---|---|
| Run ID, attempt and repository in the run metadata | the request | the whole run is refused (`metadata-mismatch`) |
| Artifact's run ID and head SHA | the run metadata | `refused`, `metadata-mismatch` |
| Zip bytes | GitHub's recorded `digest` (`sha256:…`) and `size_in_bytes` | `refused`, `zip-digest-mismatch` / `size-mismatch` / `no-artifact-digest` |
| Zip structure | `readZip` (#587) | `refused`, `zip-refused`, with `zipCode` naming the #587 code |
| `manifest.json` digest | `expect[name].manifestDigest` | `refused`, `manifest-digest-mismatch` |
| Manifest identity | repository, head SHA (or `expect`'s `testedSha`), workflow file, run ID and attempt from the API; job from `expect` | `refused`, `identity-mismatch` |
| Members | the manifest, byte for byte, in memory | `refused`, `missing-member` / `member-mismatch` / `extra-member` |
| Provenance | head repository equals the repository; event is `push`, `pull_request`, `merge_group`, `workflow_dispatch` or `schedule` | `untrusted`, `fork` / `untrusted-event` |

### Where `expect` comes from

`verified` means the artifact matches the manifest digest the caller supplied,
so it means only as much as that digest's source.

In a `pull_request` or `merge_group` run, the code that builds the manifest and
publishes its digest (#588) is the pull request's own code. If the caller reads
`expect` from that same run (a job output, step summary, check run or
artifact), the pull-request author controls both the manifest and its digest.
`verified` then means only "internally consistent".

`expect` must therefore come from a channel the run's own code cannot write:
- the caller's own record of an earlier verified run;
- a job defined by the workflow file at a protected base commit and kept apart
  from the pull request's code (#582);
- or the person running the collector.

The run record says which runs need this care. `trust.pullRequestCode` is
`true` for every event except `push`, `workflow_dispatch` and `schedule`, and
for any fork. Consumers should keep `trust.event` and `trust.pullRequestCode`
with every record they ingest (#599).

## Outcomes

Each artifact gets exactly one outcome. Only `verified` may count as a pass.

| Outcome | Meaning |
|---|---|
| `verified` | All checks passed: digest, structure, manifest binding, provenance. |
| `unbound` | The bytes are intact and well formed, but there is nothing to bind them to: the caller gave no `expect` entry (`no-trusted-manifest`), or gave none and the zip has no manifest (`no-manifest`). |
| `untrusted` | Intact and bound, but the run came from a fork or from an event such as `pull_request_target` or `workflow_run`. Those events run base-branch credentials over pull-request content. |
| `refused` | An integrity, structure or binding check failed, two artifacts share a name (`duplicate-artifact`), the artifact could belong to another attempt (`ambiguous-attempt`), or its name holds a secret shape (`secret-in-name`; the record then has no name). A member whose path holds one is recorded as `redacted-name-<n>` and not stored. |
| `missing` | Expired, gone (`410`), storage not answering `200` (`download-failed`), or expected but not listed (`not-listed`). |

Problem codes are closed (`PROBLEMS`). They carry no input text.

## Use

```bash
GITHUB_TOKEN=<read-only token> node scripts/intelligence/collector.mjs \
  Scenographist/scenographist <run-id> <attempt> --out <store> [--expect expect.json]
```

`expect.json` maps artifact names to `{ "manifestDigest": "<64 hex>", "job": "<job id>" }`.
A `pull_request` run tests the merge commit, not the head SHA the API gives, so
its artifacts verify only with that commit as an extra `"testedSha"`.

| Exit | Meaning |
|---|---|
| 0 | every artifact is `verified` |
| 1 | at least one artifact is not `verified`; one line per artifact on stdout |
| 2 | bad arguments, unreadable or mismatched run metadata, a store that already holds the artifact, or a download that may still succeed (nothing is stored: run it again) |

The token needs only `actions: read`.

## Network and credentials

- **Methods and hosts:** `GET` only. Metadata comes from `api.github.com`, and
  each response is capped at 4 MiB and parsed by the strict parser of #587.
- **Downloads:** the API answers with a `302` to signed storage. `fetch` is
  called with `redirect: 'manual'`, so the runtime never follows that redirect
  with the token attached. The collector follows it once, itself, and only:
  - to `https` with no user information and no port;
  - to a host ending in `.blob.core.windows.net` or
    `.actions.githubusercontent.com`;
  - with no `authorization` header;
  - with `redirect: 'error'`, so storage cannot bounce it further.
- **Byte limit:** the download is cut off at the listed `size_in_bytes`, and
  never above 64 MiB.
- **Signed URL:** never logged, stored or put into an error message. It is a
  credential.

## What is persisted

`writeCollection(outDir, collection)` writes one run attempt,
`<outDir>/<run>/<attempt>/`, whole or not at all:
- `_run.json`: run, trust, and every artifact's name, outcome and problems.
  This includes refusals with no usable name (`name: null`), which have no
  directory of their own. The leading `_` cannot clash with an artifact name.
- **A refused artifact is only named in `_run.json`.** It gets no directory,
  no `record.json` and no files, so nothing it carried is kept as evidence
  (CI24 test 1: "Refused. No record is stored."). The `_run.json` line keeps
  the refusal closed and auditable: name, `refused` and its problem codes.
- `<artifact>/record.json`, for every other outcome: run, trust, artifact, outcome, problems, and for
  every member:
  - path, size and SHA-256 of the original bytes;
  - `stored`;
  - when stored, `storedSha256`, the SHA-256 of the redacted file actually
    written, so ingestion (#599, #602) can check each file it receives;
  - when a member was not stored, the #587 code that refused it;
- `<artifact>/files/<member>`, redacted:
  - `.jsonl` through `prepareJsonl`;
  - `.json` through `redactValue` and `assertNoSecrets`.

**Text files and multi-line strings are never stored** (`raw-text`). Pattern
redaction cannot promise that free text holds no secret: a password in a
sentence or after `mysql -p` has no shape to find. So a `.txt` or `.log` member,
and a `.json` or `.jsonl` member with a string that runs over several lines, is
recorded by hash only.

**A log can still be stored in another form.** Written as JSON lines, as an
array of lines, with its line breaks escaped twice or replaced, or encoded, it
is not recognised as a log and is stored after pattern redaction. A store made
before this rule keeps the text files it holds. Backfill no longer accepts such
an attempt: see "A store from before today's rules" in [backfill.md](backfill.md).

Everything else, including every script, binary, image or HTML file, is
recorded by hash and never written. A member that does not parse strictly is
not stored either.

Hashes are of the original bytes, so they still match the manifest. The
stored files are the redacted text, so they do not.

The whole attempt is built under a temporary name next to it:
1. The attempt directory is claimed with an exclusive `mkdir`. Two collectors
   of the same attempt cannot both succeed; the second gets
   `already-collected`.
2. The build is renamed over that empty claim.
3. The parent directory is fsynced.

`rename(2)` replaces only an empty directory, and here that is the claim made
in step 1. Files are `0600`, directories `0700`, and every file is fsynced. If
any write fails, the temporary directory and the claim are removed, and
nothing of that attempt remains.

## Tests

`node --test scripts/intelligence/collector.test.mjs` runs in `workflow-lint`
through the existing `scripts/intelligence/*.test.mjs` step. It is offline:
- a fake `fetch` serves synthetic responses shaped like the REST API;
- zips are built in the test by a deterministic stored-only writer;
- secrets are assembled at runtime.

Of the CI24 tests (#597, [list](https://github.com/Scenographist/scenographist/issues/597#issuecomment-7873931765)), these cover cases 1–8, 11 and 12 within this scope:

| CI24 | Test |
|---|---|
| 1 forged receipt | a manifest naming another commit, run, attempt, workflow, repository, artifact or job |
| 2 post-upload change | one flipped bit in the served zip |
| 3 self-supplied digest | a member changed and the manifest rebuilt to agree with it |
| 4 PR content execution | a `postinstall` script and `package.json` in the artifact; a sentinel file proves nothing ran, and no script is stored |
| 5 fork / `pull_request_target` | fork, `pull_request_target`, `workflow_run`, both, a deleted head repository |
| 6 zip attacks | `..`, absolute path, symlink, exec bit, ELF magic, case-folded duplicate |
| 7 prompt injection | an instruction in a test title changes no outcome and is kept as data |
| 8 secret in artifact | tokens in JSONL, JSON under a credential key and a log; no secret in any written file |
| 11 missing is never a pass | expired flag, `410`, `404`, storage `403`, expected but not listed |
| 12 exact binding | missing, extra and changed members |

Cases 9 and 10 (idempotent re-collection, re-run attempts) belong to #596.
`already-collected` is the guard they will build on.

**Mutation check, run locally on 19 December 2026.** 51 guards were removed
in turn, and 50 of them turned at least one test red. The guards include:
- the token header, the redirect modes, and the host, scheme, port and user
  checks;
- the size cap and the digest checks;
- the manifest, identity, member, provenance and duplicate checks;
- redaction, `storedSha256` and `pullRequestCode`;
- the file mode, the exclusive claim, temporary-directory cleanup and paging.

The survivor is removing the claim directory when the rename fails after a
successful claim. That needs a file-system fault to reach. Without it, a failed
rename would leave an empty claim, and the attempt would read as
`already-collected`, which fails closed.

## Limitations and unknowns

- **One live run so far.** On 25 December 2026 a reviewer ran the command on pull
  request run `51557606608`, with no token set in the shell. One artifact was
  `verified` with the digest from that run's own job log (so consistent, not trusted), eight were `unbound`, one was
  `refused`, and every stored file matched its digest. An expired token, a rate
  limit, a fork and a run with several attempts are tested with synthetic
  answers only.
- **`receiving-blender` is always `refused` (`invalid-manifest`).** It carries a
  `manifest.json` of its own format (`scripts/receiving/stage_evidence.py`),
  under the name this collector reads as the #586 manifest.
- **GitHub's digest is computed by the uploading runner.** It proves the bytes
  did not change after upload. It does not prove the job was honest; that is
  the manifest and job separation (#586, #582).
- **Artifacts are listed per run, not per attempt.** Since #596, an artifact
  created outside the attempt's `[run_started_at, updated_at]` window is left
  out and counted in `otherAttempts`. Inside the window, or without usable
  times, a trusted manifest's `runAttempt` binds it (`identity-mismatch`).
  Without one, the collector reads the run's other attempts and refuses the
  artifact (`ambiguous-attempt`, nothing downloaded) when another attempt's
  window also holds it, when a time is missing, the other attempt is gone or
  its metadata is not its own, or when there are more than 20 other attempts.
  Any other error there, and an attempt still under way without times, ends the
  collection without a record, because a refusal is stored for good. A run with one attempt is never ambiguous. This costs one
  extra request per collected attempt, plus one per other attempt, and only
  when an artifact has no `expect` entry.
- **IDs and errors:** each record has an idempotent `id` (`eventId`). Errors
  carry the HTTP `status` (`null` for a failed request), and `isTransient`
  classifies them for retries (#596): a failed request, `429`, `5xx`, and a
  `403` that is a rate limit (`x-ratelimit-remaining: 0` or `retry-after`).
  A rate limit sets `rateLimited`, and `retryAfterMs` when the server said how
  long to wait. A download that failed with a transient error is still a
  `missing` record, marked `downloadTransient` (with `retryAfterMs` when
  given), so a caller such as the backfill can try again instead of storing
  it.
- **Exit code:** `unbound` is not a failure of the collector. The CLI still
  exits `1` unless everything is `verified`.
- **Whole zip in memory:** the zip is read into memory (64 MiB at most), as
  `readZip` requires.
- **Record schema:** `_run.json` and `record.json` follow the closed schema
  `schemas/intelligence/collection.v1.schema.json`. `validateCollectionRecord`
  checks it, and that IDs, trust and outcomes agree with the rest of the record.
  `writeCollection` stores nothing if either record fails (`invalid-record`).
  It is separate from the eight kinds of #583, whose registry it does not change.

## Rollback

Revert the commit. This removes:
- the module and its tests;
- this page.

No workflow changed, and nothing else imports the collector.
