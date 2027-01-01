# Importers for Blender, Unreal and Unity

State on 26 December 2026. The code is in [`integrations/`](../integrations/README.md). None of it is published anywhere.

| Application | State | Evidence |
| --- | --- | --- |
| Blender | Run in Blender 5.3.1 with made-up scenes | [Record](receiving/2026-12-26-blender-extension.json); the `receiving-blender` CI job |
| Unreal Engine 5 | **Not yet opened in Unreal** | Shared rules tested in Python; the Unreal calls only ran against a stand-in |
| Unity 6 | **Not yet opened in Unity** | The cases for its rules run in Python; the C# has not been compiled or run |

## What each one does

| | Blender | Unreal | Unity |
| --- | --- | --- | --- |
| Reads | A published take, downloaded in Blender or in Studio | An engine pack for Unreal and its receipt | An engine pack for Unity and its receipt |
| Checks every file's size and digest before it starts | Yes | Written, not run in Unreal | Written, not run |
| Keeps the object id and the package digest | On each object | As actor tags | On a component |
| Updates by id | Yes | Written, not run in Unreal | Written, not run |
| Collision by object id | Not in a published take | Written, not run in Unreal | Written, not run |
| Detail levels from the manifest | Not in a published take | Written, not run in Unreal | Written, not run |
| Return file for Review return | Yes | No | No |
| Lists scenes and published takes with a token | Yes | No | No |

All three follow the same rules:

- A package with an extra, missing, changed, oversized or unsafely named file is refused.
- An object changed only in the new package is updated. An object changed only in the application is kept.
- Where both sides changed the same thing, the object waits until a person chooses.
- An object that left the scene is listed. It is deleted only when a person says so.
- An older package, or another package with the same revision, needs a clear yes.

## What is not carried

- Lights, cameras, audio cues and sound, navigation and spawn points.
- Groups. Objects arrive as a flat list in their final places.
- Blender: collision and detail levels, because a published take does not hold them.
- The return file holds names, positions, rotations and Scenographist materials. It leaves out changes to size, shape and colour, and materials made in Blender, and Blender says which. Studio holds generated models back in Review return.

## Sign-in

- A token works only on the MCP address (docs/mcp.md). Blender uses three of its tools: `list_scenes`, `list_publications` and `get_publication`. The last two need the export permission. The download link they give works for ten minutes, must be on the same server, and is opened without the token. The take is then checked against its listed digest.
- This was tested with a stand-in for the server, on one computer. It has not been run against a real Scenographist.
- The server has a browser sign-in with a return to the same computer. The token it gives has the same limits, so the extension does not use it.
- Studio shows a package's receipt but has no button to save it. A signed-in person can save the answer of `/api/exports/EXPORT_ID/receipts/NUMBER` from the browser. The importers read that file as it is.

## Before a first run

| | Needed |
| --- | --- |
| Blender | Blender 5.3.1. Other versions need their own run. No account |
| Unreal | A computer that runs Unreal Engine 5, the exact version to support, an Epic account and acceptance of its licence. The Python Editor Script plugin |
| Unity | A computer that runs Unity 6 (6000.0 or later), an account and a valid licence. glTFast and Newtonsoft Json from Unity's package registry; the versions in `package.json` have not been resolved |
| All | A test scene with no private material. For the token list, a test account and a token made for the run and revoked after it |

No test computer for Unreal or Unity exists (#1312).

## Qualify Blender

```sh
python -m pip install --require-hashes -r scripts/receiving/requirements.lock
npx tsx scripts/receiving/importer-fixture.ts FIXTURES
python integrations/blender/tests/run_blender.py FIXTURES OUT
```

Every line must say `ok`. Copy `OUT/record.json` to `docs/receiving/` with the date. Then, once by hand in the Blender window, which the script does not open:

1. Install the ZIP. Import a real take, move one object and save a return file.
2. Load it in **Review return** in Studio. Only that object may be offered.
3. With online access on, list the scenes and published takes with a test token that has the export permission, and open one. Try a token without that permission: Blender must say what is missing. Revoke the token and check that the lists are refused.

## Qualify Unreal or Unity

First pass the plain import in [geometry-qualification.md](geometry-qualification.md#run-unity-or-unreal). It checks the engine's own importer, and the plugin depends on it. Then:

1. Make the packages with `npx tsx scripts/receiving/importer-fixture.ts FIXTURES`. Use `engine-ue5-*` for Unreal and `engine-unity6-*` for Unity. A is the first take, B a later one and C the last.
2. Install the importer from its README. Write down every error in the log, even if the import goes on.
3. For Unity, run the edit mode tests first. Every case in `PlanVectors.json` must pass.
4. Import A. Check that each drawn object is there once, with its id and the digest. The door is a hole in the wall, not an object.
5. Compare positions, turns and sizes with `current-A.json`. For Unreal, a scene point (x, y, z) in metres is (100x, 100z, 100y). For Unity it is (-x, y, z). A mirrored or scaled result is a finding. Do not change the expected file.
6. Count the collision pieces for each object against `engine/manifest.json`. The wall has three. Walk through the door and up the ramp, and into the solid wall.
7. Check each generated model's detail levels against the manifest. It must stand on the base of its box, centred.
8. Import A again. Nothing may be listed as changed.
9. Rename one object and import B. Only what changed may be listed. The new name must stay, there may be no duplicates, and the object that left must still be there.
10. Move an object that B also moves, starting again from A. It must wait for a choice.
11. Undo the import. Save, close and open the project, and import B again. Nothing may be listed as changed.
12. Import a pack with one byte changed. It must be refused and the level left as it was.

Save a record in `docs/receiving/` with the date, the exact engine and importer versions, the package digests, and each step as passed or failed. The Connect card stays "not yet opened" until that record exists.

## Owner decisions

- **#1311:** whether to ship and maintain these importers, in which order and for which versions; the licence; and where to publish them. Blender's extension format needs a licence line, so no Blender ZIP is made until one is named. The rules of each store have not been checked here.
- **#1312:** which computers, engine versions, licences and accounts to use for the Unreal and Unity runs, and who does them.
