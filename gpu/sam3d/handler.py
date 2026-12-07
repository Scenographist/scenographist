"""RunPod Serverless handler: one photo in, one GLB per object out (#31).

Input (worker/services/sam3d.ts, contract 1):
    {contract: 1, image_url, upload_url, upload_expires_at, max_objects, seed, formats}
image_url and upload_url are signed, expiring Worker URLs. The handler never
receives R2 credentials or a Scenographist API key. Each file is PUT to
f"{upload_url}/{name}" with a Content-Length; names match [A-Za-z0-9_-]{1,60}.(glb|ply).

Output: {version: 1, frame: "opencv", objects: [...]} as checked by
hostOutputSchema in worker/services/sam3d.ts.

Model calls are isolated in find_objects() and reconstruct(). They follow the
SAM 3 and SAM 3D Objects READMEs at the commits pinned in the Dockerfile, and
they are the only parts not covered by CPU tests (test_pose.py, test_handler.py).
"""
from __future__ import annotations

import io
import os
import re

import numpy as np
import requests
from PIL import Image

from pose import contract_object

CONTRACT = 1
MAX_IMAGE_BYTES = 20 * 1024 * 1024
MAX_FILE_BYTES = 100 * 1024 * 1024
# Concept prompts for SAM 3. Override with SAM3_PROMPTS="chair,table,...".
PROMPTS = [p.strip() for p in os.environ.get(
    "SAM3_PROMPTS",
    "chair,table,sofa,stool,bench,desk,cabinet,shelf,bed,lamp,plant,screen,podium,crate,barrel",
).split(",") if p.strip()]
MIN_SCORE = float(os.environ.get("SAM3_MIN_SCORE", "0.5"))
MIN_AREA = float(os.environ.get("SAM3_MIN_AREA", "0.002"))  # share of the image

_models = {}


def _slug(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")[:30] or "object"


def fetch_image(url: str) -> Image.Image:
    with requests.get(url, timeout=60, stream=True) as r:
        r.raise_for_status()
        data = r.raw.read(MAX_IMAGE_BYTES + 1, decode_content=True)
    if len(data) > MAX_IMAGE_BYTES:
        raise ValueError("Image is larger than 20 MB")
    return Image.open(io.BytesIO(data)).convert("RGB")


def upload(upload_url: str, name: str, data: bytes) -> None:
    if len(data) > MAX_FILE_BYTES:
        raise ValueError(f"{name} is larger than 100 MB")
    r = requests.put(f"{upload_url}/{name}", data=data, headers={"Content-Length": str(len(data))}, timeout=120)
    if r.status_code not in (201, 409):  # 409: a retried job already uploaded it
        raise RuntimeError(f"Upload of {name} failed: {r.status_code}")


def find_objects(image: Image.Image, max_objects: int):
    """SAM 3 concept segmentation: [(label, score, mask HxW bool)], best first,
    with near-duplicate masks of the same region dropped."""
    if "sam3" not in _models:
        from sam3.model_builder import build_sam3_image_model
        from sam3.model.sam3_image_processor import Sam3Processor

        _models["sam3"] = Sam3Processor(build_sam3_image_model())
    processor = _models["sam3"]
    state = processor.set_image(image)
    found = []
    for prompt in PROMPTS:
        out = processor.set_text_prompt(state=state, prompt=prompt)
        for mask, score in zip(out["masks"], out["scores"]):
            m = np.asarray(mask.cpu() if hasattr(mask, "cpu") else mask).squeeze().astype(bool)
            s = float(score)
            if s >= MIN_SCORE and m.mean() >= MIN_AREA:
                found.append((prompt, s, m))
    return dedupe(found, max_objects)


def dedupe(found, max_objects: int, iou: float = 0.6):
    kept = []
    for label, score, mask in sorted(found, key=lambda f: -f[1]):
        if all((mask & k[2]).sum() / max(1, (mask | k[2]).sum()) < iou for k in kept):
            kept.append((label, score, mask))
        if len(kept) >= max_objects:
            break
    return kept


def reconstruct(image: Image.Image, mask: np.ndarray, seed: int):
    """SAM 3D Objects for one mask: (glb bytes, ply bytes, vertices, rotation_wxyz, translation, scale)."""
    if "sam3d" not in _models:
        import sys

        sys.path.append(os.environ.get("SAM3D_NOTEBOOK", "/opt/sam-3d-objects/notebook"))
        from inference import Inference

        _models["sam3d"] = Inference(os.environ.get("SAM3D_CONFIG", "/opt/sam-3d-objects/checkpoints/hf/pipeline.yaml"), compile=False)
    out = _models["sam3d"](np.asarray(image), mask, seed=seed)
    mesh = out["glb"]
    glb = mesh.export(file_type="glb")
    ply_buf = io.BytesIO()
    out["gs"].save_ply(ply_buf)
    as_list = lambda t: np.asarray(t.detach().cpu() if hasattr(t, "detach") else t, dtype=float).reshape(-1).tolist()
    return glb, ply_buf.getvalue(), np.asarray(mesh.vertices), as_list(out["rotation"]), as_list(out["translation"]), as_list(out["scale"])


def run(job_input: dict, find=find_objects, rebuild=reconstruct, put=upload, load=fetch_image) -> dict:
    if job_input.get("contract") != CONTRACT:
        raise ValueError(f"Unsupported contract {job_input.get('contract')}")
    max_objects = max(1, min(int(job_input.get("max_objects", 12)), 12))
    seed = int(job_input.get("seed", 0))
    want_ply = "ply" in job_input.get("formats", ["glb"])
    image = load(job_input["image_url"])
    objects, counts = [], {}
    for label, score, mask in find(image, max_objects):
        slug = _slug(label)
        counts[slug] = counts.get(slug, 0) + 1
        obj_id = f"{slug}-{counts[slug]}"
        glb, ply, vertices, rotation, translation, scale = rebuild(image, mask, seed)
        put(job_input["upload_url"], f"{obj_id}.glb", glb)
        ply_name = None
        if want_ply:
            ply_name = f"{obj_id}.ply"
            put(job_input["upload_url"], ply_name, ply)
        objects.append(contract_object(obj_id, label.capitalize(), score, f"{obj_id}.glb", ply_name, vertices, rotation, translation, scale))
    if not objects:
        raise RuntimeError("No objects found in the image")
    return {"version": CONTRACT, "frame": "opencv", "objects": objects}


def handler(job):
    return run(job["input"])


if __name__ == "__main__":
    import runpod

    runpod.serverless.start({"handler": handler})
