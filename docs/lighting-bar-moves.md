# Moving a lighting bar

All scene transforms are world coordinates, so a fixture hung on a bar (`positionId`) does not follow it by itself. `shared/lens/stage/mounting.ts` defines what must stay together (#847).

| Value | Rule |
|---|---|
| Bar `position`, `rotation.y`, `size.width` | Authoritative. |
| Bar `params.height`, `params.length` | Repeat `position.y` and `size.width`, and change with them. |
| Fixture position | Keeps its distance from the bar's left end (`offset`), its drop and its place across the bar. |
| Fixture rotation | Turns with the bar about the vertical axis. |
| Fixture patch, `offset`, ID and focus point | Do not change. The focus point is a place on the stage. |

**Refused whole, with the reason:** a move or turn while a hung fixture is locked; a tilt or roll while fixtures hang on the bar; shortening the bar past a fixture; a bar at or below the floor.

**One batch.** Studio and the command rail add the follow-on moves to the same batch as ordinary operations, so undo, the operation log and other clients see them. If somebody else's revision came first, Studio works them out again on the newer scene. The server refuses a batch that moves a bar and leaves its height, length or fixtures behind. An API caller therefore sends the fixture moves too. Fixtures the batch moves itself are left where it puts them.

**Restoring.** Takes and whole-scene replacements bring a document back exactly as it was saved, including a rig that an older version pulled apart. The bar's Inspector section then lists the fixtures that are away and offers **Put back on the bar**. Moving the bar back to where its fixtures are also reunites them.

**Limits.** Changing `params.height` or `params.length` alone through the API moves nothing. The USD lights layer places a hung light on the bar's centre line, so it is 0.25 m above the default fixture position used by the scene, the plan and MVR. Profiles are visual only; no console, physical rig or hardware behaviour has been checked.
