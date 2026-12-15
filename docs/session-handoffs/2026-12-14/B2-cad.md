# S08 B2 slice2: pure native CAD

Prepared 15 December2026 (Europe/Istanbul). Canonical remote/default main
verified; base `5e6d4f6040e6ee1a97a9e000dfa8e22a78e032ca`, isolated branch
`s08/b2-planar-cad`. This PR is independent of the unmerged starter foundation
#530; it copies none of that PR's source and does not change the shared shell.
A3 #529/#531 and A2 #532 are active separate owner work and left untouched.

This supplements B2's full20-row ledger on #530, not a completed B2 claim.
Task11: connected rectilinear planar kernel implemented, general oblique
outlines still engineering. Task12: independently verified .178m³/4.45m²,
closed oriented connected topology, workplane transform, winding, invalid
pocket/overlap/self-intersection and complexity refusals. Task13: analytic
cylinder/offset-bore parameters, independent volume/area/centroid and closed
display mesh implemented; no STEP analytic-face import claimed. Task14:
23-vs-22 segment1mm proof passes, finer error preserves analytic feature IDs.
Historical v1 .200→.180 fixture remains valid. Tasks9/10 still require actual
persisted Apply/Undo/replay; tasks15–18 still require streaming and native
STEP assemblies/receiver acceptance. No arbitrary-profile or fabrication claim.

Changed paths: `shared/native-cad/{planar,analytic}.ts`, matching client tests,
`worker/test/native-cad-kernel.test.ts`, `scripts/native-cad/{fixtures.ts,verify.py}`,
`docs/native-cad.md` and the independent receipt. No migration/dependency,
HTTP route, scene schema, existing evaluator, policy or stored asset changed.

## Actual checks

Host macOS arm64, Node22.23.4, Vitest4.1.12, Python3.9.6. Worker/D1/R2 local,
remote bindings disabled. No paid/model/production calls.

- `npm run test:client -- client/src/lib/native-planar-cad.test.ts client/src/lib/native-analytic-cad.test.ts --maxWorkers=1`:30pass,1.36s.
- `npm run test:client -- --maxWorkers=2`:992pass/106files,56.98s.
- `npm run test:worker -- worker/test/native-cad-kernel.test.ts worker/test/cad-parts.test.ts worker/test/buildsheet.test.ts`:46pass/3files,15.55s.
- `npm run check`: all four TypeScript targets pass, including both new Worker cases.
- `node --import tsx scripts/native-cad/fixtures.ts /private/tmp/s08-b2-cad-fixtures` then `python3 scripts/native-cad/verify.py /private/tmp/s08-b2-cad-fixtures/fixtures.json --self-test --report /private/tmp/s08-b2-cad-readback.json`:2fixtures/5negative controls pass.
- Fixture JSON SHA-256:`c559415512a05cd9d52b67500d47f6ce4f1cdce44b4a975999aee4149f2aaef0`.
- `PYTHONPYCACHEPREFIX=/private/tmp/s08-b2-pycache python3 -m py_compile scripts/native-cad/verify.py`:pass. Initial py_compile's default outside-workspace cache was sandbox-refused; no permission bypass, the cache was redirected to the permitted temporary directory.
- `git diff --check`:pass.

Initial TS run found downlevel Set iteration and a union optional-depth type;
fixed before the passing complete run. No timeout/assertion/tolerance changed.
The committed report distinguishes exact analytic values and measured polygonal
preview values. Existing OCP test venv probed here lacks its OCP module;
no new STEP/FreeCAD receiver import was attempted or inferred from old receipts.

Rollback removes these additive pure modules/checkers/docs. Next: complete
source CI, then remaining independent B2 integration/streaming/assembly work.
All owner take-schema, device/receiver, private-design and listening gates stay
explicit. User authorized continuing B1–B5, not merges or deployments.


## General-profile and real preview extension (supersedes slice2 prototype)

The earlier head930c5ff and two-case receipt remain in Git history. Before
merge, this same draft PR was extended to close its independently actionable
oblique-profile gap. The evaluator now identifies itself as
`scenographist.planar-boundary/v2` and uses bounded first-party visible-hole
bridges/ear clipping for general straight-edge profiles, including triangles,
concavities and arbitrary in-plane rotation. No stored customer recipe/take
was rewritten; the historical production v1 evaluator remains unchanged.
The original oblique-refusal test is now a positive .138m³ trapezoid assertion;
unsupported curve records remain refused. This is an implemented-domain
extension, not a weakened malformed-geometry assertion.

An additive, real owner-only `POST /api/scenes/:id/cad-parts/native-preview`
accepts version2/3 specs under128KiB and returns the actual native geometry
with unapplied/zero-job/zero-provider/zero-credit metadata. Anonymous401,
foreign404, unsupported/malformed400, oversized413 and exact unchanged scene
readback are tested through the real local API. This requires no stored
scene/take schema change; Preview is now integrated independently of Apply.

Final checks on the extension:
- four TypeScript targets:pass.
- full client1000pass/106files,63.71s.
- affected Worker49pass/3files,12.00s (three real preview API cases added).
- focused geometry38pass/2files,1.77s; triangle prism, oblique trapezoid,
  rotated sketches at17/33/61/90/147degrees and eight simultaneous holes.
- Python independent readback:4fixtures and6rejected controls; same1e-10m³/
  m²/centroid tolerances, plus a wrong-rotation negative control.
- final fixture SHA-256:`dd489179bf511d155c600ca02b70eadb79c58a803d5596c076f4c67c29ade964`.
- notched panel remains.178m³/4.45m², now28vertices/56triangles.
- oblique fixture:.138m³/3.5914213562373067m²; independently checked centroid.
- `git diff --check` and Python compile:pass.

The final scope now includes the native preview route; older statements above
that all HTTP routes are unchanged refer only to the first prototype. Existing
v1 preview/STEP still are unchanged. C2's straight-edge evaluator is implemented;
actual stored Apply/replay/Undo/native viewport, C1 admission and C4 STEP
assemblies/named receiving-tool acceptance remain. No data or model service
was activated, no production action, dependency or migration added. Final CI
will follow the ordinary code push; old-head success is not new-head proof.


## Native display GLB and actual Studio pipeline extension

The final source also adds `worker/services/export/native-cad-glb.ts`, its
client independent-reader tests, owner-only `/cad-parts/native-glb` and a real
local Chromium regression. It emits stable feature/material-slot IDs, separate
recipe/mesh digests, normals/UVs and explicit Float32/chord error bounds. Tight
unrepresentable output is refused. There is no R2 write or scene change from
Preview. The browser deliberately uploads preview bytes through the ordinary
private asset path, verifies byte hashes and renderer triangle increase, edits
position, reopens, and checks that provenance stays `visual only`. This is not
native admission, persisted recipe Apply, a published take or hardware evidence.

Current checks (the later results supersede prototype counts above):
- geometry/independent GLB focused client:42 pass; Khronos Validator and Three.js.
- real Worker/API cases:50 pass/3 files,13.13s; anonymous/foreign isolation,
  private/no-store, stable digests, zero jobs/cost, unchanged scene, malformed
  and oversized refusal. Existing v1 cases remain included.
- `SCENOGRAPHIST_E2E_PORT=6032 npm run test:e2e -- tests/e2e/native-cad-preview.spec.ts`:
  1 pass33.5s, actual local D1/R2 and Chromium159 software rendering. Includes
  the explicit visual-only provenance assertion. No physical/GPU acceptance.
- `SCENOGRAPHIST_E2E_PORT=6030 npm run test:e2e -- tests/e2e/free-first-scene.spec.ts --repeat-each=2`:
  12 pass2.4min. All original creation/persistence/undo/replay checks retained.

Original head930c5ff CI49520269960 failed in the owned B1 test because an
unscoped New scene accessible-name locator matched both legitimate header and
first-run buttons after the empty-list response arrived. The test now asserts
both exist and scopes its click to the first-run region; app behavior, names,
assertions, timeouts and owner decisions are preserved. This is a test
synchronization repair, not evidence of a production CAD UI regression.

A full client run initially passed1004 assertions but exited1 for an unhandled
Radix FocusScope asynchronous teardown event crossing a restored jsdom realm.
The owned recovery test now awaits the actual unmount focus event before
restoring globals; no error is ignored or suppressed. Focused7 cases pass.
The initial browser check also sampled the fallback before asynchronous asset
attachment; the final check waits for a measured increase over the actual
baseline, then verifies that loaded count after reopening. Its timeout is
unchanged and no acceptance threshold was weakened.

CI on the amended head must be inspected after the ordinary source push; the
old failed head is explicitly not passing evidence. No migration, dependency,
production change, provider activation or owner merge was performed.

Final complete client rerun after the teardown repair:
`npm run test:client -- --maxWorkers=2`:1004 pass/107 files,78.25s,exit0,
no unhandled errors. `npm run check`:all four TypeScript targets pass after
the final browser/provenance and teardown edits. `git diff --check`:pass.
