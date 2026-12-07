# S01 scene and Studio acceptance audit

Audit base: main `0438014`. PR #25 implemented #3/#5; #28–#30 and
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
during edits, viewport resource lifetime and edge dimension labels.

Undo for rail/MCP commands is implemented by #11. General editor undo/redo is not
an acceptance criterion of #3/#5 and is not claimed as complete by this audit.

## External acceptance evidence still required

#5 explicitly requires Claude Design prompt 1 artboards and house-rule tokens
from #4. Neither the private Claude Design canvas nor its resulting artboards
are present in the repository or available connected tools. Coordinate that
visual deliverable with S03; the implementation cannot assert it exists.

The original #5 provider-output decoder verification also remains unverified:
local GLB fixtures cannot prove compatibility with a real provider output. No
provider keys are committed, and the Wrangler D1 ID is still a placeholder.
No production deployment, paid generation, or production data mutation is part
of local validation. Do not close #5 until those acceptance checks are supplied.
