# Geometry and file-exchange checks, 23 December 2026

These checks read exported files with other programs and compare them with sizes and positions calculated from the scene, not with the app's own code. They cover walls and doors, moved and turned objects, units, planar CAD, lighting addresses, package receipts and timing.

**Result.** Everything that could be run here passes once the open pull requests and five fixes ([#931](https://github.com/Scenographist/scenographist/pull/931), [#932](https://github.com/Scenographist/scenographist/pull/932), [#933](https://github.com/Scenographist/scenographist/pull/933), [#934](https://github.com/Scenographist/scenographist/pull/934), [#935](https://github.com/Scenographist/scenographist/pull/935)) are merged. On main alone the wall, planar CAD and receipt checks fail, because that work is not merged yet. Unity and Unreal have not been run.

The [record](receiving/2026-12-23-geometry-qualification.json) holds the exact commits, versions, file digests, omissions and the tables below.

## Receivers

| Program | Version | Files | Result | What it showed |
| --- | --- | --- | --- | --- |
| Khronos glTF Validator | 2.0.0-dev.3.10 | 60 engine GLB files (29 wall cases and the exchange scene, visual and collision) | **Passed** | No errors or warnings. Two files failed before [#934](https://github.com/Scenographist/scenographist/pull/934). |
| Blender (bpy) | 5.3.1, build 6dba84d904e6 | 58 wall GLB files, default import | **Passed** | Every wall volume matches the exact solid. |
| Blender (bpy), return | 5.3.1, build 6dba84d904e6 | 17 turned objects sent, imported and returned | **Passed** | No untouched object is offered as an edit. Four were before [#935](https://github.com/Scenographist/scenographist/pull/935). |
| Godot | 4.7.2.stable.official.ed1daf0bf | 29 collision GLB files; the repository's own contract, walkthrough and LOD packages | **Passed** | 5,800 physics point queries match the exact solids. The repository's walkthrough passes and its 17 deliberate faults are refused. |
| IfcOpenShell | 0.9.0.post1 | 30 IFC4 files; the site and opening fixture | **Passed** | Schema and EXPRESS rules, real voids, volumes, four surveyed points and the IDS rules. A library, not a desktop BIM application. |
| OpenUSD | 26.11 | USD layout, look and film camera layers | **Passed** | Corners within 0.01 mm. Cameras Cam, Cam_3 and Cam_2 keep their source labels. |
| ezdxf | 1.4.5 | Layout DXF | **Passed** | Corners within 0.001 mm. Doors are still drawn as boxes. |
| OpenCascade | 7.9.3.1.1 | Native assembly, planar part, oblique cylinder and fabrication plate STEP | **Passed** | Plate with a 20 mm hole: 196,858.4073 mm³ per part, as calculated. Wrong units, swapped axes and a flattened assembly are refused. |
| OpenTimelineIO with FFmpeg | 0.18.1 with 6.1.1 | Relocated 96-frame cuts at 24, 29.97 (2997/100) and 30000/1001 frames a second | **Passed** | First, cut-adjacent and last frames decode as A1005, A1052, B2005 and B2052. |
| pymvr with the Python standard library | 1.0.7 | 15 MVR files with sparse fixture modes | **Passed** | No overlap, nothing crosses a universe, and the next free address matches a brute-force search. |
| BlenderDMX | 2.3.2 | Oriented rigs | **Not run here** | The repository CI runs it. |
| Unity 6 with glTFast | none | Test package prepared | **Not run** | No Unity installation or licence here. |
| Unreal Engine 5 with Interchange | none | Test package prepared | **Not run** | No Unreal installation here. |
| Desktop BIM, lighting consoles, desktop editors, Apple Quick Look | none | none | **Not run** | Not available here. |

## Pull requests

| Pull request | Finding | Evidence | Next |
| --- | --- | --- | --- |
| [#893](https://github.com/Scenographist/scenographist/pull/893) | Correct after [#934](https://github.com/Scenographist/scenographist/pull/934) | 29 wall and door cases agree with exact solids in four readers. | Merge, then [#934](https://github.com/Scenographist/scenographist/pull/934). |
| [#894](https://github.com/Scenographist/scenographist/pull/894) | Correct after [#933](https://github.com/Scenographist/scenographist/pull/933) | Real IFC voids. Each opening it cannot cut is named. | Merge with [#933](https://github.com/Scenographist/scenographist/pull/933). |
| [#895](https://github.com/Scenographist/scenographist/pull/895) | Correct | Sparse and dense modes, 15 files. Universe 32767 full: it offers 32768, which the scene then refuses with an unclear message. | Merge. The last-universe message is a small follow-up. |
| [#896](https://github.com/Scenographist/scenographist/pull/896) | Correct | 645 changes to files, names and receipt fields are refused. The digest matches an independent calculation. Receipts are not signed. | Merge. |
| [#897](https://github.com/Scenographist/scenographist/pull/897) | Correct | Reads a package written by OpenUSD. No one-bit change alters what it reads, and every truncation is refused. Binary USD layers are held. | Merge. |
| [#899](https://github.com/Scenographist/scenographist/pull/899) | Correct | 30,026 lengths and 12,016 typed texts agree with exact fractions. | Merge. Who owns the unit setting is an owner decision ([#839](https://github.com/Scenographist/scenographist/issues/839)). |
| [#900](https://github.com/Scenographist/scenographist/pull/900) | Correct for its scope | Its tests pass. The CPU renderer does not read the compiled take yet. | Merge. [#445](https://github.com/Scenographist/scenographist/issues/445) stays open. |
| [#907](https://github.com/Scenographist/scenographist/pull/907) | Correct after [#935](https://github.com/Scenographist/scenographist/pull/935) | Conflicts, lost IDs and stale approvals are held. Untouched turned objects could look edited. | Fix the failing workflow check, merge, then [#935](https://github.com/Scenographist/scenographist/pull/935). |
| [#908](https://github.com/Scenographist/scenographist/pull/908) | Correct | 800 random group, ungroup and duplicate steps keep world positions within 2 micrometres and IDs unique. | Merge. |
| [#872](https://github.com/Scenographist/scenographist/pull/872) | Correct | Promised paths equal written files for all four packs in its tests. | Merge. |
| [#890](https://github.com/Scenographist/scenographist/pull/890) | Correct | 2,000 random objects: which side is outside, and by how much, matches a separate calculation. | Merge. It conflicts with other open pull requests in three files. |
| [#916](https://github.com/Scenographist/scenographist/pull/916) | Discloses only | Counts of omitted cues and sounds are right. No package carries them. | Merge. [#543](https://github.com/Scenographist/scenographist/issues/543) stays open. |
| [#782](https://github.com/Scenographist/scenographist/pull/782) | Correct after [#931](https://github.com/Scenographist/scenographist/pull/931) | The 0.178 m³ panel is exact. The shared kernel refused some valid outlines. | Fix the failing workflow check, merge with [#931](https://github.com/Scenographist/scenographist/pull/931). |
| [#814](https://github.com/Scenographist/scenographist/pull/814) | Tests pass; conflicts with main | 25 Worker and 12 client tests pass on its own branch. | Resolve worker/services/sceneCommands.ts. |
| [#775](https://github.com/Scenographist/scenographist/pull/775) | Tests pass; conflicts with main | 228 client tests for Studio and Takes pass on its own branch. | Resolve takes-panel.tsx and native-frozen-world.md. |

## Issues

"After merge" means the listed pull requests meet the acceptance points that can be checked here. No issue was closed.

| Issue | State | Pull requests | What remains |
| --- | --- | --- | --- |
| [#839](https://github.com/Scenographist/scenographist/issues/839) | After a decision | [#899](https://github.com/Scenographist/scenographist/pull/899) | Decide whether units belong to a person or a scene. Then check the served build. |
| [#840](https://github.com/Scenographist/scenographist/issues/840) | After merge | [#899](https://github.com/Scenographist/scenographist/pull/899) | Check the served inspector once. |
| [#842](https://github.com/Scenographist/scenographist/issues/842) | After merge | [#872](https://github.com/Scenographist/scenographist/pull/872) | Check Back, reload and option changes on the served build. |
| [#848](https://github.com/Scenographist/scenographist/issues/848) | After merge | [#895](https://github.com/Scenographist/scenographist/pull/895) | The input check is on main ([[#851](https://github.com/Scenographist/scenographist/issues/851)](https://github.com/Scenographist/scenographist/pull/851)). Check the served build. |
| [#849](https://github.com/Scenographist/scenographist/issues/849) | After merge | [#890](https://github.com/Scenographist/scenographist/pull/890) | Confirm that scene size means the playing area. |
| [#847](https://github.com/Scenographist/scenographist/issues/847) | Closable after a check | [#855](https://github.com/Scenographist/scenographist/pull/855), merged | Check the served build. |
| [#32](https://github.com/Scenographist/scenographist/issues/32) | Open | [#685](https://github.com/Scenographist/scenographist/pull/685), merged | Lost-mapping recovery and the full part workflow were not re-checked here. |
| [#41](https://github.com/Scenographist/scenographist/issues/41) | Open | [#688](https://github.com/Scenographist/scenographist/pull/688), merged | Panel create, reopen, edit and undo in the served app. |
| [#148](https://github.com/Scenographist/scenographist/issues/148) | Open by design | this record | Unity, Unreal, desktop BIM and consoles have no record. |
| [#373](https://github.com/Scenographist/scenographist/issues/373) | Open | [#685](https://github.com/Scenographist/scenographist/pull/685), merged | Three starter scenes built through Studio were not re-checked here. |
| [#374](https://github.com/Scenographist/scenographist/issues/374) | Open | [#785](https://github.com/Scenographist/scenographist/pull/785), merged | Contracts are owned by Session 05 and were only read here. |
| [#377](https://github.com/Scenographist/scenographist/issues/377) | After merge | [#893](https://github.com/Scenographist/scenographist/pull/893), [#932](https://github.com/Scenographist/scenographist/pull/932), [#934](https://github.com/Scenographist/scenographist/pull/934) | Automatic LOD attachment in Godot. |
| [#378](https://github.com/Scenographist/scenographist/issues/378) | After merge | [#782](https://github.com/Scenographist/scenographist/pull/782), [#931](https://github.com/Scenographist/scenographist/pull/931) | None found in the kernel. Check the sketch editor on the served build. |
| [#379](https://github.com/Scenographist/scenographist/issues/379) | After merge | [#908](https://github.com/Scenographist/scenographist/pull/908) | Undo of a grouped edit is not covered. |
| [#380](https://github.com/Scenographist/scenographist/issues/380) | Closable after review | [#779](https://github.com/Scenographist/scenographist/pull/779), merged | Frame timing is exact at seven rates. No gap found. |
| [#382](https://github.com/Scenographist/scenographist/issues/382) | Closable after review | [#776](https://github.com/Scenographist/scenographist/pull/776), merged | Volume, 23 segments and four refusals match the issue. |
| [#383](https://github.com/Scenographist/scenographist/issues/383) | Open | [#775](https://github.com/Scenographist/scenographist/pull/775) | Resolve conflicts. Physical-device measurement and the eager-load comparison. |
| [#389](https://github.com/Scenographist/scenographist/issues/389) | Closable after review | [#688](https://github.com/Scenographist/scenographist/pull/688), merged | OpenCascade agrees. No commercial CAD system has opened the files. |
| [#445](https://github.com/Scenographist/scenographist/issues/445) | Open | [#900](https://github.com/Scenographist/scenographist/pull/900) | The CPU renderer must read the compiled take (Session 06). |
| [#552](https://github.com/Scenographist/scenographist/issues/552) | Open | [#814](https://github.com/Scenographist/scenographist/pull/814) | Resolve conflicts. MCP and dependent constraints. |
| [#559](https://github.com/Scenographist/scenographist/issues/559) | Open | [#896](https://github.com/Scenographist/scenographist/pull/896) | Receipts are unsigned, not shown in the Export sheet, and do not track media rights. |
| [#560](https://github.com/Scenographist/scenographist/issues/560) | After merge | [#897](https://github.com/Scenographist/scenographist/pull/897) | Binary USD stays held. Quick Look not run. |
| [#561](https://github.com/Scenographist/scenographist/issues/561) | Open | [#907](https://github.com/Scenographist/scenographist/pull/907), [#935](https://github.com/Scenographist/scenographist/pull/935) | A return from a real editor loaded through the screen. |
| [#562](https://github.com/Scenographist/scenographist/issues/562) | Open | [#893](https://github.com/Scenographist/scenographist/pull/893), [#934](https://github.com/Scenographist/scenographist/pull/934) | The Unity and Unreal runs. Packages and steps are ready. |
| [#563](https://github.com/Scenographist/scenographist/issues/563) | Closable after review | [#746](https://github.com/Scenographist/scenographist/pull/746), merged | Camera names and the 10 mm focus line re-checked. |
| [#564](https://github.com/Scenographist/scenographist/issues/564) | Open | [#746](https://github.com/Scenographist/scenographist/pull/746), merged | No desktop editor has opened the timeline. |
| [#565](https://github.com/Scenographist/scenographist/issues/565) | Open | [#895](https://github.com/Scenographist/scenographist/pull/895), [#906](https://github.com/Scenographist/scenographist/pull/906) | A named lighting console or visualiser. Returned-file review. |
| [#566](https://github.com/Scenographist/scenographist/issues/566) | Open | [#894](https://github.com/Scenographist/scenographist/pull/894), [#933](https://github.com/Scenographist/scenographist/pull/933) | A desktop BIM reader. BCF was not re-checked here. |
| [#567](https://github.com/Scenographist/scenographist/issues/567) | Open | [#737](https://github.com/Scenographist/scenographist/pull/737), merged | Venue measurements. Changed bytes in the package are refused. |
| [#568](https://github.com/Scenographist/scenographist/issues/568) | Open | [#742](https://github.com/Scenographist/scenographist/pull/742), merged | USD look re-checked. MaterialX and OCIO have no receiver. |
| [#569](https://github.com/Scenographist/scenographist/issues/569) | Open | [#739](https://github.com/Scenographist/scenographist/pull/739), merged | Not re-checked here. Competing cue sources and display delay. |
| [#570](https://github.com/Scenographist/scenographist/issues/570) | Open | [#743](https://github.com/Scenographist/scenographist/pull/743), merged | Not re-checked here. A physical print. |
| [#571](https://github.com/Scenographist/scenographist/issues/571) | Open | [#689](https://github.com/Scenographist/scenographist/pull/689), merged | Plate volume re-checked. The fit-check screen is Session 06's; workshop results are physical. |
| [#572](https://github.com/Scenographist/scenographist/issues/572) | Open | none merged | Session 10 holds the first part. |
| [#573](https://github.com/Scenographist/scenographist/issues/573) | Open | [#747](https://github.com/Scenographist/scenographist/pull/747), merged | Not re-checked here. A second operator's reinstall. |
| [#574](https://github.com/Scenographist/scenographist/issues/574) | Open | [#747](https://github.com/Scenographist/scenographist/pull/747), merged | Not re-checked here. Needs qualified reviewers. |
| [#575](https://github.com/Scenographist/scenographist/issues/575) | Open | [#747](https://github.com/Scenographist/scenographist/pull/747), merged | Not re-checked here. A real restore and custody record. |

## Known omissions

- IFC: the second of two overlapping doors, doors above the wall top, doors that do not pass through and doors turned out of the wall are not cut. Each is named in the export notes.
- Engine files: a shallow recess drawn as a door is cut through the whole wall. IFC refuses the same door.
- USD layout and DXF cut every opening since writer profile 1 of `openings`. Older packages draw doors as boxes.
- USD keeps nine significant digits in centimetres: about 0.1 mm at 10 km from the origin.
- No package carries cue timing or sound ([#543](https://github.com/Scenographist/scenographist/issues/543)).
- USDZ packages with a binary USD layer are held.
- STEP: only planar and cylindrical faces.

## Run the checks again

Install Python 3.13, the readers and Godot 4.7.2 (the download and its digest are in `scripts/receiving/run_godot.sh`). The run takes about two minutes.

```sh
python3 -m venv /tmp/geometry && /tmp/geometry/bin/pip install -r scripts/receiving/geometry/requirements.txt
GODOT=/path/to/godot PYTHON=/tmp/geometry/bin/python scripts/receiving/geometry/run.sh . /tmp/geometry-out
```

The first argument is the checkout to test, so one copy of these scripts can test any branch. Each step prints `ok` or `FAILED`. A missing program is a failure, never a pass.

Since 27 December 2026 the kit writes engine files the way the app does now (writer profile 3) and has 44 wall cases. 16 of them have windows, 15 of those new. A window is a hole in the visible wall and stays solid in the collision file, so each case has two expected volumes. It also judges 524 round parts from their recipes, and checks that no IFC opening has a material and that every cut wall keeps its original corners.

To add a wall case, add a line to `scripts/receiving/geometry/cases.py`. Its expected volume is worked out with exact fractions.

`random_walls.ts` writes 24 walls with 3 to 499 openings each, placed anywhere, overlapping and running past the edges. `random_walls_check.py` reads the GLB, DXF and OpenUSD files with trimesh, ezdxf and OpenUSD. It compares the volume with the area Shapely leaves, checks that the surface is closed, and tests 40 points on each wall for solid or hole.

## Run Unity or Unreal

Someone with the engine installed can do this in about half an hour. The readback scripts have not been run in either engine, so expect to correct them on the first run. On 27 December 2026 the Unity script was compiled against the Unity 2021.1 editor library, and every call in the Unreal script was found in the published 5.6 Python stub. That shows the calls exist, not that they give the right answer.

1. Make the package from a checkout of main. Use `unity6` or `ue5`.

   ```sh
   GODOT=/path/to/godot bash scripts/receiving/run_godot.sh /tmp/engine
   python3 -I scripts/receiving/geometry/engine_sheet.py package /tmp/engine/packages/walk unity6 /tmp/unity-run
   ```

2. Start an empty project and import `engine/scene.glb` and `engine/collision.glb` with default settings. Do not edit the files.
   - **Unity 6:** install glTFast (`com.unity.cloud.gltfast`). Put both files at the origin as objects named `scene` and `collision`. Copy `ScenographistReadback.cs` into an `Editor` folder and choose **Tools › Scenographist › Write readback**.
   - **Unreal Engine 5:** import both files into the level with Interchange. Put their actors in outliner folders named `scene` and `collision`. Enable the Python Editor Script and Procedural Mesh Component plugins and run `scenographist_readback.py` from the package folder.
3. Check the result. It lists every difference, or prints `passed`.

   ```sh
   python3 -I scripts/receiving/geometry/engine_sheet.py check /tmp/unity-run/expected.json /tmp/unity-run/readback.json
   ```

4. Walk the level by hand: up the ramp, into the solid wall, and through the doors. Record each result, the engine version and the importer version. Level of detail, start point and audio cues are not part of this package.

Expected positions assume the documented conversion: glTFast mirrors X, and Unreal swaps Y and Z and uses centimetres. A result that is mirrored or scaled is a finding, not a reason to change the expected file.
