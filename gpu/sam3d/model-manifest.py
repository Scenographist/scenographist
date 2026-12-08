"""Hash owner-downloaded, revision-pinned weights. Does not download/accept terms."""

import argparse
import hashlib
import json
from pathlib import Path

if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("root", type=Path)
    a = p.parse_args()
    pins = json.loads(Path(__file__).with_name("pins.json").read_text())
    files = {}
    for folder in ["sam3", "sam3d"]:
        if not (a.root / folder).is_dir():
            raise SystemExit("Both model directories must exist")
        for path in sorted((a.root / folder).rglob("*")):
            if not path.is_file() or ".cache" in path.parts:
                continue
            h = hashlib.sha256()
            with path.open("rb") as f:
                for chunk in iter(lambda: f.read(1024 * 1024), b""):
                    h.update(chunk)
            files[path.relative_to(a.root).as_posix()] = h.hexdigest()
    manifest = {
        "revisions": {n: pins[n]["checkpoint_revision"] for n in ["sam3", "sam3d"]},
        "files": files,
        "notice": "Hashes owner-downloaded files; source revision must also be verified from download receipts.",
    }
    (a.root / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
