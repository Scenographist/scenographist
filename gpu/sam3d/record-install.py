"""Record actual installation evidence, or compare against an approved lock."""

import json
import pathlib
import subprocess
import sys

name, mode = sys.argv[1:]
root = pathlib.Path("/app")
freeze = subprocess.check_output([sys.executable, "-m", "pip", "freeze", "--all"], text=True)
# Never record credential-bearing direct URLs, even in a local build artifact.
if any(
    "://" in line and "@" in line.split("://", 1)[1].split("/", 1)[0]
    for line in freeze.splitlines()
):
    raise RuntimeError("Credential-bearing dependency URL cannot be recorded")
if mode == "verify":
    expected = (root / "locks" / f"{name}.freeze").read_text()
    if sorted(freeze.splitlines()) != sorted(expected.splitlines()):
        raise RuntimeError(f"{name} installation differs from approved freeze")
records = root / "build-records"
(records / f"{name}.freeze").write_text(freeze)
# Editable source locations are pinned separately by pins.json, not constraints.
constraints = (
    "\n".join(line for line in freeze.splitlines() if "==" in line and not line.startswith("#"))
    + "\n"
)
(records / f"{name}.constraints").write_text(constraints)
conda = subprocess.check_output(
    ["/usr/local/bin/micromamba", "list", "--explicit", "-p", sys.prefix], text=True
)
(records / f"{name}.conda-explicit.txt").write_text(conda)
(records / "pins.json").write_text((root / "pins.json").read_text())
