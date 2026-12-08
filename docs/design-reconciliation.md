# Feature artboard reconciliation (#34)

The owner’s existing private Platform canvas and Next Stage brief are the visual
sources. Public documentation records implementation contracts and verification;
it deliberately excludes private design URLs, images and source exports.

## Sequence and evidence

Prompt 0 (house rules) and Prompt 1 (seven Studio states) were reviewed by S01.
S07 ran foundation prompts 2, 3 and 4 in order before the requested feature
prompts 8, 13, 14 and 17. Existing artboards are preserved. New prototypes are
not evidence of working providers, persistence, format interchange or measured
performance. Prompt 18 must follow all required prompts 1–17.

| Prompt | Current evidence | Remaining |
| --- | --- | --- |
| 2 Brief | Seven private pages; actual editor frames corrected to 1440 × 900; exported PNGs verified at 2880 × 1800 (2×) | Reference uploads and breakdown are simulated; hover attribution lacks keyboard linking in the prototype |
| 3 Blockout | Five private pages: stage/game done, architecture empty, drawing working, rejected bounds; actual editor frames corrected to 1440 × 900; failed-state PNG inspected | Fixed prototype camera; openings represented separately; rotated-edge snapping approximate |
| 4 Dress | Five private pages (mixed, empty, batch ready, batch working/failure, object failure); actual editor frames corrected to 1440 × 900; failure PNG inspected | Candidate images and progress are explicitly simulated; quotes unavailable |
| 8 Parts | Eight private parts/palette states saved; actual editor frames corrected to 1440 × 900 | Isolated part PNG inspected; keyboard highlighting reconciled; confidence and generation remain simulated/gated |
| 13 Review | 14 desktop and 7 phone pages saved; actual editor frames corrected to 1440 × 900 and 390 × 844; phone failed-write PNG inspected | Prototype presence/pins are sample data; no real provider/account evidence |
| 14 Handoff | Fifteen private package/live-link pages; actual editor frames corrected to 1440 × 900; failed-state PNG inspected | Badge and curl contracts reconciled; mock file sizes and write progress are not service evidence |
| 17 Build sheet | Twelve private exact/blocked/rebuild/check/copy/export pages; actual frames corrected to 1440 × 900; completed-sheet PNG inspected; exact drawing and STEP opened locally | Prototype title labels truncate; estimates are illustrative; custom CAD remains #41 |
| 18 Component sheet | Full private2400×6400 sheet plus six2400×1600 export companions; all required components/states/shortcut notes, filterable overlay and21-comparison audit | Full-sheet PNG exporter produced transparency; companions were downloaded, checked for pixels and visually inspected. No full156-page visual QA claim |

## Implementation contracts to preserve

| Workflow | Shipped behavior and boundaries |
| --- | --- |
| Parts/materials | Isolate, hover, explode, per-part materials/hide/delete, shared palette replacement and lock. Automatic Tripo segmentation stays price-gated. Unavailable part regeneration remains disabled with its reason. Confidence is only displayed when supplied; no invented confidence. Generated parts remain visual only. |
| Review | Links pin a saved take with view/comment access, expiration and optional password. Anonymous review omits the editor shell; mobile comments use a bottom sheet. Object-local pins, decisions and reviewer permissions use existing server routes. AR is offered only when a real USDZ exists. |
| Handoff | Packages show the actual planned file tree, sizes, provenance and format statuses. Existing unsupported formats/add-ons remain explicitly unavailable. Live link reports actual token activity: No token, Waiting for scene read, Scene read recently or Needs synchronization. Native receiving-app adapters remain unavailable; a token read does not prove installation or application import. |
| Build sheet | Exact template geometry supports dimension checks, orthographic/isometric/exploded views, cut list, PDF/CSV and available STEP. Generated meshes are blocked with a rebuild form. Custom non-template CAD remains tracked in #41. Human dimension checks do not certify structural or fabrication safety. |

## Independently verified usability fixes

The later [S08 integration acceptance snapshot](s08-integration-acceptance.md)
records the current application follow-up and precise source revisions. It
preserves this private-artboard acceptance and intentional implementation
differences while correcting verified keyboard, responsive and accessibility
defects. Its six-state matrix keeps pending implementations and external
acceptance criteria separate from verified main behavior.

- Material replacement counts report request failures, preserve a changed target
  and ignore late responses after Cancel. Pending writes disable duplicate actions.
- Share controls have accessible names. Failed take/link reads expose Retry;
  revocation failures remain visible. Clipboard feedback only claims success
  after a successful write, with a selectable link as fallback.
- Failed reviewer replies preserve their draft and disable duplicate pending writes; phone errors remain in the header outside the comments drawer.
- Build-sheet dimension refusals remain unchecked and show the server reason.
  Clipboard denial leaves keyboard-focusable, selectable parametric source.
- Live link distinguishes checking, unavailable/Retry and token activity; a failed request does not assert a tool is absent, and recent reads do not claim a native connector is installed.
- A delayed reconnect snapshot cannot overwrite a newer WebSocket revision.
  The regression reproduces the exact CI response-order race.

A local Chromium workflow uses real D1/R2 and no model bindings: material
count/cancel, exact build sheet/STEP link, Export, saved take, share creation,
anonymous phone request-changes and immediate revoke/refusal. A second real R2
GLB workflow verifies keyboard part selection, visual-only provenance, explode,
material edits, hide/show and reopening. Both workflows pass locally (23.4 s).
Targeted DOM tests cover
failed/stale requests, denied clipboard and refused dimension checks. Token and
responsive checks for the wider shell are recorded in `docs/design-system.md`.


## Recorded implementation differences

The shipped editor retains resizable panels and the existing shared palette dock;
the design prototypes use fixed panels and an inspector/material tab. These are
presentation differences, not separate scene schemas. Both expose isolate,
explode, selection, per-part material and palette counts. Keyboard focus now
highlights the same part as hover. The production low-confidence marker remains
strictly below 0.5; missing confidence is unavailable, not a low score.
Prototype confidence values, local Undo and mock split progress are not claims
of production provider output or general editor undo. Part regeneration copy
states what is enabled in Scenographist rather than asserting no provider has
such a capability.

A revoked reviewer socket now replaces the open viewport with a refusal, and
reopening still checks the server. Failed phone writes remain visible in the
header; reply text stays available for retry. The anonymous workflow pins an
explicitly saved edited take before checking its geometry, rather than treating
unsaved live edits as a review snapshot.

The Handoff prototype separates Package, Target, Format and Deliver into four
steps; production keeps its existing three steps and offers the engine target
inside Files. Both use the same package/target contract, provenance and supported-format labels.
Production uses the actual server file plan; the private prototype uses
explicitly illustrative fixture plans. The illustrative curl now follows
`POST /api/scenes/{sceneId}/exports` with `{kind, options}`. Unsupported USDZ,
native DWG/FBX and unavailable connectors are not enabled by the design.

The Build Sheet prototype uses an A1 workshop composition and source/check/export
tabs. Production retains the responsive dialog, independently scaled PDF pages
and existing exact template forms, including exploded drawings and CSV. Its
layout chooses a standard sheet/scale that fits instead of claiming a screen is
physically 1:20. Imported meshes use the same blocked provenance as generated
meshes (PR #63); only rebuilding with authored dimensions restores exact geometry.

Handoff PDF planning and writing now omit automatic wall-clock metadata. The
visible drawing date remains, while repeated writes on the same date produce
identical bytes and match the planned size. A deterministic two-time regression
reproduced the prior mismatch; 71 film/stage/export/build-sheet tests pass.

## Completion record (2026-12-08)

All original prerequisite prompts1–17 were produced before Prompt18. The final
project contains156pages: the149 earlier pages remain unchanged by the final
component-sheet step, which adds the full sheet and six export companions.
The published editor's actual frame sizes were saved, rather than inferred
from HTML dimensions. The shortcut overlay was opened, filtered for Measure,
cleared and closed in the published preview. All six companion PNGs are
2400×1600 with opaque, nonblank pixels and were visually inspected. The single
full component sheet remains available despite the full-size PNG export defect.

The private audit lists21 comparisons and separates intended workflow context
from design drift and a matching item. Guest review keeps its own shell;
workshop millimetres, clearance precision, fixed comparison cameras and
workflow-specific provenance presentation are purposeful. Older reference
artboards were not silently rewritten to follow the new sheet. The remaining
prototype differences are an audit record, not evidence of production defects.

Production reconciliation is covered by merged #54, #56, #65, #70, #71 and #74:
fonts/tokens/gallery, keyboard and failure recovery, responsive brief tables,
actual editable part geometry, catalogue/material consistency, measurement
boundaries and selection tokens. The complete local current-main Chromium run
passed30tests with2optional original-provider tests skipped; CI independently
passed the same30cases and all7jobs on #74. Those optional skips establish no
asset evidence by themselves. Separate opt-in runs verified an unchanged original
GLB linked by Meshy’s official documentation and the supplied lizard ZIP member.
The lizard’s original provider-export provenance remains unverified (#5); this
is separate from the established provenance of the official Meshy sample.

The owner explicitly requested private designs. Accordingly, public records
contain this verification summary and implementation contracts, with no private
URLs, screenshots or source exports. This replaces public artboard attachment
where the original issue requested it. No provider execution, external
application import or safety certification is inferred from a design prototype.


## Follow-up request-boundary validation (2026-12-08)

A renewed comparison with the existing private Parts, Review, Handoff and Build
Sheet exports did not require new artboards or changes to the approved identity.
Three delayed-response regressions were reproduced before fixing them: a review
link from scene A appeared/copied in scene B, a pending export from A appeared
under B, and an object A dimension check overwrote object B’s cached build sheet.

Share responses now stay within the open sheet and selected scene; closing or
switching clears the one-time URL and password. A committed old request still
invalidates its original scene’s link list, without exposing its token in a new
context. Export sessions reset on scene changes and close/reopen; build-sheet
mutations retain their original object/cache key. These UI boundaries do not
cancel or roll back server operations that have already committed.

Handoff keeps package choices through failure, offers Retry progress for failed
reads and Retry export for a terminally failed package, and shows retry failures.
Retry progress only reads the existing package. Retry export starts a new free
export using the same package/options; it calls no generation provider. Clipboard
denial leaves a keyboard-selectable curl command and never claims it was copied.
The existing three-step package workflow and server contracts are preserved.


Follow-up local validation: all 146 client tests and all three TypeScript targets
pass. The three request-identity regressions failed before the fix (3 failed,
10 passed), then all 17 targeted cases passed, including close/reopen, clipboard,
progress-read and terminal-package retry behavior. The two real local D1/R2
Chromium reconciliation cases passed in 19.6 s; separate actual segmented-part and
MCP browser cases also passed. The browser test injects a 503 progress response and
clipboard refusal, then retrieves the actual completed local export; it does not
claim a real provider outage or generated output. Captures cover desktop parts
and build sheet, tablet handoff recovery and phone review. Initial expanded runs
failed on ambiguous alert selectors, corrected to identify the intended error.


## Takes and command rail (2026-12-08)

Takes now show which action is running on which take, disable every row action
until it settles, and on failure name the action, the take and the server's
reason with Retry and Dismiss. Rename stays open with the typed name until the
server accepts it; an empty name is refused before any request. Copy link
reports success only after the clipboard write resolves and otherwise leaves a
selectable link. Tree rows are keyboard-focusable (↑ ↓ move the focused take),
the first take of a branch names its parent, and Restore on the current take and
Approve on the approved take are off with visible reasons. The contact sheet
shows Current/Approved on tiles, a selected count, Clear and an explicit Compare
selected that explains why it is off; Compare has compact A/B pickers, a
difference count, an overlay colour legend and Home/End on the wipe.

The command rail pickers move with ↑ ↓ and pick with Enter; Escape closes a
picker, then cancels planning (a late response is ignored), then clears the card.
A failed propose keeps the text and the previous card (labelled as kept) and
offers Retry with the same body; Apply always sends the instruction that produced
the card. The card counts the selection, labels free local edits against
credit-priced regeneration and explains the dashed ghosts. A rail console row
opens the take it saved, and its undo says it reverts only that command.

Deliberate differences from the prototype, kept because of existing bindings:

- Restore take stays palette-only: the prototype's ⇧R is Blockout's ramp tool.
  W (wipe), C (contact sheet), V (viewport), D (compare) and N (rename) are Studio
  or rail keys, so Takes uses B (branch), A (approve), L (copy link), F2 (rename)
  and ↑ ↓, registered only while the panel shows the tree. Save take keeps ⇧T.
- ⌘/Ctrl+Enter to apply is handled inside the rail, because the New scene sheet
  registers it globally; the palette lists "Command rail: apply selected".
- "Undo last command only" is palette-only; ⌘Z is left for the editor's undo.
- Restore makes the saved snapshot the working scene and marks it Current; only
  Branch saves a new take. The panel says so rather than repeating the
  prototype's "restore creates a new take".
- Compare counts differences between the two snapshots, not operations.
