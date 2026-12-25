# Geometry, timing and exchange: engineering dossier

State on 25 December 2026, main `c6376331`. It adds to the [23 December checks](geometry-qualification.md), which hold the earlier receiver table and the Unity and Unreal steps.

Reading a file correctly is not acceptance by the application that will use it. Nothing here certifies a structure, a rigging plan, a building or an evacuation route.

## Heads

| Pull request | Head | Holds |
| --- | --- | --- |
| [#894](https://github.com/Scenographist/scenographist/pull/894) | `9672bb44` | Real openings in IFC |
| [#1044](https://github.com/Scenographist/scenographist/pull/1044) | `e362956c` | Openings in GLB, OpenUSD and DXF. Contains #894 and does not replace it |
| [#1049](https://github.com/Scenographist/scenographist/pull/1049) | `27c29223` | Cues and sound sources in every pack. Contains #1044 |
| [#1062](https://github.com/Scenographist/scenographist/pull/1062) | the branch with this page | Package details and the A/B check. Contains #1049 |
| [#1031](https://github.com/Scenographist/scenographist/pull/1031) | `54e0020e` | Outlines thinner than their tolerance are refused |
| [#1058](https://github.com/Scenographist/scenographist/pull/1058) | `a563e363` | STEP parts are no longer mirrored |
| [#1028](https://github.com/Scenographist/scenographist/pull/1028) | `8962671d` | Travel times at the walking speeds a plan sets |

Merge #894, #1044, #1049 and #1062 in that order. #890 and #1062 both add an import in `worker/services/export/manifest.ts`; keep both.

## Equations and results

Scene axes are right-handed metres with Y up.

| Quantity | Equation | Expected | Measured | Tolerance |
| --- | --- | --- | --- | --- |
| Axes in IFC, DXF, MVR, STEP | (x, y, z) → (x, −z, y), determinant +1 | keeps handedness | yes in all four | 0.01 mm; STEP in its own readback |
| Turn | R = Rz·Ry·Rx | eight corners of a sign turned 20°, 30°, 40° | match in GLB, OpenUSD, DXF, IFC | 0.01 mm |
| Frame volume, A | (3 × 2 − 2.0 × 1.5) × 0.1 | 0.300 m³ | 0.300 in five files | 1 cm³ |
| Frame volume, B | (3 × 2 − 2.2 × 1.5) × 0.1 | 0.270 m³ | 0.270 in five files | 1 cm³ |
| Cue, A and B | frame = 24 t; sample = 48,000 t | 24 and 48,000; 48 and 96,000 | same | exact |
| Sound source, A and B | speaker + (0, 0.25, 0) | x = 5 m; x = 4 m | same | 0.01 mm |
| Generated planar parts | exact fractions | 6,046 parts | none wrong; worst error 8.8 × 10⁻¹² in volume | see [custom-cad.md](custom-cad.md) in #1031 |
| Left-hand hook in STEP | foot at (x, −z, y) | Y = −1000 mm | −1000 mm in #1058; +1000 mm on main | FreeCAD 26.3 |
| Rendering and movement on the CPU | [render-sim-oracles.md](intelligence/render-sim-oracles.md) | 163 cases | 163 pass | per case |
| Sample rates, pan, distance and gain | [audio-interop-oracles.md](intelligence/audio-interop-oracles.md) | 286 cases | 286 pass | per case |

The five files are GLB, OpenUSD, the Stage and BIM DXF, and IFC. Route speeds of 0.7 and 1.2 m/s are made-up test values, not advice about real people.

**#619:** the 163 cases run on the CPU. The repository holds no shader source and `GPU_RENDERERS` is empty, so nothing about a GPU is checked.

**Tests of the checks:** 26 faults put into revision B are each refused ([receipt](receiving/2026-12-25-revision-pair.json)).

## What each format carries

| | GLB | OpenUSD | DXF | IFC | MVR | STEP | `timing/` |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Solids and openings | yes | yes | faces only | yes | no | native parts only | no |
| Object IDs | yes | yes | no | yes | fixtures | parts | sources and cues |
| Material IDs | yes | yes | no | yes | no | no | no |
| Lights and aim | no | yes | no | no | yes | no | no |
| Cameras | no | yes | no | no | no | no | no |
| Cues and sound sources | no | no | no | no | no | no | yes |

`materials.json` and `package-info.json` are in every pack made in the app. None of these files plays a cue.

## Receivers

| Program | A/B packages | Other evidence |
| --- | --- | --- |
| OpenUSD 26.11, IfcOpenShell 0.9.0.post1, ezdxf 1.4.5 | pass, 25 December | [23 December](geometry-qualification.md) |
| Blender 5.3.1, Godot 4.7.2 (nixpkgs build), Khronos validator | [opening receipt](receiving/2026-12-25-opening-cuts.json), before cues and package details were added | [records](receiving-tools.md) |
| FreeCAD 26.3, OpenCascade 7.9.3 | no STEP in these packs | #1058 |
| OpenTimelineIO 0.18.1 | no timeline in these packs | cuts at 24, 2997/100 and 30000/1001 frames a second |
| BlenderDMX | not run | runs in CI; nested groups lose position |
| **Unity 6, Unreal Engine 5** | **pending** | [steps](geometry-qualification.md#run-unity-or-unreal), never run |
| **Desktop BIM, CAD, lighting, previs and editing applications** | **pending** | steps below |
| **GPU, headphones, speakers, consoles, fixtures** | **pending** | none |

## Steps for a desktop application

1. Run `npm run test:e2e -- tests/e2e/full-second-revision.spec.ts --reporter=json` and take the eight `*-A.zip` and `*-B.zip` attachments. Run `pair_check.py` on them first.
2. Open the file with default settings. Do not repair it or change its units.
3. Record the application, version, date, file SHA-256 and every message shown.
4. Measure, for A and then B:

| Application | File | Expect (Z up) |
| --- | --- | --- |
| BIM | `bim/scene.ifc` | "Display frame" is a wall with a hole 2.00 or 2.20 m wide and 1.50 m high; volume 0.300 or 0.270 m³; centre (0, −3, 1) m; "Audio speaker" centre at x = 5 or 4 m |
| CAD | `stage/layout.dxf`, `bim/scene.dxf` | metres; the same frame and speaker; the sign's centre at (7, −4, 3) m |
| Lighting or previs | `stage/rig.mvr` | "Gallery key" at (0, −3, 3) m, aimed straight down at (0, −3, 1) m; mode Dimmer; universe 1, address 1 |
| Previs | `previs/scene.usda` | camera at (0, 1.5, 5) m, 50 mm lens, focus 3 m (this file is Y up, in centimetres) |

5. Record what is missing as well as what is wrong. A mirrored, scaled or solid result is a finding. Do not change the expected value to match it.

## The 46 issues

One group each, by what decides the issue. None was closed. "Served build" means the deployed site, which was not checked.

| Group | Issue | Open pull request | What remains |
| --- | --- | --- | --- |
| Mathematical kernel | [#41](https://github.com/Scenographist/scenographist/issues/41) | – | Panel create, edit and undo in the served app |
| Mathematical kernel | [#378](https://github.com/Scenographist/scenographist/issues/378) | [#1031](https://github.com/Scenographist/scenographist/pull/1031) | Independent review; the sketch editor on the served build |
| Mathematical kernel | [#382](https://github.com/Scenographist/scenographist/issues/382) | – | Independent review; the diameter editor on the served build |
| Mathematical kernel | [#373](https://github.com/Scenographist/scenographist/issues/373) | – | Three starter scenes built through Studio |
| Scene representation | [#32](https://github.com/Scenographist/scenographist/issues/32) | – | Lost-mapping recovery in Studio; manual grouping of imported meshes |
| Scene representation | [#374](https://github.com/Scenographist/scenographist/issues/374) | – | Textures, collision, imported meshes and sound references in the manifest |
| Scene representation | [#379](https://github.com/Scenographist/scenographist/issues/379) | – | Undo of a grouped edit |
| Scene representation | [#383](https://github.com/Scenographist/scenographist/issues/383) | – | Scripted camera path; a physical device |
| Scene representation | [#445](https://github.com/Scenographist/scenographist/issues/445) | – | The CPU renderer must read the compiled take |
| Scene representation | [#552](https://github.com/Scenographist/scenographist/issues/552) | – | Assistant commands and dependent constraints |
| Scene representation | [#839](https://github.com/Scenographist/scenographist/issues/839) | [#899](https://github.com/Scenographist/scenographist/pull/899) | Owner: do units belong to a person or a scene? |
| Scene representation | [#840](https://github.com/Scenographist/scenographist/issues/840) | [#899](https://github.com/Scenographist/scenographist/pull/899) | Merge, then the served inspector |
| Scene representation | [#847](https://github.com/Scenographist/scenographist/issues/847) | – | The served build |
| Scene representation | [#849](https://github.com/Scenographist/scenographist/issues/849) | [#890](https://github.com/Scenographist/scenographist/pull/890) | Merge; owner confirms that scene size means the playing area |
| Scene representation | [#572](https://github.com/Scenographist/scenographist/issues/572) | [#1039](https://github.com/Scenographist/scenographist/pull/1039) | Merge; supplier costs and lead times |
| Export writer | [#389](https://github.com/Scenographist/scenographist/issues/389) | [#1058](https://github.com/Scenographist/scenographist/pull/1058) | Owner accepts the corrected axis map; a CAD application on another kernel |
| Export writer | [#559](https://github.com/Scenographist/scenographist/issues/559) | [#975](https://github.com/Scenographist/scenographist/pull/975) [#1062](https://github.com/Scenographist/scenographist/pull/1062) | Merge; receipts are not signed |
| Export writer | [#560](https://github.com/Scenographist/scenographist/issues/560) | – | Apple Quick Look; binary USD is held |
| Export writer | [#566](https://github.com/Scenographist/scenographist/issues/566) | [#894](https://github.com/Scenographist/scenographist/pull/894) [#1044](https://github.com/Scenographist/scenographist/pull/1044) | Merge; a desktop BIM application |
| Export writer | [#842](https://github.com/Scenographist/scenographist/issues/842) | – | Back, reload and option changes on the served build |
| Export writer | [#848](https://github.com/Scenographist/scenographist/issues/848) | – | The served build |
| Receiver verification | [#148](https://github.com/Scenographist/scenographist/issues/148) | [#1062](https://github.com/Scenographist/scenographist/pull/1062) | Unity, Unreal, desktop BIM, CAD and lighting applications |
| Receiver verification | [#377](https://github.com/Scenographist/scenographist/issues/377) | – | Automatic level of detail in Godot |
| Receiver verification | [#562](https://github.com/Scenographist/scenographist/issues/562) | – | The Unity and Unreal runs |
| Receiver verification | [#565](https://github.com/Scenographist/scenographist/issues/565) | – | A lighting console or visualiser |
| Receiver verification | [#561](https://github.com/Scenographist/scenographist/issues/561) | [#907](https://github.com/Scenographist/scenographist/pull/907) | Merge; a return from a real editor through the screen |
| Receiver verification | [#593](https://github.com/Scenographist/scenographist/issues/593) | – | A fresh receiving-application run |
| Audio or timing | [#380](https://github.com/Scenographist/scenographist/issues/380) | – | Independent review |
| Audio or timing | [#564](https://github.com/Scenographist/scenographist/issues/564) | – | A desktop editor |
| Audio or timing | [#567](https://github.com/Scenographist/scenographist/issues/567) | – | Measurements at a venue |
| Audio or timing | [#569](https://github.com/Scenographist/scenographist/issues/569) | – | A second person replaying the offline copy |
| Audio or timing | [#592](https://github.com/Scenographist/scenographist/issues/592) | – | Browser and physical audio; the product has no filter to test |
| Simulation | [#591](https://github.com/Scenographist/scenographist/issues/591) | [#1028](https://github.com/Scenographist/scenographist/pull/1028) | Merge; independent review |
| Simulation | [#571](https://github.com/Scenographist/scenographist/issues/571) | – | A measured tabletop part and a second-person assembly |
| Independent correctness oracle | [#594](https://github.com/Scenographist/scenographist/issues/594) | – | A physical GPU |
| Independent correctness oracle | [#619](https://github.com/Scenographist/scenographist/issues/619) | – | GPU and shader runs. The CPU reference passes |
| Independent correctness oracle | [#620](https://github.com/Scenographist/scenographist/issues/620) | [#1062](https://github.com/Scenographist/scenographist/pull/1062) | Merge; browser and receiver audio |
| Independent correctness oracle | [#628](https://github.com/Scenographist/scenographist/issues/628) | – | Its open child issues |
| Professional acceptance | [#563](https://github.com/Scenographist/scenographist/issues/563) | – | Independent review |
| Professional acceptance | [#568](https://github.com/Scenographist/scenographist/issues/568) | – | A MaterialX or OCIO receiver |
| Professional acceptance | [#570](https://github.com/Scenographist/scenographist/issues/570) | – | A physical print |
| Professional acceptance | [#573](https://github.com/Scenographist/scenographist/issues/573) | – | A second operator's reinstall |
| Professional acceptance | [#574](https://github.com/Scenographist/scenographist/issues/574) | – | Qualified reviewers |
| Professional acceptance | [#575](https://github.com/Scenographist/scenographist/issues/575) | – | A real restore and custody record |
| Professional acceptance | [#543](https://github.com/Scenographist/scenographist/issues/543) | [#1049](https://github.com/Scenographist/scenographist/pull/1049) [#1062](https://github.com/Scenographist/scenographist/pull/1062) | A deployed pair of releases; named receivers and people |
| Professional acceptance | [#150](https://github.com/Scenographist/scenographist/issues/150) | – | Its open child issues |

### Work that several issues share

| Shared piece | Used by |
| --- | --- |
| Planar kernel | #41, #378, #382, #389, #571 |
| Frozen take and its digest | #374, #445, #559, #561, #543 |
| Openings cut in every file | #377, #543, #562, #566 |
| `timing/` files and exact time | #380, #543, #564, #567, #569 |
| `package-info.json` and `pair_check.py` | #148, #543, #559, #620 |
| One run in Unity and Unreal | #148, #562, #543 |
| One GPU run | #594, #619 |

## Run it again

```sh
python scripts/receiving/geometry/pair_check.py DIRECTORY --self-test
node --import tsx scripts/intelligence/domain/oracles/render-sim/oracle.ts --out render-sim-oracle.json
node --import tsx scripts/intelligence/domain/oracles/audio-interop/oracle.ts --out audio-interop-oracle.json
```

The receipts for STEP and planar parts are in #1058 and #1031.
