# SAM 3D worker (#31)

This worker serves image to layout: from one photo, it returns one GLB (and
optionally one PLY splat) per object, plus a box pose. It is a RunPod
Serverless handler. The Worker drives it through `worker/services/sam3d.ts`.

Nothing here is deployed or paid for. Before any of it runs, the owner must:

1. Accept the SAM licence for `facebook/sam-3d-objects` and `facebook/sam3` on Hugging Face (both checkpoints are gated).
2. Pick the commits to pin, then build the image (see the Dockerfile header).
3. Create a RunPod Serverless endpoint with a GPU of at least 32 GB.
   - A flex worker (min 0) costs nothing while idle.
   - Search excerpts, not read at source: L40S about $0.00053/s, A100 80 GB about $0.00076/s.
   - Not Blackwell: the stack is CUDA 12.1 with torch 2.5.1.
4. Set the Worker secrets and variable:
   - `SAM3D_ENDPOINT`: `https://api.runpod.ai/v2/<endpoint id>`
   - `SAM3D_API_KEY`: the RunPod key
   - `PUBLIC_ORIGIN`: the app's https origin, so that signed file URLs reach the Worker.
5. Confirm the `sam3d` row in `worker/services/providers.ts` and `docs/providers.md`.
6. Check the `image_layout` / `sam3d` price row in `worker/services/pricing.ts` against the measured GPU seconds.

## What the handler does

1. Downloads the photo from the signed `image_url`.
2. Finds objects with SAM 3 concept prompts (`SAM3_PROMPTS`, `SAM3_MIN_SCORE`, `SAM3_MIN_AREA`). Overlapping masks are merged, best first, and at most 12 objects are kept.
3. Runs SAM 3D Objects once per mask. Each call returns a mesh, a Gaussian splat and a pose.
4. Uploads `<id>.glb` (and `<id>.ply`) by PUT to `{upload_url}/{name}`. The URL is signed, expires after 2 hours, writes only into the job's folder and never overwrites.
5. Returns contract 1, `{version, frame: "opencv", objects: [{id, label, confidence, glb, ply?, rotation_wxyz, translation, extent}]}`.
   - `translation` is the box centre in camera space.
   - `extent` is the box size in the object's own frame. Both are computed in `pose.py`.

The Worker turns the camera frame (x right, y down, z forward) into the scene frame. It then rests the lowest object on the floor and centres the footprint. Every object is applied as **visual only**.

## Tests

CPU only, with the model calls faked:

```bash
cd gpu/sam3d && python3 -m unittest test_pose test_handler
```

`find_objects()` and `reconstruct()` follow the SAM 3 and SAM 3D Objects READMEs. They are the only code that has not run. Check them against the pinned commits on the first deploy.
