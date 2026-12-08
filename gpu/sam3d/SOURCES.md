# Verified source contracts (8 December 2026)

No gated model has been downloaded, no terms accepted, and no GPU inference
has been run by this change. `pins.json` contains public source and checkpoint
revision identifiers, not an assertion of owner permission.

| Component | Pin / evidence |
| --- | --- |
| SAM 3D Objects source | `f91db411c50efee93d8db7aeb323885650f6f722` |
| SAM 3 source | `31cb7e624e4fe95301b1be1d4e809111593d2e45` |
| SAM 3D checkpoint repository revision | `2e73555018d2741ccd486e56c24fac41155a1dc6` |
| SAM 3 checkpoint repository revision | `3c879f39826c281e95690f02c7821c4de09afae7` |
| SAM 3D environment | upstream `environments/default.yml`: Linux-64, Python 3.11, CUDA 12.1; Torch 2.5.1 / torchvision 0.20.1 |
| SAM 3 environment | Python 3.12; Torch 2.10.0 / torchvision 0.25.0, cu128; timm 1.0.22, ftfy 6.1.1 |
| Container bases | official CUDA 12.8.1 and micromamba 2.3.2 registry manifest digests in Dockerfile |
| Handler packages | exact versions in requirements.txt; CPU transitive packages and hashes in requirements-cpu.lock |

Both checkpoint repositories reported `gated: manual` through their public
Hugging Face metadata. Their model cards identify a custom licence (`other`),
not Apache/MIT. The public source licences are the **SAM License**, dated
19 November 2025, covering code and weights. The owner must independently
review and accept the current gated checkpoint terms; reading public source
and metadata is not evidence of access approval. Licence copies are retained
in the image build records. Third-party dependency licences need to remain
with any redistributed container; inspect the actual resolved installation.
The provider register stays unconfirmed.

Primary sources:

- [SAM 3D setup](https://github.com/facebookresearch/sam-3d-objects/blob/f91db411c50efee93d8db7aeb323885650f6f722/doc/setup.md): core → PyTorch3D → inference install order, Kaolin wheel index and Hydra patch; HF download contains a nested `checkpoints/` directory.
- [SAM 3D inference](https://github.com/facebookresearch/sam-3d-objects/blob/f91db411c50efee93d8db7aeb323885650f6f722/notebook/inference.py): `Inference(config_file, compile=False)(image, mask, seed=...)`; RGB NumPy image and H×W mask.
- [SAM 3D postprocessing](https://github.com/facebookresearch/sam-3d-objects/blob/f91db411c50efee93d8db7aeb323885650f6f722/sam3d_objects/model/backbone/tdfy_dit/utils/postprocessing_utils.py): GLB rotates native Z-up mesh coordinates to Y-up.
- [SAM 3D visualizer](https://github.com/facebookresearch/sam-3d-objects/blob/f91db411c50efee93d8db7aeb323885650f6f722/sam3d_objects/utils/visualization/scene_visualizer.py) and [transform composition](https://github.com/facebookresearch/sam-3d-objects/blob/f91db411c50efee93d8db7aeb323885650f6f722/sam3d_objects/data/dataset/tdfy/transforms_3d.py): `points(row) * scale @ rotation + translation` in PyTorch3D camera space.
- [PyTorch3D camera axes](https://pytorch3d.org/docs/cameras): +X left, +Y up, +Z toward scene.
- [SAM 3 builder](https://github.com/facebookresearch/sam3/blob/31cb7e624e4fe95301b1be1d4e809111593d2e45/sam3/model_builder.py) and [processor](https://github.com/facebookresearch/sam3/blob/31cb7e624e4fe95301b1be1d4e809111593d2e45/sam3/model/sam3_image_processor.py): explicit `checkpoint_path`, `load_from_HF=False`, `set_image`, `reset_all_prompts`, `set_text_prompt`; returns `masks` and `scores`.
- [Torch wheel pairs](https://pytorch.org/get-started/previous-versions/): separate cu121/cu128 pairs above.
- [SAM 3D licence](https://github.com/facebookresearch/sam-3d-objects/blob/f91db411c50efee93d8db7aeb323885650f6f722/LICENSE), [SAM 3 licence](https://github.com/facebookresearch/sam3/blob/31cb7e624e4fe95301b1be1d4e809111593d2e45/LICENSE), [checkpoint metadata](https://huggingface.co/api/models/facebook/sam-3d-objects), [SAM 3 checkpoint metadata](https://huggingface.co/api/models/facebook/sam3).
- [RunPod queue API](https://docs.runpod.io/serverless/endpoints/send-requests): `/run`, `/status`, `/cancel`, read-only `/health`, execution policies in milliseconds; TTL includes queue and execution.
- [R2 conditional writes/checksums](https://developers.cloudflare.com/r2/api/workers/workers-api-reference/): atomic `onlyIf`, SHA-256 checking on streamed puts.

## Coordinate derivation

Let A = `[[1,0,0],[0,0,-1],[0,1,0]]`, C = diag(-1,-1,1),
F = diag(1,-1,-1). With row vectors, upstream emits GLB vertices g = local·A
and poses p = (local·scale)·R + t. We bake scale in the native frame,
then re-centre GLB vertices on their local box. The contract's column rotation
is `Rcv = C·Rᵀ·A`; its centre includes the transformed local mesh centre.
The adapter changes only camera axes: `Rscene = F·Rcv`, `centre = F·centreCV`.
It must not conjugate the rotation by F because GLB local axes stay unchanged.

PLY Gaussians are transformed into that same centred GLB frame, including
uniform scale and orientation. Upstream's pose decoder expands one uniform
scale across three axes; non-uniform PLY scale is explicitly rejected. GLB
handles non-uniform scale by baking it before bounds/placement are computed.
The Worker centres the combined footprint and puts its lowest box on the floor.
Single-view dimensions remain estimates; a user-provided metric scale does not
turn reconstructed geometry into exact/measured geometry. Every object remains
an independent root object with server-derived visual-only provenance.

## Evidence limits

`verify-upstream.py` verifies pinned signatures using AST without importing
model code. CPU tests use real trimesh-generated GLB bytes, a deterministic
PLY fixture and synthetic model outputs. `fixtures/cpu-contract.json` is a
recorded CPU fixture, **not a recorded reconstruction from a GPU**. Hardware
latency, GPU utilization, reconstruction quality, CUDA extension compatibility
and a complete approved GPU dependency lock remain unverified. Do not mark
those checks as passing based on mocks, static analysis or installation plans.


## Renewed verification

The public checkpoint metadata was re-read without authentication for both exact
pinned revisions: each still reports a manual gate and a custom licence. No
checkpoint bytes were requested and no gate was accepted. The two pinned source
checkouts passed `verify-upstream.py` again. Official processor output is boolean
`masks` with a singleton channel; preserve image axes and reject non-binary or
mismatched mask/score arrays rather than coercing them into valid-looking masks.

Pinned micromamba 2.3.2 [CLI flags](https://github.com/mamba-org/mamba/blob/2.3.2/micromamba/src/list.cpp)
and [list implementation](https://github.com/mamba-org/mamba/blob/2.3.2/libmamba/src/api/list.cpp)
verify SHA-256/no-pip explicit export and its banner/no-marker behavior. The
[explicit-file contract](https://mamba.readthedocs.io/en/stable/user_guide/micromamba.html#explicit-spec-files)
requires @EXPLICIT. The recorder emits that canonical format, and verify mode
compares/replays conda artifacts as well as pip. These source checks and fake
installation transcripts are not a completed Linux/CUDA image build.
