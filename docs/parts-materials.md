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
A new candidate does not touch the scene. When a candidate is accepted (`set asset` with a different asset), the object's parts stay, with their names, hidden state and materials, but `params.meshRef` is cleared to null. Their mesh indices referred to the old GLB. A part with no `meshRef` is unmatched until the object is split again (Deliverable 2). The palette is never changed.

## Not done here
Deliverable 2 (segmentation jobs, adapter, price row, Split into parts) is blocked on the GPU host decision shared with #22, and on #8: the Hunyuan3D-Part register row is **blocked** (its licence excludes the EU, UK and South Korea), and no other segmentation row exists. Regenerating one part is shown disabled with the reason. The design artboards (prompt 8) were not produced.
