"""Owner-run hardware evidence recorder. Executes inference; never provisions.

Only run on an already authorized GPU with a private signed job input file.
The evidence excludes signed URLs, secrets and exception text.
"""

import argparse
import hashlib
import json
import platform
import importlib.metadata
import numpy as np
from pathlib import Path
import subprocess
import time
from diagnostics import preflight
import handler


def record(job, output, run=handler.run, hardware=None):
    output = Path(output)
    output.mkdir(parents=True, exist_ok=True)
    phases = []
    files = []
    inputs = {}
    masks = []

    def timed(name, fn):
        def wrapped(*args):
            start = time.perf_counter()
            try:
                return fn(*args)
            finally:
                phases.append({"stage": name, "seconds": time.perf_counter() - start})

        return wrapped

    def put(url, name, data):
        handler.upload(url, name, data)
        files.append({"name": name, "bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()})

    def load(url):
        image = handler.fetch_image(url)
        rgb = image.convert("RGB")
        inputs.update(width=rgb.width, height=rgb.height, pixel_mode="RGB", decoded_pixel_sha256=hashlib.sha256(rgb.tobytes()).hexdigest())
        return image

    def find(image, maximum):
        found = list(handler.find_objects(image, maximum))
        for index, (_, score, mask) in enumerate(found):
            data = np.asarray(mask)
            masks.append({"index": index, "shape": list(data.shape), "dtype": str(data.dtype), "sha256": hashlib.sha256(data.tobytes()).hexdigest(), "selected_pixels": int(data.sum()), "score": float(score)})
        return found

    started = time.perf_counter()
    error = None
    result = None
    try:
        result = run(
            job,
            find=timed("masks", find),
            rebuild=timed("object", handler.reconstruct),
            put=timed("upload", put),
            load=timed("image", load),
        )
    except Exception as exception:
        error = type(exception).__name__
    evidence = {
        "evidence_version": 2,
        "input": inputs,
        "masks": masks,
        "hardware": hardware,
        "runtime": {"python": platform.python_version(), "system": platform.system(), "machine": platform.machine(), "packages": {name: importlib.metadata.version(name) for name in ["numpy", "Pillow", "requests", "trimesh"]}},
        "total_seconds": time.perf_counter() - started,
        "phases": phases,
        "files": files,
        "error_type": error,
        "objects": len(result["objects"]) if result else 0,
        "quality_review": "pending owner visual review",
        "pins": json.loads(Path(__file__).with_name("pins.json").read_text()),
    }
    (output / "timings.json").write_text(json.dumps(evidence, indent=2) + "\n")
    return evidence


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--job", type=Path, required=True)
    p.add_argument("--output", type=Path, required=True)
    args = p.parse_args()
    hardware = preflight(require_gpu=True)
    args.output.mkdir(parents=True, exist_ok=True)
    with (args.output / "gpu.csv").open("w") as gpu:
        sampler = subprocess.Popen(
            [
                "nvidia-smi",
                "--query-gpu=timestamp,utilization.gpu,memory.used",
                "--format=csv",
                "-l",
                "1",
            ],
            stdout=gpu,
            stderr=subprocess.DEVNULL,
        )
        try:
            evidence = record(json.loads(args.job.read_text()), args.output, hardware=hardware)
        finally:
            sampler.terminate()
            try:
                sampler.wait(timeout=3)
            except subprocess.TimeoutExpired:
                sampler.kill()
                sampler.wait()
    raise SystemExit(1 if evidence["error_type"] else 0)
