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
| Manifest identity | repository, head SHA, workflow file, run ID and attempt from the API; job from `expect` | `refused`, `identity-mismatch` |
| Members | the manifest, byte for byte, in memory | `refused`, `missing-member` / `member-mismatch` / `extra-member` |
| Provenance | head repository equals the repository; event is `push`, `pull_request`, `merge_group`, `workflow_dispatch` or `schedule` | `untrusted`, `fork` / `untrusted-event` |

## Outcomes

Each artifact gets exactly one outcome. Only `verified` may count as a pass.

| Outcome | Meaning |
|---|---|
| `verified` | All checks passed: digest, structure, manifest binding, provenance. |
| `unbound` | The bytes are intact and well formed, but there is nothing to bind them to: the caller gave no `expect` entry (`no-trusted-manifest`), or gave none and the zip has no manifest (`no-manifest`). |
| `untrusted` | Intact and bound, but the run came from a fork or from an event such as `pull_request_target` or `workflow_run`. Those events run base-branch credentials over pull-request content. |
| `refused` | An integrity, structure or binding check failed, or two artifacts share a name (`duplicate-artifact`). |
| `missing` | Expired, gone (`410`), storage not answering `200` (`download-failed`), or expected but not listed (`not-listed`). |

Problem codes are closed (`PROBLEMS`). They carry no input text.

## Use

```bash
GITHUB_TOKEN=<read-only token> node scripts/intelligence/collector.mjs \
  Scenographist/scenographist <run-id> <attempt> --out <store> [--expect expect.json]
```

`expect.json` maps artifact names to `{ "manifestDigest": "<64 hex>", "job": "<job id>" }`.

| Exit | Meaning |
|---|---|
| 0 | every artifact is `verified` |
| 1 | at least one artifact is not `verified`; one line per artifact on stdout |
| 2 | bad arguments, unreadable or mismatched run metadata, or a store that already holds the artifact |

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

`writeCollection(outDir, collection)` writes
`<outDir>/<run>/<attempt>/<artifact>/`:
- `record.json`: run, trust, artifact, outcome, problems, and every member's
  path, size and SHA-256, with `stored` and, when refused, the #587 code;
- `files/<member>`, redacted:
  - `.jsonl` through `prepareJsonl`;
  - `.json` through `redactValue` and `assertNoSecrets`;
  - `.txt` and `.log` through `redactString` and `assertNoSecrets`.

Everything else, including every script, binary, image or HTML file, is
recorded by hash and never written. A member that does not parse strictly is
not stored either.

Hashes are of the original bytes, so they still match the manifest. The
stored files are the redacted text, so they do not.

Each artifact directory is built under a temporary name and renamed into
place. Files are `0600`, directories `0700`, and every file is fsynced. An
existing artifact directory is never overwritten (`already-collected`). If a
write fails, the temporary directory is removed.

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

**Mutation check, run locally on 19 December 2026.** Each of 46 guards was
removed in turn, and each removal turned at least one test red. The guards
include the token header, the redirect modes, the host, scheme, port and user
checks, the size cap, the digest, manifest, identity, member, provenance and
duplicate checks, redaction, the file mode, overwrite protection, cleanup and
paging.

## Limitations and unknowns

- **Not run against the live API.** This session cannot reach GitHub's artifact
  storage. The response shapes follow the REST API documentation (version
  `2022-11-28`), but the following are unverified against a real run:
  - the redirect hosts;
  - the `@ref` suffix on a run's `path`, which is handled whether or not it is
    there;
  - the `digest` field on artifacts uploaded with `actions/upload-artifact`
    v4.
- **GitHub's digest is computed by the uploading runner.** It proves the bytes
  did not change after upload. It does not prove the job was honest; that is
  the manifest and job separation (#586, #582).
- **Artifacts are listed per run, not per attempt.** An artifact from another
  attempt is caught by the manifest's `runAttempt` (`identity-mismatch`), and
  an unbound one cannot be told apart. #596 should record this.
- **Exit code:** `unbound` is not a failure of the collector. The CLI still
  exits `1` unless everything is `verified`.
- **Whole zip in memory:** the zip is read into memory (64 MiB at most), as
  `readZip` requires.
- **Record schema:** the record has no schema in #583 yet. When #661 lands, the
  record and its member list should become a closed schema there.

## Rollback

Revert the commit. This removes:
- the module and its tests;
- this page.

No workflow changed, and nothing else imports the collector.
