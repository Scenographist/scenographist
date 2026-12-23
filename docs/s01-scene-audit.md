# S01 scene and Studio acceptance audit

Initial audit base: main `0438014`; integrated the later #39 breakdown and #40 design-system PRs before final validation. PR #25 implemented #3/#5; #28–#30 and
#35–#37 added the Blockout, Dress, Takes, command, world, discipline, review
and export integrations. These components are retained.

## Shared interfaces for S02 and S03

- Scene documents/operations/registries: `shared/scene.ts`.
- One write path: `writeScene(env, userId, sceneId, batch, source, origin)`.
  HTTP clients cannot supply provenance/origin. Stale revisions conflict.
- Coordinates are world-space metres, Y up; hierarchy organises objects and
  does not implicitly move children. Euler rotations are degrees, ZYX.
- Client selection is object IDs; mode panels use `scene.discipline`.
- Reuse `use-scene`, `mode-panels`, renderer registry, `units`, status/provenance
  components and shortcut registry. No schema migration or interface rename
  is needed for the reliability changes.

## Scene foundation (#3)

Existing tests cover ownership on every route, strict schema/registry handling,
server provenance, asset isolation, geometry rejection, revision conflicts,
HTTP/service/socket history, two sockets and reviewer refusal, cleanup and
editing without generation jobs. The middleware spike was recorded on #3 before
#25 merged; only secureHeaders is bypassed on WebSocket upgrades.

S01 adds regression coverage for competing HTTP/service edits at one revision,
D1 recovery after cache loss and DO eviction, duplicate replacement IDs, typed
replacement object-limit violations, malformed socket JSON followed by a valid
batch, UTF-8 history byte retention, and a history-read failure that must not
persist an edit. A full 500-object rotated scene is validated, saved and reopened.

History retention now joins the snapshot/log D1 transaction. Rotated bounds are
computed once per object for overlap validation rather than once per pair.

## Studio (#5)

The existing editor has the viewport, transforms, measurement, shared selection,
inspector, modes, dock, relocated generation controls, optimistic rollback,
read-only preview, and subsequent workflow integrations. Audit follow-ups target
hierarchy presentation/editing, cancellation of scene reads, scene switching
during edits, viewport resource lifetime and edge dimension labels. These are
now implemented and regression-tested. The renderer/context and GLB cache live
across edits and selection changes; cached mesh resources are disposed only
when the viewport closes. Single-object scale uses local axes; group scale is
uniform, since the document cannot represent shear.

`npm run test:e2e` runs headless Chromium against a disposable local Worker,
D1 and R2 with no AI binding. It covers creation, numeric transforms, rejection
and rollback, history, a second live page, reparenting, reload, interrupted socket
recovery, visibility, real queue/R2 Engine-pack export, individually editable
GLB objects, context/model reuse, measurement and mode shortcuts. A 500-object
scene rendered in 2.4 seconds at approximately 33 fps / 6,188 triangles on this
Mac's headless software WebGL run; this is a smoke measurement, not a hardware
performance guarantee. Tests attach the actual metrics to their JSON report.

Run `npx playwright install chromium` once, then `npm run test:e2e`. To use an
installed Chromium locally, set `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH`. CI installs
its own browser. End-to-end sources also compile under `npm run check`.

Undo for rail/MCP commands is implemented by #11. General editor undo/redo is not
an acceptance criterion of #3/#5 and is not claimed as complete by this audit.

## Design acceptance evidence

The owner supplied both Claude references and S01 reviewed them in the signed-in
browser. The original Platform had nine pages and no scene-editor artboards.
S01 ran the house-rule review (prompt 0), then prompt 1 in that same design
project, preserving the nine earlier pages. The project now has sixteen pages.

Seven newly saved, individually named Studio pages cover:

- No selection, including a 12.0 m two-point measurement.
- One selected object with edge dimensions and a move gizmo.
- Several selected objects with combined bounds and the Scene JSON dock.
- Empty scene, with grid/helper and entry actions.
- Working/loading, held at 9 of 15 objects.
- Failed edit, showing X 14.0 m rejected and rolled back to X 6.0 m.
- Failed load, showing the storage 502 message and Retry.

All seven artboard frames were set and saved in the editor at **1440 × 900**;
the export menu confirmed that size. The all-pages PNG export produced 2×
2880 × 1800 images. The new scene states were inspected in the browser and in
local exported PNGs. The exporter reported one unembedded image; the loading
PNG lacks the small brand symbol, while its scene/editor content is intact.

Review corrected the initial depth/elevation swap, base-centre positions and
mirrored projection. The final scene frame is right-handed, Y up, with X width,
Z depth, the origin at the footprint centre on the floor, and world-space box
centres. Platform B reads X 6.0 / Y 1.4 / Z 1.0 m, size X 6.0 / Y 1.2 / Z 4.0 m;
the chosen artboard camera has +Z toward the viewer. Its bounds violation and
all dimension labels follow those numbers.

These are design prototypes: the viewport is SVG, gizmos are illustrative,
generation is simulated, readouts and history are sample data, and the JSON is
an illustrative mirror rather than the canonical API payload. Empty/load-failed
artboards list the grid/helper; production Create empty scene returns zero
objects. Production uses the shared scene schema and real Three.js/operations
path, covered separately by the tests above. Do not use prototype simulations
as evidence of production persistence, geometry or paid generation.

The owner explicitly chose to keep the artboards and exported images private.
Their private review is recorded here; Claude URLs and image binaries are
intentionally absent from this public repository and public issue comments.
The user-specified lizard candidate's original-export provenance remains
unverified. On 10 December 2026 the owner reclassified it as a third-party
compatibility fixture, so it no longer holds that acceptance check open; see
the provider record below. Do not request public design disclosure again without a change
in the owner's instructions.

Measured computed styles from the existing Platform v3 reference:

| Element | Value |
| --- | --- |
| Body ground | `#07090b` |
| Parameters panel | `#0a0d10` |
| Interface text | `#e6e9ec`, JetBrains Mono, 12.5 px |
| Primary action | `#53f7cc`, text `#07090b`, radius 4 px |
| Hairline divider | `rgba(255,255,255,0.08)` |

Those measurements were shared on #4 for S03 to reconcile against #40's
provisional token table. S01 preserves the merged design-system changes.

The provider-output decoder check is now complete; see
[the reproducible validation record](s01-provider-validation.md). Meshy's public
original 40 MB API-output GLB rendered with its embedded texture and remained
editable without an extra decoder. No provider key or paid generation was used.
The generic upload cap and production configuration were unchanged.
