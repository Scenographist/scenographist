# Custom parametric parts (#41)

The free deterministic path constructs rectangular parts without an existing
template. It accepts data, never Python, KCL, JavaScript, shell commands or an
arbitrary expression. Existing template build sheets and their STEP route remain
available. Custom exports are explicitly **unreviewed**; they do not change a
saved scene or its provenance, and do not certify joints, loads or fabrication.

## Contract and limits

Authenticated scene owners can POST to `/api/scenes/:id/cad-parts/preview` or
`/api/scenes/:id/cad-parts/step`. Other users receive 404. The body is either
`{description: "panel width 2000mm depth 18mm height 1m"}` or `{spec: ...}`.
Descriptions currently support only box/panel/platform with all three named
dimensions and an explicit m/cm/mm unit per value. Missing dimensions, curved
forms and general prose are rejected, rather than guessed.

`shared/cad-part.ts` defines the strict version-1 specification:

- Metres, finite values, source phrase, explicit/assumed attribution, name and
  material label; material labels do not supply engineering properties.
- Up to 64 axis-aligned box components. Each has local rectangular cuts (up to
  eight) and optional linear repetition (up to 16 copies).
- 1 mm minimum supported dimension, explicit minimum feature and maximum
  overall dimensions, a ±100 m coordinate frame and at most 256 output solids.
- Exact rectangular subtraction into disjoint box B-reps. Nonintersecting cuts,
  entire removal, cut openings or residual slivers below `minimumFeature`, overlapping component volumes and
  unsupported operations fail. Touching solids remain separate assembled masses;
  there is no claim of a fused single solid or joining detail. A cut opening is
  measured where the tool intersects the original component, including a clipped
  edge notch; an oversized tool cannot bypass the minimum. This is a bounded
  geometric constraint, not a machining-tolerance or structural assessment.

Preview returns normalized spec, solids, overall bounds, volume in m³, review
notice and `execution {providerCalls:0,costCredits:0,appliedToScene:false}`.
The 128 KiB input cap also applies to streamed bodies. STEP is AP214, one named
manifold solid per output box, mm; the existing writer maps scene X/Y/Z to CAD
X/Z/Y. Private/no-store output, no job or credit mutation. The JSON spec is the
editable parametric source; STEP itself does not preserve a feature history.

This deliberately limited construction supports panels, platform masses,
rectangular frames, modular stairs, furniture masses, display structures and
projection surfaces. It does not solve arbitrary freeform geometry, connectors,
fasteners, curved projection surfaces, material strength or a cut-list assembly.
No AI-generated mesh is promoted to exact geometry by exporting this path.

## Reproduce independent geometry validation

Eight authored fixtures in `tests/fixtures/cad/cases.json` have independently
specified dimensions and volumes. These are not model/provider outputs.

```sh
node --import tsx script/evaluate-cad-parts.ts /tmp/scenographist-cad
python3.11 -m venv /tmp/scenographist-cad-reader
/tmp/scenographist-cad-reader/bin/pip install cadquery-ocp==7.9.3.1.1
/tmp/scenographist-cad-reader/bin/python scripts/check-cad-step.py /tmp/scenographist-cad
npx vitest run worker/test/cad-parts.test.ts worker/test/buildsheet.test.ts
```

OpenCascade read-back checks transfer, B-rep validity, solid/face counts, volume
and millimetre bounds. Local macOS ARM64 run: all eight valid, dimensions within
0.001 mm, analytic volume tolerance max(0.001 mm³, 1e-9 relative). Unit/API tests
also cover ownership, no scene mutation, malformed/oversized data and budgets.
Cut-limit regressions exercise all three axes: narrow through-slots, undersized
edge intersections, exact-minimum openings and overlapping cuts with independently
calculated remaining volume.
These are geometric checks, not independent structural review or a claim of
interoperability with every professional CAD application.

Generated planar parts (#378) cover nearly collinear corners, webs and
necks just over the tolerance, slanted openings, either winding, sketches up to 100 m from the
origin and 21 kinds of input
that must be refused. Forty of each run in `worker/test/planar-corpus.test.ts`. For more, with
a second check that shares no code with the evaluator (needs `shapely`):

```sh
npx tsx scripts/native-cad/planar-corpus.ts /tmp/planar.json 400
python scripts/native-cad/judge-planar-corpus.py /tmp/planar.json
```

The tolerance is the width below which two lines count as one. So a web between openings, or a
neck, slot or spike in an outline, has to be wider than it, and so does the whole outline.
Nothing is repaired or snapped: the part is refused and the message names the feature. A part
already saved in a take still exports to STEP if it breaks the outline rule, which is newer; it is
refused when somebody previews or applies it again.

| The judge allows | Because |
| --- | --- |
| 1e-10 relative error in volume and area | doubles carry about 1e-16, and up to 512 corners 200 m apart lose about five digits in cancellation |
| 1e-12 relative error in the bounds | one placement is nine multiplications and additions |
| 1e-6 of the face left uncovered | Shapely itself rounds; each triangle is grown by 1 nm before the union |

## Architecture comparison (primary sources checked 2026-12-08)

> **Historical notice (22 December 2026, #440).** Zoo appears below as a candidate route
> and as an owner decision. Decision D1 in the register of #439 rules out hosted model,
> CAD and generation services. The Zoo options and the request for its terms, price and
> credentials are closed. The in-house kernel options stay open.

| Option | Licensing / deployment | Accuracy, editability and STEP | Cost, Cloudflare and security |
| --- | --- | --- | --- |
| Current restricted construction | Repository licence; pure TypeScript | Analytic orthogonal solids, editable JSON, independently read-back STEP; deliberately narrow operations | No provider fee; bounded Worker CPU/memory, no subprocesses or executable input |
| [OpenCascade](https://github.com/Open-Cascade-SAS/OCCT) | Native C++ kernel, LGPL-2.1 plus [header exception](https://raw.githubusercontent.com/Open-Cascade-SAS/OCCT/master/OCCT_LGPL_EXCEPTION.txt); retain notices and review redistribution obligations | Mature B-rep/STEP; tolerances and topology still require validation; parametric history belongs to our spec layer | Native build needs separate host; runtime/hosting cost must be measured. Not a native Worker dependency |
| [CadQuery](https://github.com/CadQuery/cadquery) / [build123d](https://github.com/gumyr/build123d) | Apache-2.0 Python APIs, native OpenCascade bindings with separate kernel obligations | Parametric operations and STEP via the kernel; good candidate for a deterministic allowlisted interpreter | Headless isolated CPU service; cap wall time, memory and output, deny network/filesystem access. Never execute model-written Python |
| [FreeCAD](https://github.com/FreeCAD/FreeCAD) | LGPL-2.1+ application and dependency notices; native headless deployment | Document/feature model and STEP; broad application increases packaging surface | Larger host/runtime than a narrow kernel worker; macros are executable and must not be accepted from AI |
| [KCL / Zoo](https://github.com/KittyCAD/modeling-app) | MIT language/app code does not license the hosted engine or service use; see [provider register](providers.md#zoo-text-to-cad) | Copilot returns KCL; execution then export required; generated dimensions/geometry need review | Billable copilot and engine sessions, rate/product permission unresolved. Worker/DO orchestration possible in principle; not live-tested or approved |
| [opencascade.js](https://github.com/donalffons/opencascade.js) | LGPL-2.1 port, Emscripten/WASM and kernel obligations | Kernel operations/STEP capability depend on compiled bindings | Browser worker or service candidate; bundle/heap/disposal/CPU feasibility on Cloudflare unmeasured. WASM alone does not prove production suitability |
| [truck](https://github.com/ricosjp/truck) | Apache-2.0 Rust modules | NURBS/B-rep/STEP IO, but required boolean/round-trip coverage must be demonstrated before adoption | Native/WASM paths possible; do not infer Worker budget compatibility or kernel parity |
| [opencascade-rs](https://github.com/bschwind/opencascade-rs) | LGPL-2.1 Rust bindings over C++; project describes work in progress | Kernel geometry/STEP behind bindings, binding coverage must be tested | Still a native C++ deployment, not a pure Rust Worker shortcut |

Recommendation: keep the bounded spec as the common interface and extend it only
with independently validated operations. For curved/boolean features, prefer a
small allowlisted CadQuery/build123d interpreter on a sandboxed CPU host over
running generated scripts. This is a proposal, not authorization to provision a
host or expand the product into general CAD.

Owner decisions: approve the future operation scope and scene/build-sheet UI
integration; choose/authorize a kernel host or Zoo's full copilot/engine path;
confirm Zoo customer-facing service permission, data terms and complete price
quote if selected. Credentials and paid execution remain absent. General
natural-language custom-part generation and live-provider acceptance stay open.
