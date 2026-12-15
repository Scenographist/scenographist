# S08 B2 slice3: native-cell loading

Prepared15December2026,Europe/Istanbul. Canonical main base
`5e6d4f6040e6ee1a97a9e000dfa8e22a78e032ca`,isolated branch
`s08/b2-native-cells`. Refreshed main/open PRs/latest #383 comments first;
no active competing native-cell PR. A3 #529/#531 and A2 #532 are separate.
This slice imports no source from unmerged #530/#533; the fixture uses the
existing main layout GLB writer. No migration or schema/API replacement.

Completes the independent transport/lifecycle work for B2 tasks15/16:
versioned cell manifest,stable cross-cell summaries,half-open ownership,
shared integrity-checked assets,bounded concurrent/reserved payloads,
cancellation,stale-read/decode disposal,retry,eviction/re-entry and fixed
project scope. Real #374 authority and #379 composition/world-renderer
integration are still engineering/dependency gates. No actual viewport,
wire-byte,heap/GPU-memory or hardware acceptance is claimed.

Changed: shared/native-cells/manifest.ts;client/src/lib/native-cell-loader.ts
and tests;Worker native-cells-manifest test;synthetic transition fixture;
CLI readback;docs/native-cells.md and committed numeric receipt.

## Actual checks

macOS arm64,Node22.23.4,Vitest4.1.12,Three0.187.0;local disposable Worker/D1/R2,
remote bindings disabled. No paid/model/production action.

- `npm run test:client -- client/src/lib/native-cell-loader.test.ts client/src/components/studio/world-renderer.test.ts --maxWorkers=2`:27pass/2files,2.35s.
- `npm run test:client -- --maxWorkers=2`:974pass/105files,54.37s.
- `npm run test:worker -- worker/test/native-cells-manifest.test.ts worker/test/world-placement.test.ts worker/test/world-export-placement.test.ts`:18pass/3files,9.83s.
- `npm run check`:four TypeScript targets pass; final added Worker fixture import rechecked with `npm run check:worker` before commit.
- `node --import tsx scripts/native-cells/fixture.ts docs/native-cells/2026-12-15-port-transition.json`:pass,actual Three decode/Khronos validation and lifecycle readback.
- `git diff --check`:pass.

An exploratory standalone tsc invocation without the repository's strict
Worker configuration reported unrelated missing D1/optional-type diagnostics.
The fixture was then imported by a real Worker test so the canonical Worker
check validates the whole transitive graph under its actual configuration.
No unrelated source,assertion,timeout or tolerance was altered. Initial dummy
byte payloads were replaced before publication by valid,dimensioned GLBs;
only the final GLB receipt is committed.

## Measured final fixture

10KiB common mesh:`1d206b2c9144a41997785989a4e6cf9af18c9ea198fd64ebad12c68a387d72f5`.
20KiB A-only:`b57ba3fdc59f4eaae504d17a936f8aba1b64f31fed47d5cf8c7874dae005e02f`.
30KiB B-only:`cfd21104bcea4c635b4dc6e7106cfe7cacffaacbe0a1c134563b5c6ca79be17b`.
A→B:61,440complete payload bytes/3reads;2peak requests;40,960peak reserved
payload bytes;common read once;36decodedtriangles;3validatedGLBs;each resource
disposed once after teardown. Distinct object IDs survive summary unloading.

B2 tasks9/10, general oblique CAD, native part Apply/split integration,
STEP assemblies/receiver and true native-world mounting still remain.
Continue independent engineering; do not mark #383 complete from this packet.
Rollback removes the additive loader/manifest/tests/docs. Historical splat
loader,point budgets,asset routes and source scenes remain unchanged.
