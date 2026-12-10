"""Runs INSIDE FreeCADCmd: import each STEP file with default preferences and dump what FreeCAD made (#148).

    FC_IN=<dir of .step files> FC_OUT=<result.json> FC_RUN=<nonce> freecadcmd scripts/receiving/freecad_step_import.py

FreeCADCmd passes no script arguments, hence the environment variables. Called by check_step_freecad.py.

FreeCADCmd exits 0 even when a script raises, so this script:
- carries the caller's run nonce;
- writes the dump atomically, with `"complete": true` as its last key;
- exits non-zero itself on any error outside a single file's import.

The caller deletes any earlier dump first, so a crashed run cannot pass on old
output. Nothing is changed in FreeCAD's preferences: they are read and recorded
only.
"""

import hashlib
import json
import math
import os
import sys
import traceback
from pathlib import Path

import FreeCAD
import Import
import Part


def prefs(path):
    return FreeCAD.ParamGet(path).GetContents() or []


def scrub(path: str) -> str:
    """Machine paths are not evidence: the environment prefix and home are named, not spelled out."""
    for root, name in ((sys.prefix, "<env>"), (os.path.expanduser("~"), "<home>")):
        if root and path.startswith(root.rstrip("/") + "/"):
            return name + path[len(root.rstrip("/")):]
    return path


def loaded_occt() -> list:
    """OpenCascade kernel libraries mapped into this process (Linux), with their SHA-256."""
    seen = {}
    try:
        for line in Path("/proc/self/maps").read_text().splitlines():
            path = line.split()[-1] if "/" in line else ""
            if "/libTKernel" in path or "/libTKDESTEP" in path or "/libTKSTEP" in path:
                seen[path] = None
    except OSError:
        return []
    out = []
    for path in sorted(seen):
        real = os.path.realpath(path)
        out.append({"path": scrub(real), "sha256": hashlib.sha256(Path(real).read_bytes()).hexdigest()})
    return out


def conda_meta(names) -> dict:
    """Build strings of installed conda packages, read from this environment's conda-meta (no network)."""
    meta = Path(sys.prefix) / "conda-meta"
    found = {}
    for p in sorted(meta.glob("*.json")) if meta.is_dir() else []:
        try:
            d = json.loads(p.read_text())
        except ValueError:
            continue
        if d.get("name") in names:
            found[d["name"]] = {"version": d.get("version"), "build": d.get("build"), "channel": d.get("channel"),
                                "sha256": d.get("sha256")}
    return found


def finite(v):
    return [x if math.isfinite(x) else None for x in v]


def dump(path: Path) -> dict:
    data = path.read_bytes()
    entry = {"file": path.name, "inputSha256": hashlib.sha256(data).hexdigest(), "inputBytes": len(data)}
    doc = FreeCAD.newDocument("receiving")
    try:
        Import.insert(str(path), doc.Name)
        doc.recompute()
        objects = []
        for o in doc.Objects:
            shape = getattr(o, "Shape", None)
            if o.TypeId.startswith("App::") and o.TypeId not in ("App::Part", "App::Link", "App::LinkGroup"):
                continue  # origin axes and planes
            row = {"name": o.Name, "label": o.Label, "typeId": o.TypeId,
                   "parents": [p.Label for p in o.InList],
                   "placement": {"base": list(o.Placement.Base), "rotationQ": list(o.Placement.Rotation.Q)}}
            if shape is not None and not shape.isNull():
                bb = shape.BoundBox
                row.update({"solids": len(shape.Solids), "valid": shape.isValid(),
                            "minMm": finite([bb.XMin, bb.YMin, bb.ZMin]), "maxMm": finite([bb.XMax, bb.YMax, bb.ZMax]),
                            "volumeMm3": shape.Volume if shape.Solids else 0.0,
                            "faces": len(shape.Faces),
                            # Distinct straight-edge lengths: one known edge gives the unit scale directly.
                            "edgeLengthsMm": sorted({round(e.Length, 6) for e in shape.Edges})})
            objects.append(row)
        entry["objects"] = objects
    except Exception as e:  # recorded, not raised: a refused file is a receiver finding
        entry["error"] = f"{type(e).__name__}: {e}"
    finally:
        FreeCAD.closeDocument(doc.Name)
    return entry


def main():
    src, out, run = Path(os.environ["FC_IN"]), Path(os.environ["FC_OUT"]), os.environ["FC_RUN"]
    user_cfg = FreeCAD.ConfigGet("UserConfigPath")
    result = {
        "run": run,
        "freecad": ".".join(FreeCAD.Version()[:3]),
        "freecadVersion": FreeCAD.Version(),
        "occt": Part.OCC_VERSION,
        "occtLibraries": loaded_occt(),
        "conda": conda_meta({"freecad", "occt", "python"}),
        "guiUp": bool(FreeCAD.GuiUp),
        "unitSchema": FreeCAD.Units.listSchemas(FreeCAD.Units.getSchema()) if hasattr(FreeCAD.Units, "getSchema") else None,
        "userConfig": {"path": scrub(user_cfg or ""), "exists": bool(user_cfg) and (Path(user_cfg) / "user.cfg").exists()},
        "importPreferences": {
            "Mod/Import": prefs("User parameter:BaseApp/Preferences/Mod/Import"),
            "Mod/Import/hSTEP": prefs("User parameter:BaseApp/Preferences/Mod/Import/hSTEP"),
            "Mod/Part/STEP": prefs("User parameter:BaseApp/Preferences/Mod/Part/STEP"),
        },
        "files": [dump(p) for p in sorted(src.glob("*.step"))],
    }
    result["complete"] = True
    tmp = out.with_name(out.name + ".partial")
    tmp.write_text(json.dumps(result, indent=1, default=str) + "\n", encoding="utf-8")
    os.replace(tmp, out)


try:
    main()
except BaseException:
    traceback.print_exc()
    os._exit(1)
