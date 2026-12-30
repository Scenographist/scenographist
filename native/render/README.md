# Native render recipes (#391 F5, #392 H2)

Owner: Session 07. This folder holds the render recipes only. The node
agent that runs them is `native/agent/` (#388).

Run:

```bash
node --import tsx --test native/render/*.test.ts
```

Type check:

```bash
npx tsc -p tsconfig.native.json
```

**Fixture results are not acceptance.** Everything here runs on the CPU
reference renderer, on a compiled take of an authored scene (`testing/fixture.ts`)
and local adapters for the services listed as unpublished below.

## Ownership and adapters

| Need | Owner | Status | Here |
| --- | --- | --- | --- |
| Compiled take, v1 and v2 | #374, #445 | published | `compiled-take.ts`, and `scene-objects.ts` for the objects of v2 |
| Score tracks and manual cues in a take | #374, #445 | a compiled take's own score, played by `shared/playback/engine.ts` | `score-state.ts` |
| Release gate and validated storage (A2) | S05 | unpublished | `release.ts`, a `ReleaseGate` port with `LocalReleaseGate` |
| Claim, lease, settlement (F1, F2, F7) | S06, #376 #381 | unpublished | the agent's `MockControlPlane` |
| Score clock and ticks (T1) | S09, #380 | merged (#397) | `timebase.ts` re-exports `shared/playback/ticks` |
| Settlement (F7) and shot publication | S06, S05 | unpublished | `settlement.ts`: `MockSettlement`, `LocalShotPublications` |
| Shared acceptance fixture | S12, #150 Q1 | its names and opening | `testing/fixture.ts` |

Each adapter carries only what these recipes read. None is a proposal for
the owner's protocol. When the owner publishes, replace the adapter.

## Still recipe `render.still@1`

**Inputs.** One input, `take`: the compiled take plus every file it names.
Parameters: `takeDigest`, `cameraId`, optional `cameraRevision`, `profile`,
optional size and samples, `seed`, and optional `approvedProxies` (preview
only).

**Verification before rendering.**
- The compiled file's digest matches the job's.
- The take is in metres and in `SOURCE_FRAME`.
- Every file matches its length and SHA-256.
- Every mesh, material, texture and parent reference resolves.

Missing or corrupt inputs name the affected asset.

**The compiled take (#445)** is the only scene input. `encodeCompiledBundle(compiled bytes, files)` packs the file described in
`docs/native-compiled-take.md` with the meshes it names, and `readTake` reads it. Nothing else is looked up.
- `takeDigest` in the job is the SHA-256 of the compiled file. The output also names the frozen take it came from, as `frozenTakeDigest`.
- Each part is its own object, `<instance>/<feature>`, with its own material. A part without one is the grey of its mesh.
- The camera uses the lens, sensor and all three rotations. A picture whose shape is not the camera's aspect is refused.
- A light uses its lumens, level, beam and field angles, colour and colour temperature. The candela figure is the planning estimate of `shared/lens/stage/light.ts`, not photometry.
- Stage lights are bright. `exposure` scales the light before the display transform, and is recorded. There is no automatic exposure.
- In a `v2` take, walls are drawn with their doors and windows cut out, and platforms, columns, volumes and ramps in their saved shape. Any other kind is a box of its saved size, and is listed in `notShown`.
- An uploaded or generated model is read from its GLB, checked against its frozen length and SHA-256. It is fitted as Studio fits it: centred, one scale for all axes, resting on the base of its saved box. Parts split from it are drawn in their own boxes, once.
- A model shows its base colours and its colour textures: 8-bit PNG and JPEG up to 4096 texels a side, with the wrap the file asks for, and the nearest texel. Every triangle is flat shaded.
- `jpeg.ts` reads baseline and progressive JPEG without a library, so equal bytes give equal texels. Over 382 test files, no texel differs from libjpeg-turbo's by more than 4 of 255. That is what was seen, not a bound.
- `meshopt.ts` unpacks meshopt compression (`EXT_meshopt_compression` and `KHR_meshopt_compression`) without a library: corners, triangles and index lists, with the exponential filter. On 16,000 random packed streams it gave exactly what meshoptimizer's own decoder gives. One view unpacks to at most 64 MiB, one file to 256 MiB. Damaged data is refused.
- A model this renderer cannot draw faithfully is a stand-in, `object:<id>`, and `notShown` says why: a WebP or KTX2 colour texture, a four-colour, arithmetic-coded or turned (Exif) JPEG, Draco compression, a skeleton, shape keys, lines or points, or more than a million triangles. So is an object the designer froze as a box. A still refuses a stand-in, unless a preview approves it.
- **`notShown` lists what the picture leaves out:** a light whose output is not known, a gobo, metal, a model's glow, relief and see-through areas, a scanned world, a cable, and, in a still, the score's cues.
- **Frames follow the take's score.** Each shutter sample plays the score from the start with the shot's recorded Go inputs, by the same engine and cue rules as a visit in Studio. Objects, lamps, bars and cameras move, turn, fade, and come into or leave sight; what belongs to one goes with it. Doors and windows are cut where the cues have them.
- A cue that waits for a visitor to enter a zone does not fire. The frame lists it, and any cue that changes something the take does not hold. A Go that does not release its cue at its recorded time is refused.
- The compiled take does not hold a camera's parent. A camera moves only with its own cues.
- `light.direct@1` and `geometry.measure@1` read the same take, with the same beams and the same `notShown`.

There are no shadows, reflections or bounced light.

**Units.** Everything is in metres. Instance transforms compose with their
parents, and scale composes too, as in glTF.

**Profiles.**

| Profile | Default | Maximum | Samples | Proxies |
| --- | --- | --- | --- | --- |
| preview | 320×180 | 640×360 | 1–4 | approved ones, rendered with a magenta hatch and listed in `proxies` |
| final | 1280×720 | 4096×2304 | 4–64 | none |

Size and samples are validated before the take is read or a buffer is
allocated.

**Colour.**
- Working space: `lin_rec709`.
- Output: display `sRGB`, view `Standard` (clamp, then the sRGB encoding, once).
- The configuration digest is written into each PNG and its metadata, and pinned in each shot plan.

**Outputs.**
- `still`: the PNG. Its `tEXt` chunks carry take, camera, frame, renderer and colour. The file holds no timestamps, so equal inputs give equal bytes.
- `still-meta`: JSON with the renderer name, version and engine digest, the backend, take, camera and revision, light and material versions, profile, dimensions, samples, seed, colour, proxies, elapsed time per phase, byte count and SHA-256.
- A `binding` digest over {take, camera, frame, output}.

## Shot recipe and frames (#392)

See `FILM-RECEIVING.md`.

## Backend seam and comparison (#391)

- `backend.ts` lists the kernels a GPU backend must implement (`KERNELS`). It
  also provides an injected device probe, `selectBackend` (requested vs
  observed, with a CPU fallback labelled `cpu`), the camera as a 4×4 matrix
  (float64 matches `projectPoint`; the float32 error is under 0.01 px at 1280×720),
  deterministic material bindings, and `outputBackendRecord`, which refuses to
  claim device execution for a CPU render. This build ships **no GPU
  renderer** (`GPU_RENDERERS` is empty), so a present device still falls back.
- `compare.ts` decodes both stills independently (ffprobe/ffmpeg) and scores
  silhouette IoU ≥ 0.98, mask disagreement outside a 1 px edge band ≤ 0.1 %,
  and interior material mean |Δ| ≤ 2 levels. It records the metric, tolerance
  and sample set. A different take, camera, profile or byte digest blocks the
  comparison. A screenshot review is a separate field that never changes the
  verdict.
- `fixtures/reference-still.json` pins the take A preview and final digests
  (camera `cam-1` revision 7, seed 7). The decoded picture is pinned on every machine, the
  PNG bytes only on the runtime it names. No macOS run has been made of it yet.
- Frames and sequence manifests record `backend`, and mixed backends are refused.
  `renderSequence(..., { foreign: 'exclude' })` sets aside journal records from
  another plan or build (kept in `journal.excluded.jsonl`) and renders those
  frames again. The default still refuses.

## Geometry passes and the layout check (#1164, #1167)

Only the finish recipe below uses these. Stills and shots are unchanged.

- `passes.ts` gives depth, normal, base colour, object, kind and motion for one view, one sample at each pixel's centre. The object pass equals the renderer's own id buffer.
- `exr-layers.ts` writes the picture and its passes to one ZIP-compressed OpenEXR file, and reads it back. The labels are in the header. The #392 masters keep their own writer and bytes.
- Each object carries the `kind` it has in the scene. A native part has none and is labelled `unlabelled`.
- `layout-check.ts` looks for each object's outline in a finished picture and says `kept`, `changed` (with what moved, and how far) or `undecided`.

Limits of the layout check: it sees outlines only, not depth, added objects or quality. Its limits were set on two views of one authored scene. There it found every shifted, mirrored and empty picture, but 3 of 8 cases in which one object had moved 15 cm went unseen (in two of them the object moved mostly along the view). **It is not qualified on generated pictures, as there are none.**

## Generative finish `finish.image@1` (#1166)

An image model redraws the reference still at low strength, held to the scene by its depth, normals and object kinds. **No image model is installed, and none has been run.** The recipe is therefore not in the agent's list: an agent does not offer it and refuses it. The tests register it with a fake model.

1. The job names a take, a camera, the model and its adapters (id, revision, digest), the prompt, seed, steps, guidance, strength (at most 0.5) and how strongly each pass holds the picture. Any other field is refused.
2. The model on the machine must be the one the job names, by digest.
3. The recipe renders the still and its passes. If the layout check cannot judge that view, it stops before the model runs.
4. A blank picture, one of another size, or one that does not keep the layout is refused, and nothing is uploaded.

**Outputs.** `finish` (PNG) and `finish-meta` (JSON). Both say "Generative finish, not a physical render". The record holds the digests of the model, adapters, prompt, still and passes, the settings, the layout result, times and memory, and a `binding` digest. The prompt's text stays with the job. `verifyFinish` checks a file against its record. The still's release gate refuses a finish.

**Still needed for a real run:** approved weights (#1188), a GPU, a `FinishBackend` that loads them, and an entry in `RECIPES` with `device: 'gpu'` and `enforcedLimits`. The strength limit and the layout limits have to be set again on real pictures.

## Tolerances used by the tests

| Check | Tolerance |
| --- | --- |
| Landmark under projected point (ID pass) | exact instance |
| Panel bounding box vs camera projection | ±1.5 px |
| Rotated rail angle (opening, 90° about +Y) | 7–10° (computed 8.6°; 0° if unrotated) |
| Unlit colour patches | ±1 code value per channel |
| Lit red panel vs Lambert prediction | ±2 code values per channel |
| "Not blank" | at least 16 code values between darkest and brightest channel |

## Evidence classes

- `cpu-fixture`: everything in this folder. Its backend is `cpu-reference`, with platform, architecture, runtime and CPU model.
- **Owned-GPU acceptance:** none recorded. See `GPU-STILL-CHECKLIST.md`. A GPU result is recorded separately and is never inferred from CPU output.
