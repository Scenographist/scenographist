# Independent export validation (S08, roadmap #2 / fabrication #41)

Main already contained independent MVR/GDTF, DXF, IFC, USD, basic GLB and
bounded custom STEP readback jobs from #61/#74/#72. This change extends those
jobs; it does not introduce a second export implementation. Parser acceptance
is distinct from a successful import into a professional application.

## Inventory and exact acceptance scope

| Actual output                | Independent checks                                                                                                                                                                                                                                                                                                                           | Limits                                                                                                                                                                                                                                                                                                                                |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GLB / embedded glTF 2.0      | Official Khronos `gltf-validator` 2.0.0-dev.3.10; pygltflib 1.16.5 decodes indices, positions and normals; Gf independently transforms quaternions; signed volume, world bounds, material properties/IDs, extras, root membership                                                                                                            | Layout is boxes, including camera/fixture boxes; collision is boxes/wedges. Source meshes and LODs are copied separately. No standalone `.gltf` writer. Decoder/render tests remain separate Studio tests.                                                                                                                            |
| DXF                          | ezdxf 1.4.5 parses and audits with **no repairs**, validates 54 faces, provenance layers, compound world poses and right-handed metre Z-up bounds                                                                                                                                                                                            | ASCII 3DFACE layout boxes; no native parametric/BIM, camera, light or material-binding semantics.                                                                                                                                                                                                                                     |
| USD (USDA)                   | OpenUSD 26.11 composes the actual contributor layers and standalone Film cameras; seven native validators; centimetres/Y-up, full rotation bounds, lens/gate/focus, spotlight aim and cone, material IDs/display colours                                                                                                                     | Asset GLB paths are custom asset attributes, not renderable USD geometry references. Layout remains boxes and colour previews, not complete UsdShade materials.                                                                                                                                                                       |
| USDZ                         | zipfile + native OpenUSD validate an original synthetic asset **copied by the production contributor**: identical SHA-256, stored/non-encrypted members, CRC, 64-byte alignment, safe paths, root layer, metre bounds, UsdShade binding                                                                                                      | Copy only when a stored provider variant exists. Scenographist has no USDZ converter/writer. The test asset establishes no provider provenance.                                                                                                                                                                                       |
| IFC                          | Existing IfcOpenShell 0.9.0.post1 job reads products, spatial structure, metre units, geometry and bounds                                                                                                                                                                                                                                    | The further schema/EXPRESS, exact authored profiles, groups, material associations and schedule mapping suite is in [PR #82](https://github.com/Scenographist/scenographist/pull/82); this PR does not duplicate it. Generated/unsupported geometry stays labelled proxy. No complete BIM/MVD or application compatibility claim.     |
| MVR / generated generic GDTF | Existing pymvr 1.0.7 / pygdtf 1.4.5 jobs, ElementTree and zipfile validate five rigs, world/local transforms, identifiers, references, modes, beams, hierarchy, provenance, archive CRC/structure; existing orientation/unit negative controls retained                                                                                      | Generic fixture descriptions; no manufacturer profile, cues, rigging or photometric certification. Optional XSD audit below has a recorded MVR failure.                                                                                                                                                                               |
| STEP AP214                   | OpenCascade via cadquery-ocp 7.9.3.1.1 reads native valid B-reps, declared mm units, solid/face counts, signed volumes, dimensions and template origin/bounds                                                                                                                                                                                | Piece-local assembled rectangular masses, not cut boards, fused topology, a world assembly or structural approval. Curved future geometry need not satisfy the current samples' six-faces-per-solid expectation.                                                                                                                      |
| PDF                          | pypdf 7.3.0 strict parse, page/resources/font/content/metadata checks, table/shot pagination, build-sheet views/unchecked warnings; physical path lengths and both unit scale bars                                                                                                                                                           | Technical drawing PDFs, not PDF/A, font embedding certification, printing-driver verification or a visual overlap audit. Standard-font Unicode substitution and table-cell truncation are existing limitations.                                                                                                                       |
| CSV                          | CPython csv reader with strict parsing and newline preservation: grouping, quantities, Unicode, commas, quotes, lone CR and CRLF/newlines, finish IDs, provenance and dimensions. Installer schedules (#140/#47): graphics, Power/AV and visitor route against the stored scene: Bottom (m) last and = Y − height/2, missing rating blank and `missing`, stop order, notes verbatim, every numeric header named with a unit | FF&E schedules use metres; cut lists use mm. Display preferences never change those exchange units.                                                                                                                                                                                                                                   |
| JSON                         | CPython rejects duplicate keys/nonfinite numbers; independent JSON Schema 2020-12 validates the serialized Scene representation; semantic checks catch duplicate IDs, missing parents/cameras/materials and cycles. Actual engine/material contributors checked against source poses, provenance, palette, planned bytes and file references | `scene-snapshot.json` is a **test serialization of the existing API Scene representation**, not a new downloadable handoff format or an HTTP snapshot-route integration test. Engine/material manifests are actual handoff files. The test schema covers representation/fixture relationships, not every discipline's business rules. |

OBJ has no implemented writer: accepted uploads and an inactive legacy UI
filename are not an OBJ exporter. FBX, PLY and SPZ are stored-asset copies,
not conversions. Their existing copy/browser coverage remains separate; this
suite does not claim native FBX/splat semantic validation. Package files are
written separately to R2; there is no invented generic ZIP package exporter.

## Reference documents and actual parser results

All added fixtures are original test data under the repository MIT licence.
There are no private designs, paid calls or third-party models in these files.
The fixture producer calls the actual contributor `load`, `plan` and `write`
functions using narrow read-only D1/R2 adapters. This exercises file production
and byte copying; it is not an additional HTTP/queue end-to-end test.

The scene contains ten objects: a known 8 × 4 × 0.4 m deck, a child with a
**world** pose and compound 20/-35/15° rotation, a ramp, repeated generated
proxy objects, a hidden member, fixtures/bar and a Super 35 camera. Two material
IDs, independent non-part assignments, Unicode names, troublesome CSV text and
45 authored shots exercise metadata/document branches. Organizational parent
IDs do not make the stored world pose relative; the checks detect accidental
double transforms. The layout writers intentionally flatten their drawables.

Local results on 2026-12-08:

- Khronos: **5 GLBs, zero errors and zero warnings**. Six independent corruptions
  rejected: missing mesh, invalid material, accessor overrun, incorrect bounds,
  NaN vertex and truncated GLB. No issue suppression is configured; degenerate
  indexed triangles are upgraded to errors. External resource loading is refused.
- New Python suite: **35 cases, zero failures**, including negative controls.
  Actual layout readback: 9 nodes / 108 triangles; collision: 5 nodes / 56
  triangles (unit wedge signed volume 0.5, cube volume 1). DXF: 54 faces.
  Actual manifests: 19 files, 9 drawables, 10 material assignment records.
- Added 2026-12-10 (#140/#47 installer schedules, `experience.py`): the
  graphics, Power/AV and visitor route CSVs of a synthetic stand frozen as
  take 2 are read back against the stored scene. Six corruptions are refused:
  Bottom (m) off by 1 m, a missing rating written as 0 W, the Bottom (m)
  column dropped, two route stops swapped, an unescaped quote in a note and
  LF line endings. A rewrite control (same rows, rewritten) still passes, so
  the rejections come from the change, not from the rewrite. Suite: **43
  cases, zero failures**. This is parser acceptance only; no spreadsheet
  application or installer has opened the files.
- Eleven PDFs parsed: four three-page build sheets, the three-page 45-shot
  list, two stage drawings, Film plan, metric/imperial analytic drawings and
  a five-page 75-record table. Every table record survives once and in order.
  A 2 × 1 m rectangle at 1:50 measures **40 × 20 mm** on A4; the scale bars
  measure **100 mm** (5 m) and **30.48 mm** (5 ft). Doubling the content
  transform still creates a valid PDF, but the independent physical check rejects it.
- OpenUSD: all seven named native validators present; no validation findings
  on the positive reference stages. Missing sublayers/custom asset files and
  lost compound rotation are deliberately detected. GLB lost rotation,
  opposing normals and substituting a box for the collision wedge are rejected.
- USDZ: both copied instances preserve source SHA-256
  `14003314ee83da73910e16ce48ab0cd23740149368472465ed64de1937853f62`.
  Bounds are `(-1,-0.5,-1.5)..(1,0.5,1.5)` m with the material bound.
  Recompressing/repacking a readable ZIP fails USDZ validation.
- Existing multi-format parser suite: zero failures. Existing five-rig MVR
  verifier and its orientation/unit controls pass.

### STEP analytic evidence and reusable #41 contract

`template-cases.json` holds manually authored expectations, not geometry
computed from writer output. Signed volume checks use 0.001 mm³ absolute /
1e-9 relative tolerance; bound/dimension tolerance is 0.001 mm (kernel bounds
include a small tolerance). Declared units are read from OpenCascade, rather
than inferred from magnitudes or searched as text.

| Template                        | Overall W × D × H, m | Analytic / native readback volume, m³ | Solids |
| ------------------------------- | -------------------- | ------------------------------------- | ------ |
| Platform                        | 2.4 × 1.2 × 0.4      | 1.152 / 1.152                         | 2      |
| Six-step stair + landing        | 1.2 × 3 × 1.2        | 3.24 / 3.24                           | 7      |
| Three steps + top riser/landing | 2 × 2 × 1            | 2.56 / 2.5599999999999996             | 4      |
| Deck only                       | 0.5 × 0.25 × 0.018   | 0.00225 / 0.00225                     | 1      |

For stairs the oracle is `width × [tread × riser × n(n+1)/2 + landing × height]`;
the platform oracle is its enclosing solid volume. The eight existing custom
cases also pass native readback (volumes 0.4, 0.076, 0.036, 0.24, 0.1824,
0.046, 0.006 and 0.112 m³). Each family additionally rejects wrong volume,
wrong dimensions, moved origin and a missing file.

The first native run exposed an absent platform frame being emitted as a
zero-height solid. The template now omits that solid; its dimensioned deck and
cut list stay consistent. The CSV reader also reproduced a lone-CR note
splitting one schedule record; the shared schedule writer now quotes CR.
Both have Worker regressions in addition to independent parser checks.

`step-contract.schema.json` defines `validation-contract.json` for both current
families and future custom text-to-CAD: version, explicit mm/axis convention,
source kind, dimension review state, `structuralCertification:false`, expected
volume/dimensions, optional native solid/face counts and origin bounds. A future
provider result must supply reviewed, independent analytical/reference
expectations; values measured from that same output are not an oracle.
Face/solid counts are optional for future curved topology. The validator
does not implement a CAD provider, infer dimensions from prose, resolve
commercial/provider-scope questions, promote provenance or certify engineering.

Build-sheet STEP keeps its piece-local map: across, front to back, up. Native and custom CAD STEP use
the proper rotation of IFC/MVR, `(x,-z,y)`; until writer 2 they were mirrored
([native-step.md](native-step.md)). Bounds test the build-sheet convention;
the exchange format units/coordinates have not been silently changed.

## XML schema investigation: qualified result

The official [tools repository](https://github.com/mvrdevelopment/tools/tree/20bd12339c225f53b57737fa38f1b43a58c1b1ef)
contains MVR 1.6 and GDTF 1.2 XSDs. An optional reproducible audit is provided:

```sh
python scripts/export-validation/xml_schema.py export-fixtures/rig.mvr \
  --mvr-schema /path/to/mvr.xsd --gdtf-schema /path/to/gdtf.xsd \
  --report xml-report.json
```

The initial libxml2/xmllint 2.9.13 audit with the unmodified schemas at that
revision reported:

- Both generated profiles pass GDTF XSD validation.
- MVR **fails**: `Data` disallows content, and an empty `GroupObject` is
  required to have `Classing` or `ChildList` by this schema. The current
  [published MVR specification](https://github.com/mvrdevelopment/spec/blob/main/mvr-spec.md)
  permits provider-defined Data content and specifies GroupObject ChildList
  as 0 or 1. We preserve provenance/warnings and report the discrepancy;
  this is not claimed as full MVR XSD conformance.

The subsequent [empty-group interoperability follow-up](s08-mvr-validation.md#empty-group-schema-interoperability-follow-up)
emits an explicit empty ChildList, a representation accepted by both contracts.
The same unmodified-schema audit now reports **Data only** for MVR; both generic
GDTF profiles still pass. MVR's full schema result remains a failure, with source
provenance/warnings preserved. Native rig checks and an injected missing-list
regression enforce this common representation without claiming that the prose
itself requires a list.

The report records schema SHA-256s:
MVR `85bc42015b706b2ab2bcc2ce69649e7245272b3606217263c90126cda21cb86c`,
GDTF `13a044d297f19d0437965657fb21d02f7b2b02541aabeba5f11e5000074ac2f2`.
No licence was identified in that repository's root or inspected schema
headers (GitHub licence metadata is null). These XSDs are not vendored and
no redistribution permission is inferred. Consequently the optional audit
is not a green required CI XSD gate. Existing independent semantic/archive
checks remain required; a resolved schema/permission contract can reuse this
auditor without changing the exporter or silently weakening validation.

## Reproduction and CI

Node 22 and Python 3.13 for the broad parsers (Python 3.11 for OpenCascade):

```sh
npm ci
node --import tsx scripts/export-fixtures.ts export-fixtures
node scripts/export-validation/gltf.mjs export-fixtures
python -m venv /tmp/scenographist-export-checks
/tmp/scenographist-export-checks/bin/pip install -r scripts/export-validate-requirements.txt -r scripts/export-validation/requirements.txt
/tmp/scenographist-export-checks/bin/python scripts/validate_exports.py export-fixtures
/tmp/scenographist-export-checks/bin/python scripts/export-validation/validate.py export-fixtures

python3.11 -m venv /tmp/scenographist-cad-checks
/tmp/scenographist-cad-checks/bin/pip install -r scripts/cad-validate-requirements.txt
node --import tsx script/evaluate-cad-parts.ts /tmp/scenographist-cad/custom
node --import tsx scripts/export-validation/templates.ts /tmp/scenographist-cad/templates
/tmp/scenographist-cad-checks/bin/python scripts/check-cad-step.py /tmp/scenographist-cad/custom --self-test
/tmp/scenographist-cad-checks/bin/python scripts/check-cad-step.py /tmp/scenographist-cad/templates --self-test
```

`validate` runs the lightweight official Khronos checks without native Python
dependencies. Existing `export-parsers` and `cad-readback` jobs isolate the
larger native dependencies with ten-minute limits. JSON reports and original
synthetic fixtures are retained for seven days on success or failure. New
parser dependencies are exact pinned, test only; Khronos is integrity locked
in package-lock. pip installs use HTTPS and pinned direct parser versions;
transitive Python dependencies are not a complete hash lock. No parser is
shipped in the production Worker or fetched at application runtime.

Primary tool references: [Khronos Node API](https://github.com/KhronosGroup/glTF-Validator/blob/main/node/README.md),
[OpenUSD validation](https://openusd.org/release/api/class_usd_validation_context.html),
[USDZ specification](https://openusd.org/release/spec_usdz.html),
[pypdf extraction API](https://pypdf.readthedocs.io/en/7.3.0/user/extract-text.html).
Actual professional imports into Vectorworks, grandMA3, Capture, Depence,
CAD/BIM tools or game engines were not available in this run. Parser results
and a valid archive do not establish those compatibility criteria.
