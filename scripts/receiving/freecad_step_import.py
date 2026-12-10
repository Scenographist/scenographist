"""Runs INSIDE FreeCADCmd: import each STEP file with default preferences and dump what FreeCAD made (#148).

    FC_IN=<dir of .step files> FC_OUT=<result.json> freecadcmd scripts/receiving/freecad_step_import.py

FreeCADCmd passes no script arguments, hence the environment variables. Called by check_step_freecad.py.
Nothing is changed in the user's FreeCAD preferences: they are read and recorded only.
"""

import json
import os
from pathlib import Path

import FreeCAD
import Import
import Part


def prefs(path):
    group = FreeCAD.ParamGet(path)
    return group.GetContents() or []


def dump(path: Path) -> dict:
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
                            "minMm": [bb.XMin, bb.YMin, bb.ZMin], "maxMm": [bb.XMax, bb.YMax, bb.ZMax],
                            "volumeMm3": shape.Volume if shape.Solids else 0.0,
                            "faces": len(shape.Faces)})
            objects.append(row)
        return {"file": path.name, "objects": objects}
    except Exception as e:  # recorded, not raised: a refused file is a receiver finding
        return {"file": path.name, "error": f"{type(e).__name__}: {e}"}
    finally:
        FreeCAD.closeDocument(doc.Name)


src, out = Path(os.environ["FC_IN"]), Path(os.environ["FC_OUT"])
result = {
    "freecad": ".".join(FreeCAD.Version()[:3]),
    "freecadVersion": FreeCAD.Version(),
    "occt": Part.OCC_VERSION,
    "unitSchema": FreeCAD.Units.listSchemas(FreeCAD.Units.getSchema()) if hasattr(FreeCAD.Units, "getSchema") else None,
    "importPreferences": {
        "Mod/Import": prefs("User parameter:BaseApp/Preferences/Mod/Import"),
        "Mod/Import/hSTEP": prefs("User parameter:BaseApp/Preferences/Mod/Import/hSTEP"),
        "Mod/Part/STEP": prefs("User parameter:BaseApp/Preferences/Mod/Part/STEP"),
    },
    "files": [dump(p) for p in sorted(src.glob("*.step"))],
}
out.write_text(json.dumps(result, indent=1, default=str) + "\n", encoding="utf-8")
