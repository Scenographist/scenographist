# Draft: report to BlenderDMX (open-stage/blender-dmx)

**Status:** a draft for the owner to file upstream (#144, decision of 10
December: keep nested MVR as Scenographist's default, and report this). It is
not filed. Attach the synthetic files it names; nothing here is private.

---

**Title:** MVR import: nested GroupObject transforms are not composed, and a
Fixture's FocusPoint is found only in its own ChildList

**Version:** BlenderDMX 2.3.2 (`0928495a`), Blender 5.3.1 (`6dba84d904e6`),
Linux. Import is through the extension's own MVR importer with default options
(`dmx.import_mvr_into_scene`).

**Files.** Synthetic MVR files with generic GDTF profiles, written by
Scenographist. In the Scenographist repository, run
`npx tsx scripts/receiving/mvr-fixtures.ts out`. It writes, for example:
- `out/concert.mvr`: nested, as MVR intends;
- `out/concert-flat.mvr`: the same fixtures, flattened to the layer.

Each nested rig has a rotated parent GroupObject, a `bar` GroupObject inside
it, and fixtures inside `bar`.

### 1. Nested GroupObject transforms are not composed

**Expected.** A child's `Matrix` is relative to its parent container, so a
fixture inside nested GroupObjects lands at the product of its ancestors'
matrices and its own.

**Actual.** Every nested fixture lands at its own *local* matrix, as if it were
world space. Across 15 nested fixtures in five rigs, the returned position
equals the fixture's local MVR translation to within 1 mm. The same fixtures
written flat, with world matrices at the layer, land correctly: 15 of 15
within 1 mm.

**Where.** In `mvr.py` (lines 518–531 at `0928495a`), each GroupObject
empty's `matrix_world` is set to its own local matrix. It is then parented
with a `matrix_parent_inverse` that cancels the parent, so the parent's
transform never reaches the children. Fixtures are placed from their own
matrix only (`add_mvr_fixture`, `get_matrix(fixture, mscale)`).

**Suggestion.** Parent without cancelling: an identity
`matrix_parent_inverse`, with each child's `matrix_local` set from its MVR
matrix. Or multiply the ancestors' matrices when placing a fixture.

### 2. A Fixture's FocusPoint is looked up only in its own ChildList

**Expected.** A Fixture's `<Focus>` names a FocusPoint by UUID, and the
importer resolves that UUID wherever the FocusPoint sits in the scene. The
files above put FocusPoints at layer level.

**Actual.** For nested fixtures, the FocusPoint is not linked: 0 of 15. Each
fixture gets a default target at the origin, and its beam aims there,
18.7° to 173.6° away from the file's focus. Flat files link every focus:
15 of 15, with the beam on the focus to within 0.00001°.

**Where.** In `mvr.py` (lines 458–461 at `0928495a`), the lookup searches
only the fixture's own ChildList.

**Suggestion.** Resolve `<Focus>` against every FocusPoint in the scene by
UUID.

### Not part of this report

These are BlenderDMX's design, and identity is fine:
- **Static fixtures are re-aimed.** Profiles, washes and fresnels follow
  their focus with a Track To constraint, which replaces the file's mounting
  rotation. That is by design.
- **Identity arrives intact.** UUID, name, fixture id, GDTF profile, DMX mode
  and patch arrive correctly, nested and flat.

---

**Evidence in Scenographist:**
- `docs/receiving-tools.md`, the BlenderDMX section;
- `docs/receiving/2026-12-09-blenderdmx.json`;
- `docs/receiving/2026-12-09-blenderdmx-measurement.json`;
- reproducible with `scripts/receiving/run_blenderdmx.sh` and
  `measure_blenderdmx.py`.
