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
