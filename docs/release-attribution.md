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
