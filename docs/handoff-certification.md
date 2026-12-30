# Handoff evidence by requirement, 28 December 2026

These tables map the acceptance requirements to evidence for the product code of main at `109b067e`. The checks ran from kit commit `9f13c905`, which adds the newer kit steps and two test files to that code and changes no product file. The [receipt](receiving/2026-12-28-handoff-certification.json) holds versions, commands, digests and counts.

**Result.** Every check that ran passed. Some software requirements have no check or are not built, and are marked Open. Unity, Unreal, desktop BIM, CAD and editing programs, lighting consoles, physical devices and venues have not been tried. A library that reads a file does not show that an application accepts it.

| Mark | Meaning |
| --- | --- |
| Checked | Ran on this product code and passed. |
| Part | Some of the requirement ran. The rest is named. |
| Open | Not run or not built. What it needs is named. |

Every issue from #559 to #575, and #552, also asks for redacted results with fixture, revision and unrun cases marked. This page and its receipt are that record. Tests are in `worker/test/` unless a path is given. The design prompts in the issues were not checked against the screens.

## The A and B revision (#543, #150)

| Requirement | Result | Evidence |
| --- | --- | --- |
| Aperture 2.00 to 2.20 m, volume 0.300 to 0.270 m³ | Checked | `pair_check.py` measures it in the engine, film and architecture files. The stage package carries the rig only. |
| Four stable feature identifiers | Checked | `native-q1-opening`: both takes have the same four frame parts. |
| Reordered route, moved sound source | Checked | `full-second-revision.spec.ts` and `pair_check.py`: source x from 5 to 4 m. |
| One second later is 24 frames and 48,000 samples | Checked | Frame 24 to 48, sample 48,000 to 96,000, exactly. |
| Take A unchanged after B | Checked | The browser test reads A's snapshot digest again at the end. A's four packages, made after B, name A's digest. |
| Four packages tied to the right revision | Checked | Eight packages read. 26 planted faults refused, one of them a package from the other revision. |
| Duplicate delivery, cancellation, overlap, finish order | Checked | `completion-orders` and `completion-orders-exhibition`: 100 seeded orders with all four packages, and 100 more with the architecture and engine packages. A package finished after midnight has the same files: its drawings show the day it was asked for. `duplicate-delivery` and `job-cancel` cover repeats and cancelling. |
| Guided and Advanced share one scene and history | Checked | `full-second-revision.spec.ts` uses both. |
| The same on deployed Cloudflare | Open | A deployed release and a run against it. |
| Review of B, and a late approval on A | Checked | `second-revision.spec.ts`: a reviewer asks for changes on B, and a later approval on A does not clear them. |
| Receiver build and named disposition for each profile | Open | Unity, Unreal, a desktop BIM program and a stage visualiser. |
| Participant and venue results | Open | People and a venue. |
| #150: rendering, XR and the other work orders | Open | Outside this pass. The program issue stays open until its own items close. |

## Native geometry and engine

| Issue | Requirement | Result | Evidence |
| --- | --- | --- | --- |
| #32 | Parts keep their identity when a shape is regenerated | Checked | `native-frozen-take`: a renamed, locked part survives regeneration, and lost overrides are named. |
| #32 | Lost mapping after an imported asset is replaced | Checked | `segmented-materials`, `client/src/components/studio/parts-materials.test.tsx`: duplicate names are not matched by guess, and an unmapped part keeps its material and is labelled. |
| #41 | Create, save, edit and reopen a native part | Checked | `cad-planar-sketch.spec.ts`, `cad-recipe-history.spec.ts`, `cad-bore-editor.spec.ts` |
| #41 | Hosted CAD provider items in the checklist | Open | The owner's 22 December direction replaces them. The issue text needs the owner's edit. |
| #373 | Starter parts made, edited and frozen without a hosted provider | Checked | `native-starter-edit.spec.ts`, `native-starter`, `client/src/lib/native-geometry.test.ts` |
| #373 | Bounds, normals, UVs, materials, hashes, bad input | Checked | `client/src/lib/native-geometry.test.ts`, `native-cad-glb.test.ts` beside it |
| #373 | An exhibition entrance, a game corridor and a film flat built from the kit | Checked | `native-layouts`, `native-layouts.spec.ts` at two sizes |
| #373 | The buttons, the size fields and a written piece share one recipe | Checked | `client/src/lib/native-brief.test.ts`, `native-starter-edit.spec.ts` |
| #374 | Takes hold full inputs, A and B keep their own bytes, owner only | Checked | `native-frozen-take` |
| #374 | Publishing twice, or after a lost reply, gives one receipt | Checked | `take-publish`, `take-publication-retry` |
| #374 | A take without native parts can be frozen in full, and its contents are listed in words | Checked | `native-frozen-files`, `take-contents.spec.ts` |
| #374 | Textures, collision and imported meshes in the frozen take, a missing file stops the freeze, a labelled proxy can be chosen | Checked | `native-frozen-files`, `frozen-cells` |
| #377 | Walk through a hosted door in Godot | Checked | `run_godot.sh`: passed from both sides, stopped at the jamb and the solid wall. 17 planted faults refused. |
| #377 | Level of detail attached by itself in Godot | Open | Files are separate. No automatic hookup was tested. |
| #378 | Volume, bounds, closed boundary, bad outlines refused | Checked | Kit: 800 valid parts exact, 8 invalid refused. `planar-corpus`: 37 cases, including self-crossing and far from the origin. |
| #378 | Feature IDs stay after an edit, old recipes still work | Checked | `cad-persistence`, `cad-parts` |
| #378 | Over-budget input names the feature | Checked | `cad-persistence`: six oversized parts, through preview and save. The issue is closed. |
| #379 | Copies, groups, shared edits, overrides, stale or locked edits | Checked | `native-linked-copies.spec.ts` at two sizes, `client/src/lib/native-composition.test.ts` |
| #379 | Old world files keep their placement | Checked | `world-placement`, `world-export-placement` |
| #379 | Exhibition, corridor and film set layouts to start from | Checked | `native-layouts`, `native-layouts.spec.ts` at two sizes |
| #380 | 60 second replay at 30 and 90 updates, pause, seek, loop | Checked | `playback-score48`, `playback-replay`, `playback-engine`, `playback-continuity`, `playback-score` |
| #380 | A frame rate the designer can change, with a duration choice and the rounding shown | Checked | `playback-frame-rate`, `tests/e2e/rehearsal-dock.spec.ts` at two sizes |
| #380 | One clock in the whole app | Accepted difference | The issue asks for 48,000 ticks a second. On 29 December 2026 the owner chose to keep Studio's 705,600,000. See [playback](playback.md#time). |
| #381 | Compatible scheduling and expired leases | Part | `fleet-leases`, `fleet-fairness`, `fleet-recovery` against a local fixture. No machine was used. |
| #382 | Volume, diameter, tangent and size refusals, mesh budget | Checked | Kit: 512 valid round parts match the circle formulas, 12 invalid refused. `native-cad-kernel`, `cad-bore-editor.spec.ts` |
| #382 | A material-only edit reuses the stored mesh, a finer mesh keeps the exact hole | Checked | `cad-persistence` |
| #382 | Shape and mesh revisions are stored apart | Checked | `cad-persistence`: a finer mesh keeps the shape digest and changes the mesh digest, and a wider hole changes both. |
| #383 | Large scene cells, loss and recovery | Part | `frozen-cell-preview.spec.ts`, `native-world-cells`. Needs measurements on a physical device. |
| #389 | Assemblies and STEP | Part | OpenCascade reads three occurrences of two parts and refuses six changed files. No CAD application opened them in this pass. |
| #445 | Compiled take: fields, IDs, repeat build, corners | Checked | `native-q1-opening`, `native-frozen-take` |
| #445 | The CPU still reads a compiled take, and shows the opening of takes A and B at its frozen corners | Checked | `native/render/testing/compiled-take-suite.ts`, run by `kernel-corpus.test.ts` |
| #445 | The CPU still draws the walls, openings, floors, columns and ramps of a compiled take | Checked | `native/render/testing/scene-objects-suite.ts`, run by `kernel-corpus.test.ts` |
| #445 | Frames of a compiled take follow its score | Checked | `native/render/testing/score-frames-suite.ts`, run by `kernel-corpus.test.ts` |
| #445 | The synthetic take is removed from `native/render` | Checked | The compiled take is the only scene input (`take-manifest.ts`), and every recipe's test starts from one (`testing/fixture.ts`) |
| #445 | Models with meshopt compression are drawn | Checked | Khronos' meshopt test file has the shape that Studio's loader gives (`meshopt-suite.ts`, run by `kernel-corpus.test.ts`) |
| #445 | Models with Draco compression, and WebP or KTX2 textures, are drawn | Open | They are refused as stand-ins, with the reason. Models with PNG and JPEG textures are drawn (`upload-mesh-suite.ts`, `jpeg-suite.ts`). |
| #446 | The kernel contract covers a real take | Checked | `beam-shape` and `texture-wrap` were added. The kernels in order give the renderer's image of a compiled take, bit for bit (`conformance-suite.ts`), and both candidates pass on a software device. |
| #446 | A GPU passes the kernels | Open | Needs an authorised machine with a GPU, and owner decision D5. |

Wall, door and window placement: 44 cases in four readers, 24 random walls with up to 499 openings, turned and tilted walls, and a wall far from the origin. A part's own origin may be at most 100 m away, and a larger value is refused.

## Exchange and production handoff

| Issue | Requirement | Result | Evidence |
| --- | --- | --- | --- |
| #148 | A dated record for each tool and version | Part | The receipt. Unity, Unreal, desktop BIM and consoles have none. |
| #148 | No pass on file validity alone | Checked | The receipt states what kind of program each reader is. |
| #552 | Two points, 3 m minimum, either order | Checked | `workspace-edit` |
| #552 | Duplicate delivery, two tabs, reconnect | Checked | `workspace-edit`, `studio-conflict-recovery.spec.ts` |
| #552 | An edit that meets someone else's revision is kept for a choice, online or offline | Checked | `use-scene-recovery.test.tsx`, `studio-conflict-recovery.spec.ts`, `studio-unsaved-edits.spec.ts` |
| #552 | Undo makes a new revision, frozen bytes stay | Checked | `workspace-edit`, `workspace-edit.spec.ts` |
| #552 | Undo checks the rules again: refused when the other point has since moved closer | Checked | `commands` |
| #552 | Undo and redo from the page, found in Studio (23 December report) | Checked | `free-first-scene.spec.ts`, `keyboard-focus-return.spec.ts`, `use-scene.test.tsx`. Open on the served build. |
| #559 | Rename, replay, same-size substitution, tied times | Checked | `export-receipts`, `export-take-identity` |
| #559 | A claim covers its own aspect only | Checked | `export-receipts` |
| #559 | A required omission blocks completion | Checked | `export-receipts`, `export-target-status` |
| #559 | A change of rights expires a claim | Checked | `export-receipts`: stated rights that change, end or are first stated. The rights are what the issuer typed. |
| #559 | A change of settings, writer profile or environment expires a claim | Checked | `export-receipts`, one case for each reason |
| #560 | Moved offline, nested layers, same file names | Checked | `portable-usdz`, `portable-handoff`, OpenUSD, OpenTimelineIO |
| #560 | Missing, ambiguous or oversized files are held | Checked | `portable-handoff`, `portable-usdz` |
| #560 | The check of one file stays within a time budget | Checked | The size limits, and work that grows only with the size: seven hostile layers, alone and in a USDZ (`portable-usdz`) |
| #560 | A visual-only return is not an editable round trip | Checked | `external-return` |
| #560 | A real export is held by these checks | Checked | `exports`: five kinds of mesh stop the package and are named; `portable-usdz` for a USDZ |
| #560 | FBX and binary USD copies from a provider are held when they need another file | Accepted difference | They cannot be read here. On 29 December 2026 the owner chose that the export goes out and names them as unchecked, and is not stopped (`exports`). |
| #561 | Rename, local and outside edits, no silent delete | Checked | `external-return`, `review-return.spec.ts` |
| #561 | Conflicts held, second import adds nothing | Checked | `external-return` |
| #561 | A return from a real editor through the screen | Open | A person with Blender or another editor. |
| #562 | Import into clean Unity and Unreal projects | Open | Both engines. See the steps in [Geometry checks](geometry-qualification.md#run-unity-or-unreal). |
| #562 | Labels never steer the importer | Part | `engine-portability`, `engine-collision-names`. Not seen in Unity or Unreal. |
| #563 | Three cameras, 10 mm focus line | Checked | `check_film_plan.py`, `film-continuity` |
| #563 | 1,920 columns at 39 and 40 degrees | Checked | `film-continuity` |
| #563 | A moved mark affects only its shots | Checked | `film-continuity` |
| #563 | Shot list as CSV | Checked | `shot-list-csv`: `previs/shot-list.csv`, one row per shot, unset values blank |
| #563 | Take A reopens unchanged after B is approved, with its own focus and notes | Checked | `shot-list-csv` |
| #563 | The two-shot review screen from the design prompt | Checked | `film-review` at 1440 and 390 px, `shot-review`. Built in [#1633](https://github.com/Scenographist/scenographist/pull/1633). |
| #563 | Earlier saved work stays readable after going back | Checked | Shots saved before continuity still read. Later ones do not: see [Going back](deployed-release-acceptance.md#5-going-back). |
| #564 | 96 frames, missing handles, moved package | Checked | `check_editorial.py` at three rates, `editorial` |
| #564 | Frame identity and rate decisions | Checked | `editorial` |
| #564 | A desktop editor opens the timeline | Open | An editing program. |
| #565 | Patch 501, 502, 509, 510, overlap, overflow | Checked | `mvr-sparse-stage` |
| #565 | 15 fixtures through a named reader | Open | BlenderDMX was not run in this pass. Its earlier record is in `receiving/2026-12-21-stage-sparse.json`. |
| #565 | Accept one returned property | Checked | `mvr-sparse-stage` |
| #566 | Openings are real voids with no material | Checked | Kit: all 44 files. A planted material is refused. |
| #566 | Walls keep their coordinates, four control points | Checked | Kit: eight corners in 44 files. `check_ifc_site.py` for the control points. |
| #566 | IDS counts, DXF faces, BCF issue | Checked | `check_ifc_site.py`, including the missing-face control |
| #566 | Reopen A and B in a named BIM program | Open | A desktop BIM program. |
| #567 | Second occurrence, captions, missing stem, A kept | Checked | `offline-av`, `offline-av-captions.spec.ts` |
| #567 | Ten markers with a +4,000 sample control | Checked | `scripts/sound/verify-av-sync.py` with FFmpeg 6.1.1: offsets of exactly 0 and 4,000 samples. Not part of CI. |
| #567 | Venue drift record | Open | A venue. |
| #568 | 128 as data and as colour, materials kept | Checked | `check_usd_look.py`, `usd-look` |
| #568 | Each glTF and USD mapping described | Checked | [`material-mappings.md`](material-mappings.md), kept equal to the writers by `worker/test/material-mappings.test.ts`. Blender 5.3.1 reads the glTF values (`check_gltf_materials.py`, not part of CI). MaterialX is not written. |
| #568 | 200 cd at 1, 2 and 4 m | Checked | `engine-portability`: 200, 50 and 12.5 lx |
| #568 | A changed transform makes only the display proof out of date | Checked | `native/render/shot.test.ts`, Display proof: the masters, plan and manifest keep their digests and nothing is rendered again. Software only, no calibrated screen. |
| #568 | The display proof against an OCIO configuration, with its digest | Checked | `check_display_proof.py`, OpenColorIO 2.6.0: every finite 16-bit float value at three exposures, within one 8-bit step. Record in `receiving/2026-12-29-display-proof.json`. Not part of CI. |
| #569 | Interruption, restarts, competing sources, seam | Checked | `playback-offline-rehearsal`: 20 restarts |
| #569 | Second operator, venue record | Open | A person and a venue. |
| #570 | Section kept, reissue against reprint | Checked | `print-proof` |
| #570 | Arabic, Japanese and look-alike labels, 2,010 × 1,010 mm | Open | Not rerun: the fonts are not in the repository. Earlier record in `receiving/2026-12-21-print-proof.json`. |
| #570 | A physical print | Open | A printer. |
| #571 | Oversize sheet, gap bounds, blocked turn | Checked | `fabrication-fit`, `fabrication-review`, `fabrication-fit-check.spec.ts` |
| #571 | Plate of 196,858.407 mm³ in STEP, twice | Checked | OpenCascade measures 196,858.407 mm³ for both. The faceted control measures 196,894.171 mm³. |
| #571 | Tabletop part and assembly | Open | A workshop and a second person. |
| #572 | One of five finishes, quotes, currencies | Checked | `revision-components`, `project-estimates`, `take-components.spec.ts` |
| #572 | A kept, guest files hide internal terms | Checked | `project-estimates`, `project-estimates.spec.ts` |
| #572 | Cost difference between two versions of an estimate | Checked | `project-estimates` |
| #572 | Cost lines tied to the components of a take, and an approval step for production | Checked | `estimate-components`, `estimate-take.spec.ts` at two sizes |
| #573 | Reconnect, one finding, smaller venue | Checked | `scripts/venue/field.test.mts`, `venue-operations` |
| #573 | A second operator's reinstall | Open | A person and the installation. |
| #574 | Pending review, changed conditions, consent | Checked | `venue-operations` |
| #574 | Qualified review and measurements | Open | Qualified reviewers and a venue. |
| #575 | Fresh offline restore, embargo, component receipts | Checked | `scripts/venue/field.test.mts`, `venue-operations` |
| #575 | Real custody handoffs and downstream notices | Open | A tour. |

## Receipts and oracles

| Issue | Requirement | Result | Evidence |
| --- | --- | --- | --- |
| #591 | Versioned receipts with bad inputs refused | Checked | `scripts/intelligence/spatial-receipts`, `schedule-receipts` |
| #592 | Timing and gain worked out again from the receipt | Checked | `recompute.py`: 285 cases, 0 wrong. 8 are definitions. |
| #593 | MVR and GDTF receipts | Checked | `scripts/intelligence/domain/mvr`: 43 tests with the pinned readers. No receiving application is claimed. |
| #594 | GPU receipts | Open | Physical GPU results. The software contract passes 99 tests. |
| #619 | Rendering and simulation oracles | Checked | `recompute.py`: 163 cases, 0 wrong. 45 are definitions. |
| #620 | Audio interoperability oracles | Checked | `recompute.py`: 286 cases, 0 wrong. 43 are definitions. |
| All six | Independent review | Open | A reviewer who did not write them. |

## Production QA issues

| Issue | Requirement | Result | Evidence |
| --- | --- | --- | --- |
| #839 | Units never change geometry, exports or old takes | Checked | `display-units`, `units-exports`, `units.spec.ts` |
| #839 | Whether units belong to a person or a scene | Open | An owner decision. Today they belong to the scene. |
| #840 | Readable values, no write on Tab, exact conversion, tiny values not shown as zero | Checked | `units`, `units.spec.ts` |
| #840 | A readable message for a value below the minimum | Checked | `client/src/components/studio/units.test.tsx` |
| #842 | Each target included or omitted, with the reason | Checked | `export-target-status`, `export-sheet.spec.ts` |
| #847 | A bar moves with its fixtures or is refused | Checked | `lighting-bar-moves`, `lighting-bar-moves.spec.ts` |
| #848 | Bad addresses refused, the same rule on export | Checked | `mvr-sparse-stage`. The issue is closed. |
| #849 | Playing area named, defaults fit, exceptions shown | Checked | `stage-envelope`, `stage-playing-area.spec.ts` |
| All six | The served build | Open | One look at each on the live site after a release. |

## Closing issues

No issue was closed by this pass, and none is ready to close on this page alone.

An independent acceptance review of #374, #378, #380, #382, #559, #560, #563 and #572 on 27 December found requirements in the issue text that the checks here do not cover. The ones still missing are the Open and Part rows above. Since then #374, #378, #380, #382, #559, #563 and #572 were completed, read against their full text and closed. #380 has an accepted difference. So has #560, which was read again and closed on 29 December.

#373, #379 and #568 are closed too. #568 was closed with its unrun cases named: Unity, Unreal, a calibrated screen and measured light.

On 28 December five more were read against their full text. #847 and #849 were met and closed, as was #592 after an independent review of its receipt. #840 and #842 still need a look at the served build. So does #552, which was read in full on 29 December. #619 and #620 stay open until the limits stated in their receipts are corrected.

## Run the open receivers

- **Unity and Unreal:** follow [Geometry checks](geometry-qualification.md#run-unity-or-unreal). The expected package digests are in the receipt.
- **Desktop BIM:** use the [Bonsai run sheet](receiving/bonsai-run-sheet.md).
- **Other programs:** follow [Receiving tools](receiving-tools.md). Record the exact version, the file's SHA-256, what was expected and what was seen.
