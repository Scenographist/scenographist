"""Read-only deployment checks. Never submits a paid job or prints credentials."""

from __future__ import annotations
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import re
import time
from model_files import model_files


def preflight(require_gpu=False, model_root=None, load_models=False):
    if load_models and not require_gpu:
        raise ValueError("Loading models requires GPU readiness checks")
    root = Path(model_root or os.environ.get("SAM3D_MODEL_ROOT", "/models")).resolve()
    manifest_path = root / "manifest.json"
    if not manifest_path.is_file():
        raise RuntimeError("Missing owner-generated model manifest")
    manifest = json.loads(manifest_path.read_text())
    pins = json.loads(Path(__file__).with_name("pins.json").read_text())
    for name in ["sam3", "sam3d"]:
        if manifest.get("revisions", {}).get(name) != pins[name]["checkpoint_revision"]:
            raise RuntimeError("Checkpoint revision does not match the pinned model revision")
    declared = manifest.get("files")
    if not isinstance(declared, dict) or not declared:
        raise RuntimeError("Model manifest must list the snapshot files")
    actual = model_files(root)
    if set(declared) != set(actual):
        raise RuntimeError("Model manifest inventory does not match the snapshot")
    for filename, expected in declared.items():
        if not isinstance(expected, str) or not re.fullmatch(r"[a-f0-9]{64}", expected):
            raise RuntimeError("Invalid checkpoint checksum")
        path = (root / filename).resolve()
        if not path.is_relative_to(root.resolve()) or not path.is_file():
            raise RuntimeError("Missing model file or invalid model manifest path")
        digest = hashlib.sha256()
        with path.open("rb") as stream:
            for chunk in iter(lambda: stream.read(1024 * 1024), b""):
                digest.update(chunk)
        if digest.hexdigest() != expected:
            raise RuntimeError("Checkpoint checksum mismatch")
    for required in ["sam3/sam3.pt", "sam3d/checkpoints/pipeline.yaml"]:
        if required not in manifest.get("files", {}):
            raise RuntimeError("Model manifest lacks a required file")
    configured = {
        "SAM3_CHECKPOINT": os.environ.get("SAM3_CHECKPOINT", str(root / "sam3/sam3.pt")),
        "SAM3D_CONFIG": os.environ.get("SAM3D_CONFIG", str(root / "sam3d/checkpoints/pipeline.yaml")),
    }
    for value in configured.values():
        target = Path(value).resolve()
        if not target.is_relative_to(root) or target.relative_to(root).as_posix() not in declared:
            raise RuntimeError("Configured model path is outside the verified manifest")
    result = {"checkpoints": "verified against owner manifest", "gpu_tested": False}
    if require_gpu:
        import torch

        if (
            not torch.cuda.is_available()
            or torch.cuda.get_device_properties(0).total_memory < 32 * 1024**3
        ):
            raise RuntimeError("CUDA GPU with at least 32 GiB is required")
        if torch.cuda.get_device_capability(0)[0] >= 10:
            raise RuntimeError("Pinned CUDA 12.1 reconstruction stack does not support Blackwell")
        subprocess.run(
            [sys.executable, "-m", "pip", "check"],
            check=True,
            stdout=subprocess.DEVNULL,
            timeout=60,
        )
        subprocess.run(
            [os.environ.get("SAM3_PYTHON", "/opt/sam3-env/bin/python"), "-m", "pip", "check"],
            check=True,
            stdout=subprocess.DEVNULL,
            timeout=60,
        )
        if load_models:
            subprocess.run(
                [
                    os.environ.get("SAM3_PYTHON", "/opt/sam3-env/bin/python"),
                    str(Path(__file__).with_name("segment.py")),
                    "--check-model",
                ],
                env={**os.environ, "CUDA_HOME": "/usr/local/cuda", "CONDA_PREFIX": "/opt/sam3-env"},
                check=True,
                stdout=subprocess.DEVNULL,
                timeout=600,
            )
            sys.path.insert(0, os.environ.get("SAM3D_NOTEBOOK", "/opt/sam-3d-objects/notebook"))
            from inference import Inference

            model = Inference(
                os.environ.get("SAM3D_CONFIG", str(root / "sam3d/checkpoints/pipeline.yaml")),
                compile=False,
            )
            del model
            import gc

            gc.collect()
            torch.cuda.empty_cache()
            result["models_load"] = "verified"
        result.update(
            gpu_available=True,
            gpu=torch.cuda.get_device_name(0),
            vram_bytes=torch.cuda.get_device_properties(0).total_memory,
        )
    return result


def host_health(endpoint, key):
    from urllib.parse import urlparse
    import requests

    u = urlparse(endpoint)
    if (
        u.scheme != "https"
        or u.hostname != "api.runpod.ai"
        or not re.fullmatch(r"/v2/[A-Za-z0-9_-]+/?", u.path)
        or u.port not in (None, 443)
        or u.username
        or u.password
        or u.query
        or u.fragment
    ):
        raise ValueError("Expected a RunPod HTTPS endpoint")
    started = time.monotonic()
    try:
        with requests.get(
            endpoint.rstrip("/") + "/health",
            headers={"Authorization": "Bearer " + key},
            timeout=(5, 15), stream=True, allow_redirects=False,
        ) as r:
            if r.status_code != 200:
                return {"healthy": False, "http_status": r.status_code}
            body = bytearray()
            for chunk in r.iter_content(4096):
                if time.monotonic() - started > 30 or len(body) + len(chunk) > 64 * 1024:
                    return {"healthy": False, "reason": "host health response exceeded its budget"}
                body.extend(chunk)
            data = json.loads(body)
        if not isinstance(data, dict) or not isinstance(data.get("workers"), dict) or not isinstance(data.get("jobs"), dict):
            return {"healthy": False, "reason": "invalid host health schema"}
        counters = lambda values: {
            k: v for k, v in values.items()
            if isinstance(v, int) and not isinstance(v, bool) and v >= 0
        }
        return {"healthy": True, "workers": counters(data["workers"]), "jobs": counters(data["jobs"])}
    except (requests.RequestException, ValueError, TypeError, AttributeError):
        return {"healthy": False, "reason": "host did not provide valid health data"}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--load-models", action="store_true")
    parser.add_argument("--gpu", action="store_true")
    parser.add_argument("--host-health", action="store_true")
    args = parser.parse_args()
    if args.load_models and not args.gpu:
        parser.error("--load-models requires --gpu")
    if args.host_health:
        result = host_health(os.environ["SAM3D_ENDPOINT"], os.environ["SAM3D_API_KEY"])
    else:
        result = preflight(require_gpu=args.gpu, load_models=args.load_models)
    print(json.dumps(result, sort_keys=True))
    return 1 if args.host_health and not result["healthy"] else 0


if __name__ == "__main__":
    raise SystemExit(main())
