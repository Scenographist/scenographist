# Experience Studio acceptance matrix (#136)

Refs #136, #133, #135 and #149. This prepares acceptance; it does not implement
the plan-first workspace. Two gates are closed:

1. **AV code on main.** #201 (`f808f92`) merged into
   `codex/s03-135-av-integration-base`, not `main`. Landing PR #224 (head
   `68d39a6`) forward-ports its three commits, including
   `shared/lens/experience/av-scene.ts` and
   `client/src/components/experience/av-inspector.tsx`. That gate closes when the
   owner merges #224. #136 must not re-implement it.
2. **Design sign-off.** The Experience Studio frames `149.ES.{D|P}.{state}` are
   produced (#215) but not signed off by the owner.

## Fixture

#133's "three-room" fixture (an entry, an immersive room and an exit; two zones;
one route; one segment leaving the venue) is
`tests/fixtures/experience/saved-preset.ts`. No new fixture is needed. Its
properties are already pinned:

| Property | Value | Pinned by |
| --- | --- | --- |
| Zones | `zone-entry` (Entry), `zone-immersive-exit` (Immersive room / Exit) | `worker/test/experience-presets.test.ts` |
| Route | `route-journey`, stops `stop-arrival`, `stop-immersive`, `stop-return` | same; `worker/test/review-stops.test.ts` |
| Revisit | `stop-return` revisits `zone-entry` | `experience-tools.test.tsx` "distinguishes repeated visits" |
| Venue exit | segment `across-notch` (index 1) leaves the concave venue | `experience-presets.test.ts` `routeVenueViolations` |

## Matrix

"Covered" means there is a test on main today. "Gap" is work for #136 once the gates open.

| #136 acceptance / design state | Covered today | Gap for #136 |
| --- | --- | --- |
| Keyboard reorder changes the saved order (`149.ES.*.keyboard-selection`) | `experience-tools.test.tsx`: "Move … earlier" button reorders paired `stopIds`/`zoneIds` and keeps waypoint and segment ids; `experience-presets.test.ts`: order survives D1 reload, undo/redo and take restore | Reorder from the numbered journey rail with the signed control (e.g. Alt+↑/↓ or move buttons); an e2e that reorders with the keyboard alone, saves, reopens and undoes |
| Selecting a stop selects its zone, and the reverse (`149.ES.*.plan`, `keyboard-selection`) | **Nothing.** No selection model links stops and zones | A pure selection model plus UI. Needs decisions D1–D3 below |
| Selection shown without relying on colour | — | Visible text or shape state on the selected rail row and zone outline; checked with axe plus a forced-colours screenshot |
| Linked AV inspector | Blocked until #224 merges (gate 1) | Selecting a zone shows its AV inspector inputs (measured, assumed, missing) |
| Venue exit identifies the segment (`149.ES.*.outside-venue`) | `routeVenueViolations` names `across-notch` | Rail and plan show which segment and why, as text |
| Missing lens blocks dependent AV results (`149.ES.*.missing-lens`) | `av-inspector` tests in #224, not yet on main | Re-verify once gate 1 closes |
| Saving and acknowledgement (`149.ES.*.saving`) | Stale-undo refusal and failed-draft retry in `experience-tools.test.tsx` | Saving state on the rail, without losing the selection |
| Empty (`149.ES.*.empty`) | `newExperience` gives an empty plan | Empty rail copy and the first action, per the frame |
| Existing takes, undo and scene ids preserved | `experience-presets.test.ts` | Re-run with the new workspace mounted |
| axe at 1440 and 390 px | — | `tests/e2e` axe at both sizes with the fixture loaded |

## Design decisions for the owner (by public case ID)

These change the selection model, so they belong to sign-off, not engineering:

- **D1, `149.ES.*.plan` / `keyboard-selection`: selecting a revisited zone.**
  Entry has two stops (`stop-arrival`, `stop-return`). Does selecting the zone
  select the first stop, every stop in that zone, or none, with the rail
  listing both?
- **D2, `149.ES.*.keyboard-selection`: keyboard scope.** Do arrow keys move the
  selection along the rail (stop order) or between zones on the plan, and
  which key moves a stop rather than the selection?
- **D3, `149.ES.*.plan`: a zone with no stop.** Selecting a zone that no route
  visits: is the rail selection cleared, or does the rail show "not on any
  route"?
- **D4, `149.ES.*.outside-venue`: which items the venue-exit warning selects.**
  Selecting it: does it select the segment, or both stops it joins?

Once the gates open and these are answered, #136 can reuse `reorderExperienceStops`
(#185), `experienceOf` and the AV inspector (#179/#201) without new storage.
