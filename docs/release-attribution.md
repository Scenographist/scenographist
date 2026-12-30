# Separate frontend and API attribution

Refs #354, #150. This is engineering preparation and local evidence. No preview
or production deployment, resource, DNS, secret or owner configuration was changed.

The public hostname exposes two independent documents:

- `/release.json`, sealed with the frontend build: component, artifact ID (the
  existing shell/build.json ID), source revision or null, build time, API and
  capability contract versions.
- `/api/release`, served through the existing Pages service-binding proxy or
  directly by the Worker: its own allowlisted build record, observation time
  and optional **serving Worker version** ID/creation time. A serving version
  is not the deployment ID, traffic distribution or Git revision. Version tags
  are never returned.

Source revisions are full Git SHAs. Pages' injected CF_PAGES_COMMIT_SHA is used
for its artifact; otherwise a clean Git worktree is required. A dirty/non-Git
build has explicit null source attribution. No account/binding names, migration
history, configuration, credentials, customer identifiers or arbitrary variables
are serialized. Existing admin diagnostics remain behind their grant. Release
records are build declarations, not signed provenance attestations.

Settings → App version shows both documents. It says "Same release" only when both
source revisions are known and equal, which is stricter than the contract check below.
`/release.json` describes the newest front end, so its revision counts for the open
page only when its artifact ID is the build ID in that page's shell.

The existing reviewed deployment planner embeds the API record with Wrangler's
`--define` argument. Direct Wrangler paths that omit it return unknown API source
and build time, with the actual supported API/capability contract. The optional
version-metadata binding is declared explicitly in local, preview and production
configurations. No binding points at a new resource. Local runtime and preview
type generation validate shape; they do not establish remote acceptance.

`smoke.ts` independently GETs both records plus the public capability inventory,
using bounded bodies, no credentials, no redirects and no writes. It reports
both source/artifact IDs and capability observation time. Contract mismatch,
unsupported contracts, mismatched capability inventory or a frontend record
that names another shell artifact refuses with `SMOKE_RELEASE_PAIR` and
allowlisted evidence. Missing attribution is `unknown`, distinct from liveness;
the command-line acceptance check exits unsuccessfully. Existing structural
checks, unauthorized API refusal, script digest and hydration remain required.
A clean source declaration is not proof that migrations or resources are
compatible; those checks remain private preflight/owner gates.

## Owner-run preview acceptance still outstanding

After reviewing these PRs, identify an isolated preview and its build/revision
pair. Build through the reviewed planner, run the GET-only smoke against that
hostname and keep both artifact records. Then use synthetic ordinary/granted
operator accounts to verify free first scene (#523), Files empty/upload/download/
reload/project isolation and denied/granted admin views. Deliberately incompatible
artifact-pair refusal is verified locally with independent HTTP fixtures; real
preview split/rollback still requires the owner's deployment authorization.
Roll back to the preceding compatible code pair and repeat readback. Resource
and data state do not roll back with Worker code. Production #152/#354 acceptance
must remain open until its actual hostname is verified.

Sources: [Pages build metadata](https://developers.cloudflare.com/pages/configuration/build-configuration/),
[Worker version metadata](https://developers.cloudflare.com/workers/runtime-apis/bindings/version-metadata/).

## Fresh local checks (2026-12-15)

Base `9da55ea1624662706e2ef9ff31fec7003d32af68`, macOS arm64, Node22.23.4,
locked project Wrangler4.171.1. No remote command executed.

- `npm run check`: four TypeScript targets passed.
- `npm run test:deployment`: 126 passed, zero failed, 5 existing optional browser-smoke skips (8.84s). Includes independent compatible/mixed/unknown HTTP documents, unsupported contract, missing inventory, compile-time API define and allowlisting controls. Existing structural/digest/denial assertions remain intact.
- `npm run test:worker -- worker/test/deployment-smoke.test.ts`: 3 passed, including ordinary public attribution and omission of tags/secrets/environment/bindings.
- `npm run build:client`: passed; the sealed frontend writes separate release.json.
- `wrangler types /private/tmp/b1-release-env.d.ts --env preview`: generated successfully outside tracked source.
- Local `wrangler deploy --dry-run --env preview --outdir /private/tmp/b1-release-bundle` with `apiReleaseDefine()` arguments: packaging passed, then exited without deployment. Dirty-source attribution was intentionally unknown.

The first deployment regression run found the new result field missing from an
older fixture expectation, missing API attribution misclassified as an inventory
mismatch, and the compatible CLI success wording changed. These were corrected
while retaining the existing acceptance assertions. No timeout/tolerance relaxed.

## Paired release acceptance and rollback

A structural smoke checks the shell, entry digest, deep link and API status.
A paired smoke additionally requires the expected frontend and API build
declarations and successful browser hydration. Pass a private copy of the API
record from the exact Worker build declaration used in the deploy plan:

```sh
npm run smoke:deployment -- https://PREVIEW_HOST preview \
  --build dist/public/build.json --api-release /private/candidate/api-release.json
```

The frontend record is read beside the expected build manifest. The reviewed
operator's build writes the exact API declaration to `dist/api-release.json`
outside the public asset directory. Archive both declarations with the built
client and its expected entry digest. Do not rebuild either record after
capturing evidence. The API record is the allowlisted value passed as
`SCENOGRAPHIST_API_RELEASE` at Worker build time, with its original source and
build timestamp. The Pages commit variable attributes the frontend only. The
health, capability inventory, and API release responses must identify the
same Worker build and serving version. An absent stamp or a same-contract
different build holds the pair. Static-only mode never qualifies a pinned
pair. Keep the existing deployment identity and rollback receipts with the
artifact and capture smoke evidence against the same candidate.

For a disposable local run from a clean checkout:

```sh
npm run build
SCENOGRAPHIST_SMOKE_PAIRED=1 node --import tsx scripts/deployment/ci-smoke.ts
```

This mode serves the pinned frontend through local Pages and uses the checked-in
Pages Function to reach the compiled Worker through its service binding. Both
release declarations, the public capability inventory and the Chromium deep
link are checked at the same Pages origin, with a disposable D1 restore. Remote
preview acceptance requires a separate readback against the deployed pair.
The browser regression tests an unavailable
Studio/Review module and a manual reload. It checks the saved draft's original
mutation ID after reload, so a retry returns the existing version. Keep a
previous tab open in the authorized preview rehearsal to verify the same
behavior across two independently deployed builds.

Before proposing rollback, compare the candidate and previous build's D1 and
Durable Object migration histories with the existing fixture receipt tooling.
Stop on any unqualified forward schema or binding mismatch. Never roll back
applied migration files or reuse an interrupted restore target. Reconcile
paused jobs and queue state with the owner before resuming work. An earlier
compatible code pair does not restore data. Verify the old pair with its
original pins, reopen a known saved draft and take, and re-read the synthetic
project upload after recovery. Durable live receipts and actual paused-queue
resume remain separate owner evidence.
