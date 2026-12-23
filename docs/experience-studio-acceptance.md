# Experience Studio acceptance (#136)

Refs #136, #133, #135, #149. The owner-assigned implementation reuses the merged
#133 preset and #224 AV inspector. The code prerequisite is on main. The private
`149.ES.{D|P}.{state}` artboards are produced; owner design sign-off remains
separate from functional/browser evidence. Private references and captures are
not published with this document.

## Workspace and identity

An opted-in Experience/Exhibition plan opens a plan-first Blockout workspace:
numbered journey rail, native orthographic Plan and the existing AV inspector.
Desktop places the rail beside the Plan; phone starts with the Plan and a
compact horizontal stop rail below it. Object drawing tools remain available in
a secondary disclosure and through their existing keyboard commands. The
secondary dock starts collapsed for untouched preset workspaces; explicit dock
choices and the legacy non-preset default are preserved. The Plan retains at
least 300 CSS px, with at least 200 px actually visible through all scrolling/
clipping ancestors before the user scrolls. Scenes without the preset retain
the existing Plan/perspective layout. The existing discipline,
scene, take, object, waypoint, segment and stop identities are unchanged.

Selection is ephemeral UI state, keyed by stable stop/zone/route/segment IDs;
it does not write a scene operation or invent a geometry anchor for a visit.
A stop selects its zone. Picking empty Plan ground inside a zone selects a
visit; actual object picking, drawing and measurement retain their priority.
Objects assigned to a zone, including the saved AV source objects, can also
select that zone. Named zone buttons provide a keyboard alternative to picking.
Selection is stated in text, pressed state, a check and an outline; the Plan
uses a dashed edge and vertex/diagonal pattern rather than colour alone.

These explicit interaction defaults implement the owner's current functional
assignment; the corresponding artboard decisions remain reviewable:

- **D1 — revisits:** picking the currently selected visit's zone retains that
  exact visit. Otherwise choose the first matching visit on the active route,
  falling back to the first route visiting the zone. No group selection of all
  revisits, and no array-index identity.
- **D2 — keyboard:** Tab reaches native controls; Arrow keys and Home/End on a stop
  move focus and selection. Alt+Up/Down moves that exact visit; named move
  buttons provide the same action. These are local sortable-widget keys, not
  global letter bindings. Selection/move/undo/redo/AV actions also use the
  shared command registry. Ctrl/Cmd+Z and Shift+Ctrl/Cmd+Z within a stop use the
  existing planning history, without intercepting input editing elsewhere.
- **D3 — unvisited zone:** keep the zone selected, clear the stop and say that
  the zone has no route visit. Do not manufacture a stop or silently append it.
- **D4 — venue exit:** select the actual route/segment ID and clear stop/zone
  selection. Visit order is separate from route geometry, so no two adjacent
  stops are inferred from the segment's point index. The warning is a geometric
  containment check, not safety/accessibility approval.

## AV association and evidence

**Inspect selected zone AV** opens the existing inspector, retaining unsaved
AV drafts and returning focus to the invoking control. It shows the selected
zone/visit and explicitly identifies the zone the current AV inputs describe.
Selecting a stop never silently reassigns or saves AV evidence. **Use selected
journey zone for AV** stages only the zone/route association; the existing
**Save AV setup** still performs the acknowledged revision-checked write.
Changing the inspector's zone also selects its journey visit.

The current schema stores one AV setup, not a per-zone equipment catalogue.
Other zones are not given copies of its optical evidence. Missing lens results
remain blocked/null; measured/assumed/missing labels, generated-source limits,
canonical metres/degrees and lens-identity invalidation remain #135's contract.
No inferred projector specification, eye height or geometry/provenance upgrade
is introduced.

## Writes, history and failure

Reorder calls the existing `reorderExperienceStops` and `useExperienceTools`
write path. Paired `stopIds`/`zoneIds` move together; waypoint IDs, segment IDs,
route points and scene objects stay unchanged. The rail announces saving only
while the real write is pending and saved only after acknowledgment. Refusal
keeps canonical order, selection and the server reason for an explicit retry.
An intervening scene revision disables local planning history; a late response
cannot overwrite a newer cached scene. Reload starts a new local history and
reads the saved order. Existing take creation, immutable snapshots and restore
remain authoritative; there is no new history store or D1 migration.

## Fixture and verification

The existing `tests/fixtures/experience/saved-preset.ts` is reused unchanged:
Entry and Immersive room / Exit, route `route-journey`, stops `stop-arrival`,
`stop-immersive`, `stop-return`, with the Entry revisit and the `across-notch`
segment leaving the concave venue. Existing AV object fixtures provide explicit
synthetic inputs, not a measured venue or equipment recommendation.

| Requirement / design state | Regression coverage |
| --- | --- |
| Stop ↔ zone, revisits, unvisited and deleted selection | `journey-selection.test.ts`, `journey-workspace.test.tsx`; actual Plan ground picks in `experience-journey.spec.ts` |
| Keyboard order, saving, focus and refusal | Workspace tests; real delayed write, native Alt+Up and existing planning Undo/Redo in browser |
| Reload and unchanged IDs/takes/geometry | Browser reads actual local D1 operations, reopens, checks frozen take and restores its existing ID; existing preset Worker/browser suites retained |
| AV context, explicit association, reverse selection and missing lens | Workspace/browser tests plus unchanged `av-inspector` suite |
| Repeated visit, reorder beside another selection, later rename/removal | `experience-journey-integrity.spec.ts` at both widths: Alt+Arrow on a focused Entry revisit while another visit is selected moves and selects that exact visit; Undo/Redo/reload keep identity, zone pairing and focus; a later external rename keeps the selected visit and disables stale local history; removing a visited zone without its visits is refused (`Missing route zone`); removing it with its visits clears that selection; restoring the older take reselects the surviving visit by ID. Default axe on each state |
| Stale AV zone/route after removal | The AV setup is not reassigned. The journey context names `a missing zone (<id>)` and the Zone/Route selects show a disabled `Missing zone · <id>` / `Missing route · <id>` instead of *no zone*/*None*, beside #135's `Selected zone is missing` question (`av-inspector.test.tsx`, integrity spec) |
| Saved take → Plan, mode switch and reload during a pending save | `experience-journey-sessions.spec.ts` at both widths: open `?take=<id>`, restore that older take from the Takes sheet, close it and reorder. While the write is held, Blockout → Dress → Blockout keeps "Saving planning edit…" and blocks a second move; exactly one write leaves the page at the restored revision and is acknowledged. Reloading during a held write shows the server's last acknowledged order (the take link reopens the Takes sheet, as before). Pending/outcome state is per scene and outlives the Blockout workspace (`experience-tools.tsx`; `experience-tools.test.tsx` also covers a refusal arriving while Blockout is closed) |
| Two editing tabs | Same spec: tab A has the immersive visit selected, its AV set to that zone and a reorder held at revision N; tab B renames Entry and removes that visit and zone. Tab A's write is refused by the existing revision check (`Scene revision changed`, "Planning edit not saved"), shows tab B's order, clears the vanished selection and disables stale Undo; its next move uses the new revision, keeps focus and reaches tab B. AV names the removed zone as missing |
| Keyboard-only D1–D4 at 320×568 | `experience-journey-min-viewport.spec.ts`: Tab/arrows/End/Alt+Up/Ctrl+Z, named zone buttons, unvisited zone, AV focus return and the venue warning. Every focused control is on screen and not covered (`elementFromPoint`), with no horizontal overflow and default axe on each state |
| Boundary moves and renumbering | `experience-journey-edges.spec.ts` (1440/390): Alt+Up on the first stop and Alt+Down on the last select and focus that stop but send no write (revision unchanged, Undo off); Earlier/Later are disabled at the ends. After a real move the numbers, per-row *Move stop N earlier/later* names, accessible name/description and *Stop N* text follow the new order; selection stays legible under forced colours; default axe |
| Pending writes in detail | `experience-journey-pending.spec.ts` (1440/390): every move control and Undo/Redo are disabled while a write is held; a stop selected during the save stays selected and focused after the late acknowledgement; an acknowledgement that lands while in Dress shows *Planning edit saved* and the saved order on return; a refused move shows the server reason and authoritative order, and the retry moves the same stop ID from its authoritative position |
| Second-tab rail edit, rename after refresh, take AV | `experience-journey-tabs-takes.spec.ts` (1440/390): tab B reorders the Entry revisit with its own rail and tab A keeps its selection by ID; stop IDs and stop→zone pairs are identical after both tabs save; a rename survives tab A's refresh; Studio has no zone-removal control and an API removal of an unreferenced zone leaves visits unchanged; after AV is saved for another zone, restoring the earlier take returns Entry AV in the inspector and the data |
| Journey switch keeps AV evidence and units | `av-inspector.test.tsx`: switching between both Entry visits and the immersive stop leaves measured/assumed states, results and *AV setup saved* unchanged; imperial display is the conversion of the same measured 6.000 m |
| Namesake rooms and routes | `experience-journey-namesakes.spec.ts` (1440/390), `journey-selection.test.ts`: two zones both named *Gallery* and two routes both named *Tour*. A name shared within the plan carries its stable ID (*Gallery · zone-b*, *Tour · route-2*) in the rail, the selection status, the route picker and the AV zone/route pickers, so a namesake no longer reads as a revisit; unique names are unchanged. Keyboard selection, two moves, a reversed zone list, a rename (suffix drops, selection and focus kept), refused blank labels and absent zones, route switching, and a rename landing during a held reorder (refused, then the retry keeps the rename). Read-only route-sheet readback (`experience-namesake-route.test.ts`) lists the rooms by Zone ID and marks only the true revisit |
| Save races | `experience-journey-races.spec.ts` (1440/390): a second activation during a pending move sends nothing; the one write changes only the visit order (full plan JSON, AV and objects compared); a refusal after picking another room keeps that room selected and focused; retry from the latest order; an AV save and a reorder resolve correctly against a deliberately stale read. **Fixed:** when the server committed a move but the reply was lost, the rail said *Planning edit not saved* over the stored order; it now confirms the edit from the stored scene (Undo history is not extended) |
| Plan geometry | `experience-journey-plan-geometry.spec.ts`: native Plan picks on a zone at the left scene edge (past the edge refused), overlap preference, picks after a dock toggle, a 10 cm zone picked only after zooming, a long translated name (no sideways scroll), default axe on populated and unresolved states at 1440/390, repeated plan/elevation marker switching without writes, rail focus at 200 % zoom (720×450). **Fixed:** a selected AV marker's visible *… selected* text was not in its accessible name (axe `label-content-name-mismatch`, WCAG 2.5.3). `av-inspector.test.tsx` checks marker positions by hand after the scene dimensions change |
| AV endpoints and conversions | `av-inspector.test.ts` (worker), independent hand values: throw bounds for a 3.2 m screen, both ratio endpoints, a feet-to-metres endpoint, a width near a rounding step, off-axis and coincident viewer. **Fixed:** a lens exactly at width × ratio (3 m × 1.1 at 3.3 m; 5.1 m × 2.3 at 11.73 m; 23 ft over a 10 ft screen) was reported outside its own range by one floating-point step; the range is now checked on distances with a 1 nm tolerance |
| Cross-view AV | `av-inspector.test.tsx`: lens removed after a result blocks it by name and is not resurrected on restore (metric and imperial); a changed screen keeps the lens ratio's evidence and re-evaluates the fit; measured → missing width blocks by name; invalid input removes every computed value; a viewer swap after a journey switch keeps the AV zone. `experience-journey-av-reload.spec.ts` (1440/390): one reload keeps a reorder and an AV edit (ceiling still *assumed*); a frozen pre-AV take stays byte-identical and restores with no stale AV |
| Empty and stale-history protection | Existing preset/tools tests; rail empty guidance; take-restore browser case |
| Selection without colour | Pressed state/text/check/pattern plus forced-colours capture at both widths |
| axe 1440×900 and 390×844 | Every default whole-page axe rule, plus isolated workspace/AV-dialog scans; raw results/captures stay private |

The reviewed #252/#253 shell work is on main through #255. The owner merged
#254 into its helper after #255 landed; this main-based follow-up reuses that
exact journey integration and adds the verified initial-visibility correction.
The existing shell landmark correction and full-suite CI budget are unchanged;
no shared implementation is duplicated. Full-page default
axe scans use no rule exclusions. The focused Experience Studio CI job runs
the two new workflows for prompt diagnostics; the complete browser CI suite
still runs and remains required. Both publish scalar diagnostics only.

```sh
npm run check
npm run test:client -- client/src/components/experience client/src/components/studio/studio-states.test.tsx --maxWorkers=2
npm run test:worker -- worker/test/experience-presets.test.ts worker/test/av-scene.test.ts worker/test/review-stops.test.ts --maxWorkers=2
SCENOGRAPHIST_E2E_PORT=50620 npm run test:e2e -- tests/e2e/experience-journey.spec.ts tests/e2e/experience-journey-integrity.spec.ts tests/e2e/experience-journey-sessions.spec.ts tests/e2e/experience-journey-min-viewport.spec.ts tests/e2e/experience-presets.spec.ts tests/e2e/av-inspector.spec.ts --trace on
```

Production changes, merges and design approval belong to the owner. Synthetic
Chromium/axe checks are not physical VoiceOver/TalkBack, pen or software-keyboard
acceptance; device evidence remains #147. Rollback is the previous client build,
retaining the already-merged nullable preset/AV registrations to read saved data.

Whole-page default axe reproduced two pre-existing Studio semantics defects: an outliner heading-level skip and an unfocusable scrollable scene summary. The outliner receives a hidden parent h2 while retaining original h3 group names/assertions; the existing named summary becomes keyboard-focusable with visible focus. No visual layout or object hierarchy is changed.

## Software results versus sign-off

Everything in *Fixture and verification* is software evidence: synthetic
fixtures, local Worker/D1/API and Chromium with default axe. It does not sign
off D1–D4, the #149 artboards, or physical devices and spoken AT (#147). The
table below is the separate owner sign-off list; a passing test only shows that
the current default behaves as written.

## Owner interaction checks (unsigned)

The defaults below are implemented and tested; none is design approval. Each
check is a keyboard-only pass on the three-room fixture (Entry, Immersive
room / Exit, Entry revisit) at 1440×900, 390×844 and 320×568, with the answer
the owner should confirm or replace.

| ID | Do this | Current result to accept or change |
| --- | --- | --- |
| D1-a | Select stop 3 (Entry revisit), open *Zones and venue checks*, press Entry | Stop 3 stays selected; Entry is pressed and says *Selected zone* |
| D1-b | Select stop 2, then press Entry | Stop 1 (first Entry visit on the active route) is selected, not both Entry visits |
| D1-c | Pick Entry on the Plan canvas with stop 3 selected | Stop 3 stays selected (same rule as D1-a) |
| D2-a | Tab to a stop; press ArrowRight, Home, End | Focus and selection move together; the saved order does not change |
| D2-b | With stop 2 selected, Tab to stop 3 (not selected) and press Alt+Up | Stop 3 moves earlier and becomes the single selected, focused stop. Confirm that moving a visit should also select it |
| D2-c | Press Alt+Up again before *Planning edit saved* appears, or leave for Dress and return | The second move is ignored while the first save is pending; *Saving planning edit…* stays visible. Confirm "ignore" over queueing the move |
| D2-d | Ctrl/Cmd+Z and Shift+Ctrl/Cmd+Z on a stop | Planning history undo/redo; focus stays on the same visit. After a reload, a take restore or another tab's edit, Undo is off |
| D3 | Press a zone that no route visits | The zone stays selected, no stop is selected, the rail says *Selected zone has no visit on a route.*; AV context says its inputs belong to the saved zone |
| D4 | Press *Outside venue: … segment across-notch* | The segment is selected and stop/zone selection is cleared; no adjacent stops are inferred |
| T-1 | Open a take link (`?take=`), restore that older take, close the sheet | The rail shows the take's order; Undo is off. Reloading the same URL reopens the Takes sheet |
| T-2 | In a second tab, remove the zone/visit selected in the first tab | The first tab's pending reorder is refused (*Scene revision changed*), shows the other tab's order and clears that selection. Confirm the wording and that no automatic retry is wanted |
| AV-1 | Remove the zone the saved AV setup uses | The inspector names *a missing zone (id)* and does not reassign AV evidence; choosing a zone stays an explicit save |
| Z-1 | Look for a way to remove a zone in Studio | **No control exists.** Only a plan write can remove a zone (an unreferenced zone is accepted; a visited zone is refused with *Missing route zone*). Decide whether Studio needs a removal control and what it does with visits and AV that use the zone |
| L-1 | Full Studio at 844×390 landscape | **Open finding, not a journey change:** Studio chrome leaves the Plan no visible height and the focused first stop is drawn under the *Viewport* tab. Measured on 11 Dec: the Plan canvas starts at y = 427 px in a 390 px viewport, so 0 px is visible before scrolling (390×844: 300 px; 1440×900: 327 px). Decide whether short landscape is supported in full Studio or routed to Field mode |
| N-1 | Two zones (or routes) with the same name | Each shows its stable ID after the shared name (*Gallery · zone-b*). Accept the wording, or ask for names to be unique at entry instead |
| R-1 | Rail at 200 % zoom with a long room name | The focused stop is never hidden, but a long name can make it taller than the 96 px horizontal rail (54 % visible in the fixture). Decide whether the narrow rail should grow or clamp names |
