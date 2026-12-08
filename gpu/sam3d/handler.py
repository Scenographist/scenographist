"""Offline-model RunPod handler, contract 2. No keys/URLs are logged.

SAM 3 runs in a separate Python environment/process because its timm/ftfy/
Torch requirements conflict with the pinned SAM 3D environment. See SOURCES.md.
"""

from __future__ import annotations
import copy
import hashlib
import io
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import time
from datetime import datetime, timezone
from urllib.parse import urlparse
import warnings

import numpy as np
import requests
from PIL import Image, ImageOps
from pose import GLB_AXES, contract_object, finite, matrix_quat, quat_matrix, upstream_mesh_pose

CONTRACT = 2
MAX_IMAGE_BYTES = 20 * 1024 * 1024
MAX_IMAGE_PIXELS = 16_000_000
MAX_FILE_BYTES = 100 * 1024 * 1024
MAX_JOB_SECONDS = 1200
PROMPTS = [
    p.strip()
    for p in os.environ.get(
        "SAM3_PROMPTS",
        "chair,table,sofa,stool,bench,desk,cabinet,shelf,bed,lamp,plant,screen,podium,crate,barrel",
    ).split(",")
    if p.strip()
]
MIN_SCORE = float(os.environ.get("SAM3_MIN_SCORE", "0.5"))
MIN_AREA = float(os.environ.get("SAM3_MIN_AREA", "0.002"))
_models = {}


def _slug(text):
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")[:30] or "object"


def _signed_url(url):
    if not isinstance(url, str) or len(url) > 4096:
        raise ValueError("Invalid signed file URL")
    u = urlparse(url)
    if (
        u.scheme != "https"
        or not u.hostname
        or u.username
        or u.password
        or u.query
        or u.fragment
        or not re.fullmatch(r"/api/host-files/[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+", u.path)
    ):
        raise ValueError("Invalid signed file URL")
    return u


def fetch_image(url):
    data = bytearray()
    started = time.monotonic()
    try:
        with requests.get(url, timeout=(10, 30), stream=True, allow_redirects=False) as r:
            if r.status_code != 200:
                raise ValueError("Input download failed")
            for chunk in r.iter_content(64 * 1024):
                if time.monotonic() - started > 60:
                    raise TimeoutError("Input download timed out")
                data.extend(chunk)
                if len(data) > MAX_IMAGE_BYTES:
                    raise ValueError("Image is larger than 20 MB")
    except requests.RequestException:
        raise RuntimeError("Input download failed") from None
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(io.BytesIO(data)) as image:
                if (
                    image.format not in {"PNG", "JPEG", "WEBP"}
                    or image.width * image.height > MAX_IMAGE_PIXELS
                    or getattr(image, "n_frames", 1) != 1
                ):
                    raise ValueError("Unsupported image or pixel budget exceeded")
                return ImageOps.exif_transpose(image).convert("RGB")
    except (OSError, Image.DecompressionBombWarning, Image.DecompressionBombError):
        raise ValueError("Malformed or oversized image") from None


def upload(upload_url, name, data):
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,60}\.(glb|ply)", name):
        raise ValueError("Invalid output name")
    if not isinstance(data, bytes) or not 0 < len(data) <= MAX_FILE_BYTES:
        raise ValueError("Output is empty or larger than 100 MB")
    digest = hashlib.sha256(data).hexdigest()
    try:
        with requests.put(
            f"{upload_url}/{name}",
            data=data,
            headers={"Content-Length": str(len(data)), "X-Content-SHA256": digest},
            timeout=(10, 120),
            allow_redirects=False,
        ) as r:
            # A 409 is safe to resume only when the stored checksum matches.
            if r.status_code == 201:
                return
            if r.status_code == 409 and r.json().get("sha256") == digest:
                return
            raise RuntimeError(f"Output upload failed ({r.status_code})")
    except (requests.RequestException, ValueError):
        raise RuntimeError("Output upload failed") from None


def validate_masks(found, shape, max_objects):
    checked = []
    for label, score, mask in found:
        m = np.asarray(mask)
        if m.shape != shape or m.dtype != np.bool_ or not m.any():
            raise ValueError("Invalid per-object mask")
        score = float(score)
        if not np.isfinite(score) or not 0 <= score <= 1 or not isinstance(label, str) or not label:
            raise ValueError("Invalid segmentation result")
        if score >= MIN_SCORE and m.mean() >= MIN_AREA:
            checked.append((label, score, m))
    return dedupe(checked, max_objects)


def dedupe(found, max_objects, iou=0.6):
    if not 1 <= max_objects <= 12:
        raise ValueError("max_objects must be 1..12")
    kept = []
    for label, score, mask in sorted(found, key=lambda f: -f[1]):
        if all((mask & k[2]).sum() / max(1, (mask | k[2]).sum()) < iou for k in kept):
            kept.append((label, score, mask))
        if len(kept) == max_objects:
            break
    return kept


def find_objects(image, max_objects):
    """Official Sam3Processor API is called by segment.py in /opt/sam3-env."""
    if "sam3d" in _models:
        del _models["sam3d"]
        import gc
        import torch

        gc.collect()
        torch.cuda.empty_cache()
    with tempfile.TemporaryDirectory(prefix="sam3-masks-") as directory:
        root = Path(directory)
        image.save(root / "image.png")
        args = [
            os.environ.get("SAM3_PYTHON", "/opt/sam3-env/bin/python"),
            str(Path(__file__).with_name("segment.py")),
            str(root / "image.png"),
            str(root / "masks.npz"),
            str(max_objects),
        ]
        try:
            result = subprocess.run(
                args,
                env={**os.environ, "CUDA_HOME": "/usr/local/cuda", "CONDA_PREFIX": "/opt/sam3-env"},
                timeout=600,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                check=False,
            )
        except subprocess.TimeoutExpired:
            raise TimeoutError("SAM 3 segmentation timed out") from None
        if result.returncode:
            raise RuntimeError("SAM 3 segmentation failed; run deployment diagnostics")
        with np.load(root / "masks.npz", allow_pickle=False) as out:
            return validate_masks(
                zip(out["labels"].tolist(), out["scores"].tolist(), out["masks"]),
                (image.height, image.width),
                max_objects,
            )


def _numpy(value):
    return np.asarray(value.detach().cpu() if hasattr(value, "detach") else value, dtype=float)


def _like(value, reference):
    return reference.new_tensor(value) if hasattr(reference, "new_tensor") else np.asarray(value)


def align_gaussian(gs, scale, centre):
    """Uniform native scale + native Z-up -> the centred GLB frame."""
    if not np.allclose(scale, scale[0]):
        raise ValueError("PLY export requires uniform upstream scale")
    gs = copy.deepcopy(gs)
    xyz, sizes, rotations = gs.get_xyz, gs.get_scaling, gs.get_rotation
    gs.from_xyz(_like((_numpy(xyz) * scale) @ GLB_AXES - centre, xyz))
    matrices = [GLB_AXES.T @ quat_matrix(q) for q in _numpy(rotations)]
    gs.from_rotation(_like([matrix_quat(m) for m in matrices], rotations))
    gs.mininum_kernel_size *= float(scale[0])
    gs.from_scaling(sizes * float(scale[0]))
    return gs


def reconstruct(image, mask, seed):
    if "sam3d" not in _models:
        import sys

        sys.path.insert(0, os.environ.get("SAM3D_NOTEBOOK", "/opt/sam-3d-objects/notebook"))
        from inference import Inference

        _models["sam3d"] = Inference(
            os.environ.get("SAM3D_CONFIG", "/models/sam3d/checkpoints/pipeline.yaml"), compile=False
        )
    out = _models["sam3d"](np.asarray(image), mask, seed=seed)
    if out.get("glb") is None:
        raise ValueError("SAM 3D returned no mesh")
    mesh = out["glb"].copy()
    vertices, centre_cv, rotation_cv, centre, scale = upstream_mesh_pose(
        mesh.vertices, _numpy(out["rotation"]), _numpy(out["translation"]), _numpy(out["scale"])
    )
    mesh.vertices = vertices
    glb = mesh.export(file_type="glb")

    # Generate optional PLY lazily; the adapter currently requests only GLB.
    def ply():
        gs = align_gaussian(out["gs"], scale, centre)
        with tempfile.TemporaryDirectory(prefix="sam3d-ply-") as directory:
            path = Path(directory) / "object.ply"
            gs.save_ply(str(path))  # documented upstream path interface
            return path.read_bytes()

    return glb, ply, vertices, rotation_cv, centre_cv, [1.0, 1.0, 1.0]


def run(
    job_input,
    find=find_objects,
    rebuild=reconstruct,
    put=upload,
    load=fetch_image,
    clock=time.monotonic,
    now=lambda: datetime.now(timezone.utc),
):
    if not isinstance(job_input, dict) or job_input.get("contract") != CONTRACT:
        raise ValueError("Unsupported host contract")
    read = _signed_url(job_input.get("image_url"))
    write = _signed_url(job_input.get("upload_url"))
    if read.netloc != write.netloc:
        raise ValueError("Signed file origins must match")
    try:
        expires = datetime.fromisoformat(job_input["upload_expires_at"].replace("Z", "+00:00"))
        remaining = (expires - now()).total_seconds()
    except (KeyError, ValueError, TypeError):
        raise ValueError("Invalid signed URL expiry") from None
    if remaining <= 0:
        raise ValueError("Signed file URLs have expired")
    started = clock()
    deadline = started + min(remaining, MAX_JOB_SECONDS)

    def check_deadline():
        if clock() >= deadline:
            raise TimeoutError("Reconstruction deadline exceeded")

    maximum = job_input.get("max_objects", 12)
    if isinstance(maximum, bool) or not isinstance(maximum, int) or not 1 <= maximum <= 12:
        raise ValueError("max_objects must be 1..12")
    seed = job_input.get("seed", 0)
    if isinstance(seed, bool) or not isinstance(seed, int) or not 0 <= seed <= 2**32 - 1:
        raise ValueError("Invalid reconstruction seed")
    formats = job_input.get("formats", ["glb"])
    if (
        not isinstance(formats, list)
        or "glb" not in formats
        or any(f not in {"glb", "ply"} for f in formats)
    ):
        raise ValueError("Unsupported output formats")
    image = load(job_input["image_url"])
    check_deadline()
    found = validate_masks(find(image, maximum), (image.height, image.width), maximum)
    objects, counts = [], {}
    for label, score, mask in found:
        check_deadline()
        slug = _slug(label)
        counts[slug] = counts.get(slug, 0) + 1
        obj_id = f"{slug}-{counts[slug]}"
        glb, ply, vertices, rotation, translation, scale = rebuild(image, mask, seed)
        obj = contract_object(
            obj_id,
            label.capitalize(),
            score,
            f"{obj_id}.glb",
            f"{obj_id}.ply" if "ply" in formats else None,
            vertices,
            rotation,
            translation,
            scale,
        )
        validate_file(glb, "glb")
        ply_data = ply() if callable(ply) and "ply" in formats else ply
        if "ply" in formats:
            validate_file(ply_data, "ply")
        check_deadline()
        put(job_input["upload_url"], obj["glb"], glb)
        check_deadline()
        if "ply" in formats:
            check_deadline()
            put(job_input["upload_url"], obj["ply"], ply_data)
            check_deadline()
        objects.append(obj)
    if not objects:
        raise RuntimeError("No objects found in the image")
    return {"version": CONTRACT, "frame": "opencv", "objects": objects}


def validate_file(data, kind):
    if not isinstance(data, bytes) or not 0 < len(data) <= MAX_FILE_BYTES:
        raise ValueError("Invalid output file size")
    if kind == "glb":
        import struct

        if (
            len(data) < 20
            or data[:4] != b"glTF"
            or struct.unpack_from("<II", data, 4) != (2, len(data))
            or data[16:20] != b"JSON"
        ):
            raise ValueError("Malformed GLB output")
        offset = 12
        while offset < len(data):
            if offset + 8 > len(data):
                raise ValueError("Truncated GLB chunk header")
            length = struct.unpack_from("<I", data, offset)[0]
            if length % 4 or offset + 8 + length > len(data):
                raise ValueError("Malformed GLB chunk length")
            offset += 8 + length
        try:
            doc = json.loads(data[20 : 20 + struct.unpack_from("<I", data, 12)[0]])
            if (not isinstance(doc, dict) or not isinstance(doc.get("asset"), dict)
                or doc["asset"].get("version") != "2.0" or not isinstance(doc.get("meshes"), list)
                or not doc["meshes"]):
                raise ValueError()
        except (ValueError, TypeError):
            raise ValueError("Malformed GLB JSON") from None
    elif kind == "ply" and (not data.startswith(b"ply\n") or b"end_header\n" not in data[:65536]):
        raise ValueError("Malformed PLY output")


def handler(job):
    # Exception texts returned to RunPod must not include signed URLs/secrets.
    try:
        return run(job["input"])
    except Exception as error:
        return {"error": f"SAM 3D {type(error).__name__}; check input and deployment diagnostics"}


if __name__ == "__main__":
    import runpod
    from diagnostics import preflight

    preflight(require_gpu=True, load_models=True)
    runpod.serverless.start({"handler": handler})
