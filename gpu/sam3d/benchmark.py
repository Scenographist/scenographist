"""Owner-run hardware evidence recorder. Executes inference; never provisions.

Only run on an already authorized GPU with a private signed job input file.
The evidence excludes signed URLs, secrets and exception text.
"""

import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import time
from diagnostics import preflight
import handler


def record(job, output, run=handler.run):
    output = Path(output)
    output.mkdir(parents=True, exist_ok=True)
    phases = []
    files = []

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

    started = time.perf_counter()
    error = None
    result = None
    try:
        result = run(
            job,
            find=timed("masks", handler.find_objects),
            rebuild=timed("object", handler.reconstruct),
            put=timed("upload", put),
            load=timed("image", handler.fetch_image),
        )
    except Exception as exception:
        error = type(exception).__name__
    evidence = {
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
    preflight(require_gpu=True)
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
            evidence = record(json.loads(args.job.read_text()), args.output)
        finally:
            sampler.terminate()
            try:
                sampler.wait(timeout=3)
            except subprocess.TimeoutExpired:
                sampler.kill()
                sampler.wait()
    raise SystemExit(1 if evidence["error_type"] else 0)
