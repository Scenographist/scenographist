# Revision components (#572)

`GET /api/takes/:id/components/:other` compares two frozen takes of one scene, one line per object that is bought, hired or built. It needs the owner's session, and another user's take returns 404.

The furniture schedule merges matching items into one row with a quantity. Changing one of five matching finishes therefore gives a row of four and a row of one, and neither is the original line. This keeps five lines with stable object IDs: four `preserved` and one `changed`.

Each line has:

- `id`: the scene object ID;
- `change`: `preserved`, `changed`, `added` or `removed`;
- `category` (on each side): `furniture`, `structure` (walls, openings, platforms, stairs, ramps, columns) or `equipment` (fixtures, bars, masking, LED walls, cameras, seating blocks);
- `fields`: any of `item`, `category`, `size`, `asset`, `finish`, `spec` and `provenance`;
- `before` and `after`: the component on each side;
- `source`: the take and object each side came from.

A finish covers the object and each of its parts. Recolouring a palette entry changes every component that uses it. `spec` holds the settings that make a piece another product at the same size, such as a fixture's mode, a stair's riser, or a CAD part's recipe and volume; `COMPONENT_SPEC` lists them. A cable also has its measured `length`, as the cable schedule gives it, so a cable changes when an end moves away or its allowance does. Moving any other object, aiming a light and patching it are not component changes. Parts belong to their object. Massing volumes, rooms, scale figures and worlds are not listed.

The response is `revision-components/v2`. Version 1 listed the furniture schedule only and had no `category` or `spec`. Nothing stores either version.

## On screen

Takes, Compare has a Components section under the differences: how many pieces changed, were added, were removed or are unchanged, then a line for each that differs with what changed (name, category, size, model, finish, details or provenance), the takes it is in, and "Show in scene" while the working scene still has it. Unchanged pieces are in a disclosure. A piece that is in both takes but listed in only one, after a new role, is said to be that and not removed. It is worked out in the browser with the same function, from the two takes already loaded, so it asks the server for nothing more. The differences table above does not cover finishes; when only those changed it says so and points here.

## Limits

- There are no prices, quotes, currencies or lead times here. Those belong to the estimate worksheet in #726, whose lines are typed by hand today. It can use `id` to reprice only the changed lines once it merges.
- An object that was deleted and drawn again has a new ID, so it reads as one removed and one added.
- The response names internal asset keys. It is for the owner, and must not be sent to a client as it is.

## Evidence

`worker/test/revision-components.test.ts` covers the five-finish case. It also saves takes A and B, reissues B, and checks that A and the first comparison read the same afterwards. All fixtures are synthetic.

`client/src/components/takes/component-changes.test.tsx` and `tests/e2e/take-components.spec.ts` cover the Compare section.

Not run: the estimate screens, the client PDF and CSV, and a real production's schedule.

## Rollback

Remove the route and the module. It only reads takes, so nothing stored changes.
