# S08 B2 native STEP follow-up

15 December2026, Europe/Istanbul. Isolated `s08/b2-389-native-step`, refreshed
canonical remote/default main. Initial base6f366bc; rebased to
`ee0df54eede22c6002bbd7333583b1963b7321ab`. Verified code head
`5355d21c8692ed4ee7dc8c08b62c08650e98d550`; documentation follows that head.
No active overlapping PR remained; native foundations #530/#533/#534 and
generator #535, audio #536/#537 and software lane #538 were merged by owner.

## All20 B2 task status update

|Task|Observed status and remaining acceptance|
|---|---|
|1|Current main/issues/PRs refreshed; reused merged kernels.|
|2|Producer recipe/mesh digests, feature/instance IDs and source frame exist; exact C1 release/admission contract still absent.|
|3|Panel/frame/platform owned producer merged530. Native persisted Studio integration remains.|
|4|Frame0.300m³/bounds/normals/UV/identity checks passed in530.|
|5|Parent-relative composition and(10,0,3) rotated-child proof merged530.|
|6|Regenerate/duplicate/stale/lock/override pure preview checks merged530; no native release claim.|
|7|Stable native feature/material tags exist; actual Studio semantic-part resolver integration awaits C1 IDs/admission.|
|8|Composition reports removed overrides and preserves siblings/IDs; native persistent split/undo integration remains.|
|9|Existing v1 and native v2/v3 routes prove owned ephemeral preview/export only. No persisted CAD Apply/CAS/operation replay is implemented or verified; that integration remains.|
|10|Pure v1 reevaluation verifies0.200→0.180m³; CAD recipe persistence/reopen/Undo/lost-ack replay remains unverified for every version. Ordinary Studio GLB placement is a separate visual-only workflow.|
|11|General connected planar kernel merged533; new STEP port now reads its actual boundary.|
|12|0.178m³/4.45m² non-box boundary and invalid controls verified; independently imported as STEP in this slice.|
|13|Analytic cylinder/offset bore merged533; actual200mm STEP bore and oblique240mm cylinder independently read here.|
|14|23vs22-segment1mm display proof retained; STEP writes analytic surfaces independently of display triangles.|
|15|Versioned native cell port merged534; actual native authorized-store/Studio renderer integration awaits C1.|
|16|60KiB/shared-mesh/bounded fetch/cancel/eviction proof retained from534; not hardware or actual C1 authorization evidence.|
|17|Implemented reusable STEP definitions, occurrences, groups, P R P^-1 and editable recipe/manifest ZIP; old flat writer preserved.|
|18|OpenCascade/XDE independently verifies three occurrences/two definitions, nested transforms, analytic bore, signed volume/area/centroids. Named desktop application and frozen scene/take authority remain unavailable.|
|19|Required existing/new Worker53 then final55PASS; four TS targets PASS;123CI policy tests PASS; parser3fixtures/four negative controls PASS.|
|20|This matrix plus B2.md/B2-cad.md/B2-cells.md, source contracts and exact receipts preserve implementation/evidence/dependency distinctions.|

## Exact checks

Correction to the first draft's task9/10 wording: the v1 CAD tests explicitly
assert appliedToScene:false and an unchanged scene. They do not prove persisted
CAD Apply, locks, CAS or request replay. The0.200→0.180 check is pure recipe
reevaluation, not a saved CAD editing workflow. Those earlier attributions were
incorrect and are withdrawn; no test result is promoted into that acceptance.

- `npm run test:worker -- worker/test/native-step.test.ts worker/test/buildsheet.test.ts worker/test/cad-parts.test.ts`: final55PASS/3files22.69s; original flat routes preserved. The Wrangler AI binding warning is generic; these tests use local bindings and no model/provider calls.
- `npm run check`: all four TypeScript targets pass after the final archive/label tests.
- `TMPDIR=/private/tmp node --test scripts/ci/*.test.mjs`:123PASS15.61s.
- `node --import tsx scripts/native-cad/assembly-fixture.ts /private/tmp/s08-native-step` followed by `/private/tmp/s08-native-step-venv/bin/python -u scripts/native-cad/verify-assembly.py /private/tmp/s08-native-step --self-test --report /private/tmp/s08-native-step/readback.json`:PASS, cadquery-ocp7.9.3.1.1/Python3.13.18/macOS arm64. Actual imported solids, not a mock parser.
- `git diff --check`:PASS. Ordinary published-head CI still must be observed.

STEP SHA52d7cd5fb4c86f4df71dae4d180ab0d3d377b5c32624eb6b7f38c6825022febb;
archive SHA and complete measured properties are in the committed JSON receipt.
The first parser run exposed small oblique-edge integration errors from the
legacy six-decimal direction formatter; native formatting now retains15
significant digits, and the original0.001mm³/mm² checks pass. No tolerance
was inflated. The first flattening mutant used parser-internal entity numbers
as file IDs; the inactive-control assertion caught it. It now mutates the actual
occurrence record and the independent parent-identity check refuses it.

## Handoff and rollback

Contract: docs/native-step.md. Changed code is the separate writer, synthetic
fixture producer, Worker tests and independent Python reader; CI adds native
readback beside existing checks. No database, provider, migration, live scene
schema or historical export writer changed. Rollback removes this port and its
two CI commands without rewriting historical assets.

Remaining prerequisites: C1 must supply immutable native recipe/mesh admission
and actual frozen scene/take revision/digest binding, with project ownership;
then wire this port into the owned native export package. A named desktop CAD
receiver must import the exact archive/STEP hash and record version, hierarchy,
geometry/appearance and any loss under148. The current source revision7 is a
synthetic editable recipe revision, explicitly not an authorized frozen take.
Owner retains merges, closures, production changes and fabrication decisions.
No private asset, secret, paid call, production action or owner decision was made.
