# Parts and the scene material palette (#23, Deliverable 1)

## Data
- `scene.settings["parts-materials"]` = `{ materials: [{id, name, color, roughness, metalness}], locked }`, written only by `set scene setting`. A material is a parametric surface (colour, roughness, metalness) used to draw its sphere and preview swaps; whether it replaces textures baked into a generated GLB is the open question in #23.
- Kind `part` (registered in `shared/scene.ts`): `SceneObject.parentId` is the object it belongs to; params `{name, meshRef (mesh index or R2 key), source manual|automatic, confidence 0..1|null, hidden, materialId}`. Parts skip bounds and overlap checks, count toward the 500-object and 1 MB limits, and a part with no parent or a missing parent is `missing-parent`.
- "Where used" and counts are derived by `materialUsage(scene)`; nothing else is stored.

## Operations
- `set material {id, partId?, material}`. With a palette, `material` must be a palette id or null (`unknown-material`); `partId` must name a part of `id` (`foreign-part`) and sets that part's `params.materialId` only.
- Without a palette, materials stay free text, exactly as before (the existing Studio inspector). `POST /api/scenes/:id/materials/init {baseRevision}` creates one record per distinct legacy name and rewrites every surface to its id in one batch.
- `POST /api/scenes/:id/materials/replace {baseRevision, from, to, dryRun?}`: `dryRun` returns `{changed}` and writes nothing; otherwise one batch, one revision, returning `{scene, changed}`; any refusal changes nothing.
- Removing a palette material that surfaces still use is `material-in-use`, with the count in the message.
- Create, rename and delete a material, lock or unlock the palette, hide a part (`set params`) and delete a part (`remove`) are ordinary batches on `POST /api/scenes/:id/ops`.
- Provenance does not change with materials: parts of a generated object are shown as "visual only".

## Palette lock
`paletteConstraint(scene)` returns `Use only these materials: …` when the palette is locked. `withPalette(prompt, scene)` in `worker/services/dress.ts` applies it to every new object generation:
- `objectJob` covers Dress, Dress all and the command rail's first dress;
- `newCandidate` covers new candidates, replacing the sentence stored with the old request by the current one, or dropping it when the palette is unlocked.

The designer's own prompt is kept as written in `generation_jobs.prompt`. The constrained text is what is sent: `refined_prompt` and `request_json.prompt`. The lead is shortened to keep the constraint whole within `OBJECT_PROMPT_LIMIT`. `POST /api/jobs/:id/regenerate` reuses the stored request as is, so it carries the palette from when that request was made.

## Parts when an object is regenerated
A new candidate does not touch the scene. When a candidate is accepted (`set asset` with a different asset), the object's parts stay, with their names, hidden state and materials, but `params.meshRef` is cleared to null. Their mesh indices referred to the old GLB. A part with no `meshRef` is unmatched until the object is split again (see "Split into parts"), or until Undo in the comparison sheet puts the earlier model and its matches back. The palette is never changed.

## Split into parts (#32)

> **Historical notice (22 December 2026, #440).** Tripo is described below as the
> segmentation provider, with its price waiting for the owner. Decision D1 in the register
> of #439 rules out hosted model, CAD and generation services. The price request is
> closed, and #32 builds segmentation in-house. The description of current code stays
> until #453 removes it.
Hunyuan3D-Part stays **blocked** (territory). The segmentation provider is Tripo `/v3/mesh/segment`, on Tripo's confirmed register row. See docs/providers.md, "Segmentation alternatives".

- **Job.** Kind `segmentation`, provider `tripo`, one `generation_jobs` row per run inserted through `insertJob`. It is started by the queue and polled by the GenerationJob object, like every other kind. The adapter is `tripoSegmentation` in `worker/services/adapters.ts`.
  - If the object's GLB came from a Tripo object job, its task id is segmented directly.
  - Otherwise the queue reads the GLB from R2 (at most 50 MB, Tripo's `/v3/files` limit), uploads it, imports it, then segments it. The stage `import:<granularity>` chains import to segment.
- **Result.** `finish()` reads the segmented GLB's JSON chunk (`shared/glb-parts.ts`: mesh index, node name, parent node name, bounds with node transforms). It writes one batch through the scene's Durable Object (`shared/parts-split.ts`, origin "generated asset"):
  - `set asset` to the segmented GLB;
  - for each mesh, either update the existing part whose name matches (case-insensitive) or add a new one;
  - a matched part keeps its id, name, hidden state and material; only `meshRef` and `source: automatic` change, plus its box;
  - a new part is named after the GLB node, with its parent node in `notes`;
  - unmatched old parts stay, with `meshRef` null.
  - Boxes use the viewport's fit: uniform scale into the object box, centred, resting on its base, then the object's rotation.
  - Every written part is **visual only**. At most 200 parts per split.
- **Skipped writes.** If the object is gone, or its asset changed while the job ran, nothing is written; the GLB stays in R2 and on the job row. A file that is not a GLB, or has no parts, fails the job and leaves the scene alone.
- **Routes.**
  - `GET /api/scenes/:id/objects/:objectId/split/estimate` returns `{unavailable, price, hasModel, granularities, notice}`.
  - `POST …/split {granularity?}` returns 202 `{job}`. While a split for the object is queued or running, it returns that job (200, `existing: true`) instead of starting and charging another.
  - `GET …/split/jobs` lists recent runs.
  - `POST …/split/:jobId/cancel` fails the row with "Cancelled" and stops its poller; a cancelled run is never written. A Tripo task already started keeps running at Tripo and may still be charged.
  - Retry is `POST /api/jobs/:id/retry`.
- **Client.** `client/src/components/studio/split-parts.tsx` is shown under the part list of an isolated object. It has the cost line, detail (simple / balanced / detailed), progress with Cancel, failure with Retry (not for a cancel) and the visual-only notice.
- **Blocked on the owner: the price.** Tripo's current primary global API list price is verified at $0.40 (40 provider credits), read2026-12-08. The Scenographist product quote remains an owner decision. `pricing.ts` has no `segmentation` row, so the estimate shows "unavailable" and the start route answers **503 "no price recorded"** without writing a row or calling Tripo. To enable it, the owner adds `{kind: "segmentation", provider: "tripo", quality: "draft", credits, minutes}` after the product price is approved; settled provider billing is separately recorded from `credits_consumed`, with `TRIPO_API_KEY` set.

## Not done here
The segmentation price row (above). Part completion (`/v3/mesh/complete`, which fills hidden faces of each part) is not wired. Regenerating one part is shown disabled with the reason. Studio design artboards remain private and are outside this public validation record.

### Request recovery

A failed replacement-count request displays the server refusal and leaves Apply disabled. Closing the dialog invalidates pending counts; a late response cannot reopen it or replace a changed target. Apply/init requests disable duplicate submissions while pending.


## Segmentation validation follow-up (S07)

- Shared GLB envelope validation is used by Studio and the Worker: valid GLB2
  length/chunks, embedded resources, bounded JSON, finite transforms/bounds,
  affine matrices, normalized quaternions and bounded acyclic node traversal.
  Invalid external assets are rejected before job insertion/provider upload.
  These checks use declared POSITION bounds; they do not certify every vertex.
- Composed transforms and all transformed corners must remain finite. One bad
  node rejects the entire result rather than silently dropping that mesh. Local
  matrices must decompose to TRS, matching glTF/Three; world shear from valid
  nested TRS is preserved. Owned external sources run these geometry checks and
  require a mesh before any job insertion or provider upload. This does not
  replace full glTF conformance, skinned/morphed-pose evaluation or live provider
  quality review.
- New mesh references use `node:N`, preserving separate instances of the same
  mesh. Numeric mesh indices remain compatible. Mesh-parent hierarchy becomes
  nested part parents; group-only ancestry remains represented by names/notes.
  Unique source hints preserve repeated-name IDs/materials/hidden state. Ambiguous
  legacy names remain unmatched rather than assigning overrides by occurrence.
  Provider reordering without a unique source hint has no semantic identity guarantee.
- Regenerating an owning asset clears references through nested part chains,
  stopping at independent object/asset boundaries. Unmatched old parts remain
  editable but their stale mesh reference is cleared, including repeated apply.
- Migration0011 adds a nullable active-submission key and partial unique index.
  Historical/in-flight rows are preserved; new concurrent submissions share one
  active job and one queue send. Completed/failed rows release the slot. No
  provider work is deleted or silently cancelled by migration.
- Seven-day-old Tripo source task IDs fall back to the owned-file import path.
  Eligibility uses a parseable, nonfuture local creation timestamp as well as
  completion freshness. A delayed observation of completion cannot renew an old
  task's eligibility. This is a conservative fallback window, not an observed
  provider expiry: the current local history does not persist Tripo's authoritative
  `files_expire_at`. Recent valid source tasks retain the no-upload shortcut;
  old, invalid or future-dated records use the existing owned-file path.
  The same source query runs again at queue dispatch, including manual retries
  that carry an earlier task ID. If eligibility no longer holds, only the start
  input switches to the owned-file import path; cached request history remains
  unchanged. Missing, oversized or malformed backups fail before a provider
  upload. This does not add automatic replay after an unknown paid submission.
  Product pricing remains gated; the separately exposed provider quote is not
  authorization to spend. CPU/API fixtures are authored deterministic data,
  not successful paid segmentation evidence.

## Actual mesh editing

The viewport resolves numeric legacy mesh references and new per-node instance
references against cached glTF metadata. It renders those meshes through their
own part roots in both assembled and isolated views, preserving hierarchy
transforms and original primitive materials. Assigned geometry is removed from
the parent clone to avoid double rendering. Nested mesh nodes retain transform
frames when ancestor geometry is removed. Cache-owned geometry/textures remain
shared; palette override materials are separately disposed. Missing references
keep a visible box/error until resplit rather than selecting another instance.
Manual/unmatched part boxes remain available in isolated view.

Hide/show and nested visibility, independent transforms, palette changes and
exploded positions persist through existing scene operations; explosion itself
is a temporary view. Original multi-material assignments remain until an
explicit palette replacement. Imported/generated descendants stay visual-only.
Configuration failures expose Retry; failed submissions retain detail and show
a visible error. Old-object estimate/job responses are ignored after selection
changes, and duplicate pending UI submissions are guarded.

Progress polling also ignores superseded failures for the same object. A
successful latest poll clears its connection error; it leaves independent
start/cancel/retry failures visible. Two recorded-response regressions reproduced
the stale-error behavior before correction. Chromium now interrupts and recovers
the recorded progress feed while loading real authored GLB meshes through local
R2, retaining the real unavailable product-price estimate. This is transport/UI
validation, not a paid Tripo result or a change to the provider gate.

The Chromium regression uses authored tetrahedra:16 actual mesh triangles,
versus bounding-box/double-parent rendering. It checks hide/show/reopen and
visual-only state, with existing material/review workflows retained. The reusable authored corpus covers nested groups/mesh
parents, repeated names/instances, multiple materials, mirrored and rotated
transforms, millimetre coordinates and invalid documents; see
`tests/fixtures/parts/README.md`.

## S08 material and catalogue integration

See [the integration validation record](s08-material-integrations.md) for nested inheritance, revision-bound previews, session bulk undo/redo, palette-safe catalogue replacement, conservative segmented-part identity matching and export fidelity limits. `dryRun` now returns explicit-assignment count, captured revision and affected object/part IDs/names (including inherited effects). Direct part IDs in `set material` update `params.materialId`, just like the parent/part form. Asset changes invalidate nested part references and per-file node indices.
