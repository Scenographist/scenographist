# Feature artboard reconciliation (#34)

The owner’s existing private Platform canvas and Next Stage brief are the visual
sources. Public documentation records implementation contracts and verification;
it deliberately excludes private design URLs, images and source exports.

## Sequence and evidence

Prompt 0 (house rules) and Prompt 1 (seven Studio states) were reviewed by S01.
S07 runs foundation prompts 2, 3 and 4 in order before the requested feature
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
| 14 Handoff | Fifteen private package/live-link pages; actual editor frames corrected to 1440 × 900; failed-state PNG inspected | Sample curl and badge contract corrections requested; mock file sizes and write progress are not service evidence |
| 17 Build sheet | Original prompt read; exact drawing and STEP link opened locally | New artboards and comparison pending |
| 18 Component sheet | Shared development gallery expanded under #4 | Final design sheet deferred until prerequisites |

## Implementation contracts to preserve

| Workflow | Shipped behavior and boundaries |
| --- | --- |
| Parts/materials | Isolate, hover, explode, per-part materials/hide/delete, shared palette replacement and lock. Automatic Tripo segmentation stays price-gated. Unavailable part regeneration remains disabled with its reason. Confidence is only displayed when supplied; no invented confidence. Generated parts remain visual only. |
| Review | Links pin a saved take with view/comment access, expiration and optional password. Anonymous review omits the editor shell; mobile comments use a bottom sheet. Object-local pins, decisions and reviewer permissions use existing server routes. AR is offered only when a real USDZ exists. |
| Handoff | Packages show the actual planned file tree, sizes, provenance and format statuses. Existing unsupported formats/add-ons remain explicitly unavailable. Live link reports real connector state; no simulated connection is represented as installed. |
| Build sheet | Exact template geometry supports dimension checks, orthographic/isometric/exploded views, cut list, PDF/CSV and available STEP. Generated meshes are blocked with a rebuild form. Custom non-template CAD remains tracked in #41. Human dimension checks do not certify structural or fabrication safety. |

## Independently verified usability fixes

- Material replacement counts report request failures, preserve a changed target
  and ignore late responses after Cancel. Pending writes disable duplicate actions.
- Share controls have accessible names. Failed take/link reads expose Retry;
  revocation failures remain visible. Clipboard feedback only claims success
  after a successful write, with a selectable link as fallback.
- Failed reviewer replies preserve their draft and disable duplicate pending writes; phone errors remain in the header outside the comments drawer.
- Build-sheet dimension refusals remain unchecked and show the server reason.
  Clipboard denial leaves keyboard-focusable, selectable parametric source.
- Live link distinguishes checking, unavailable/Retry and confirmed not-installed states; a failed request does not assert a tool is absent.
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
