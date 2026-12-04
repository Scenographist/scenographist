# Image to editable blockout (#22, Deliverable 1)

**Stated limit:** the result is a draft layout from one image, not measured space.

- `shared/image-layout.ts`: the product's own result shape. Each object has an id, centre, size, rotation (degrees) and optional confidence and label, in layout units; `scale` gives metres per unit. A result that does not match fails the job.
- `worker/services/imageLayout.ts` (pure): each object becomes an `add` of a grey `box` in group `set`, with the scale applied, and is checked with `applyOps` + `validateScene`. Objects outside the bounds are refused; overlaps are flagged (applying an overlapping pair is refused as one batch).
- `POST /api/scenes/:id/image-layouts {assetKey, scale?}`: strict body, 401/404/400 as for other scene routes, the key must be the caller's PNG, JPEG or WebP upload, `RL_GENERATION`. With no adapter registered it returns **503 not configured** and creates no job.
- `GET /api/scenes/:id/image-layouts/:jobId`: the proposal (per object: size, position, state ok/flagged/refused, violations). Writes nothing.
- `POST /api/scenes/:id/image-layouts/:jobId/apply {baseRevision, objectIds}`: the server rebuilds the operations from the stored result and writes them as one batch with origin `model-proposed` (so every object is "visual only") and log source `image-layout:<jobId>`. The client sends no geometry or provenance. Discard is client-only.
- Jobs are read through an injectable `LayoutJobStore` (`createImageLayoutRoutes(store)`). The default store has no adapter. **Blocked on #9:** `insertJob`, the `image_layout` queue case, `output_keys` and the price row; **blocked on a GPU host decision and #8:** the SAM 3D Objects adapter (Deliverable 2). Lock violations on Apply come from #7 once its lock rule exists.
- Client: `FromImage` (client/src/components/studio/from-image.tsx), registered as a Blockout panel by `registerFromImagePanel()`.
