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

## External acceptance evidence still required

The owner supplied both Claude design references and S01 read them in the
signed-in browser. “Scenographist Next Stage” is the design brief and 19 prompts;
its checklist reads **0 of 19 run**. “Scenographist - Platform” has nine pages,
with Platform v3 still presenting Parameters, a single-model viewport, and
Console/Outputs. These are useful references, but they do not contain #5's
three requested scene-workspace artboards (none/one/several selected), or their
empty/working/done/failed variants. Coordinate that remaining deliverable with
S03. No Claude messages or design files were changed.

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

The original #5 provider-output decoder verification also remains unverified:
local GLB fixtures cannot prove compatibility with a real provider output. No
provider keys are committed, and the Wrangler D1 ID is still a placeholder.
No production deployment, paid generation, or production data mutation is part
of local validation. Do not close #5 until those acceptance checks are supplied.
