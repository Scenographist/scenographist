# Artifact manifest and trusted digest (SCENO-INT-06, #586)

`scripts/intelligence/manifest.mjs` binds an artifact directory to the run that
produced it, and checks it later against expectations the checker already holds.

- **`build`** lists every file in the directory (path, size, SHA-256). It binds
  the list to the repository, tested commit, workflow file, run ID, run attempt,
  job and artifact name. It writes `<dir>/manifest.json` and prints the
  manifest digest.
- **`verify`** checks the directory and its manifest against the expected digest
  and identity. These come from **trusted metadata**, never from the artifact.
  The manifest inside the artifact is evidence to check, not a source of truth.
  Anyone who can change the files can also rewrite a manifest that agrees with
  them. Only a digest recorded outside the artifact catches that.

Offline only: no upload, no API call, no token. Producing manifests in CI and
passing the digest between jobs is SCENO-INT-08 (#588). Reading a digest
back from GitHub in a pull collector is SCENO-INT-15 (#595).

The closed schema is `schemas/intelligence/manifest.v1.schema.json` (SCENO-INT-03,
#583). `validateManifest()` runs the shared validator (`validate('manifest', doc)` in
`scripts/intelligence/schemas.mjs`) first, reporting its errors as
`CODE at /json/pointer`, then this module's own consistency checks. A writer
refuses to write a document either one rejects.
`canonical()` and `manifestDigest()` are the shared `canonicalJson()` and
`manifestDigest()` from `schemas.mjs`. The verify CLI reads up to 16 MiB of
strict UTF-8 JSON and refuses ambiguous input, including duplicate keys, before
computing the digest.

## Where the trusted digest comes from

| Consumer | Trusted source | Not trusted |
|---|---|---|
| A later job in the same run | the producing job's `outputs` (the `manifest-digest=` line), read through `needs.<job>.outputs` | `manifest.json` in the downloaded artifact |
| A collector outside the run | its own record of which run, attempt, job and artifact it asked for, plus a digest from the run's own metadata | anything inside the downloaded zip |

The identity fields (`--sha`, `--run`, `--attempt`, `--job`, `--name`,
`--workflow`, `--repository`) must also come from the verifier's own context.
A valid digest of the wrong run is still refused.

## Use

```bash
# producing job (GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT and GITHUB_JOB are required)
node scripts/intelligence/manifest.mjs build test-results/receipt --name studio-e2e-1 --sha "$GITHUB_SHA"
```

The command prints `manifest-digest=<64 hex>`, so it can be appended to
`$GITHUB_OUTPUT`.

```bash
node scripts/intelligence/manifest.mjs verify downloaded/studio-e2e-1 \
  --digest "$TRUSTED_DIGEST" --name studio-e2e-1 --sha "$GITHUB_SHA" \
  --run "$GITHUB_RUN_ID" --attempt "$PRODUCER_ATTEMPT" --job studio-e2e-shard
```

| Exit | Meaning |
|---|---|
| 0 | built, or verified |
| 1 | not verified; one line per problem |
| 2 | nothing usable: bad arguments, no run identity for `build`, invalid identity, an unsafe directory for `build` |

## Manifest

| Field | Content |
|---|---|
| `schema` | `sceno.intelligence.manifest/v1` |
| `repository`, `testedSha` | `owner/name`; 40 lowercase hex |
| `workflow` | `{ path, runId, runAttempt, job }`; the path is under `.github/workflows/` |
| `artifact` | `{ name }`, an upload-artifact name (letters, digits, `.`, `_`, `-`) |
| `members[]` | `{ path, size, sha256 }`, sorted by path, unique, no two differing only in case; `manifest.json` at the root is not a member |

**Digest:** SHA-256 over the canonical JSON of the whole manifest: keys sorted
at every level, no whitespace. The digest is not stored in the manifest. Python's
`json.dumps(m, sort_keys=True, separators=(',', ':'), ensure_ascii=False)`
gives the same bytes, and the fixture digest was reproduced that way.

**Paths:** `/`-separated segments of letters, digits and `. _ @ + -`; no `.`
or `..` segment, no empty segment; at most 16 levels deep and 512 characters.
No segment starts with `-`, which a command-line tool would read as an option.
No segment is a Windows reserved device name (`CON`, `PRN`, `AUX`, `NUL`,
`COM1`–`COM9`, `LPT1`–`LPT9`, any case, with or without an extension). This is
the same rule as `safePath` in `scripts/intelligence/bounded-input.mjs` (#587).
Whichever lands second imports the other.

**Limits:** 10,000 members and 2 GiB in total.

## Verification problems

| Code | Cause |
|---|---|
| `no-trusted-digest`, `no-trusted-identity` | the verifier gave no valid expected digest or identity |
| `missing-manifest`, `invalid-manifest` | no `manifest.json`, or it fails the closed check |
| `digest-mismatch` | the manifest is not the one the trusted side recorded |
| `repository-mismatch`, `commit-mismatch`, `workflow-mismatch`, `run-id-mismatch`, `run-attempt-mismatch`, `job-mismatch`, `artifact-mismatch` | the manifest names a different origin than expected |
| `missing-member`, `member-mismatch`, `extra-member` | a listed file is absent or has other bytes, or an unlisted file is present |
| `unsafe-member` | a symlink, device or unsafe name; it is reported, never followed or read |
| `too-many-members`, `too-large`, `unreadable-artifact` | limits, or the directory cannot be read |

Paths in problems are given only when they pass the path rules.

## Tests

`scripts/intelligence/manifest.test.mjs` runs in `workflow-lint`.

Fixtures:
- `fixtures/manifest/artifact/` is a three-file artifact with its built manifest.
- `fixtures/manifest/trusted.json` is the verifier's trusted metadata.
- The member hashes were checked with `sha256sum`, and the digest with Python.

Positive cases:
- the golden artifact verifies;
- `build` is deterministic and reproduces the stored manifest;
- the digest ignores key order in the file.

Negative cases:
- a forged manifest rebuilt to match changed files verifies against its own
  digest but is refused against the trusted digest;
- another commit, repository, artifact, run, attempt, job or workflow;
- a changed member of the same size, a missing member and an extra member;
- a symlink and an unsafe name;
- for the closed check: an unknown field, an extra member field, unsorted or
  duplicate members, a `..` path, `manifest.json` as a member, a short hash, a
  non-hex commit, attempt 0, and members differing only in case;
- a missing or short trusted digest, and a missing trusted identity;
- `build` with an invalid identity;
- every CLI exit code.

## Limitations

- The manifest proves which bytes a job handed over. It does not prove that the
  job computed them honestly. A step in the producing job can still write
  anything; job separation and authority are SCENO-INT-02 (#582).
- An empty directory gives a valid manifest with no members. Whether an empty
  artifact is acceptable is the consumer's decision.
- Files are hashed after listing. A file changed between the two steps gives a
  mismatch, which is refused, not hidden.
- GitHub's own artifact digest (of the zip) is a different value. Binding the two
  belongs to the collector (#595).

## Rollback

Revert the commit. This removes:
- the module, its fixtures and this page;
- the `node --test scripts/intelligence/*.test.mjs` step in `workflow-lint`.

The step goes only if no other `scripts/intelligence` test needs it.
Nothing else depends on this.
