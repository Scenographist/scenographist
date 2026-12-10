"""Expected values and a blank run sheet for an IFC receiver (Bonsai) run (#148).

    python scripts/receiving/ifc_run_sheet.py <contracts dir> <scene.ifc> <out.md> [--json <out.json>]

NOT RECEIVER EVIDENCE. No IFC receiving application is run here. The run
sheet's receiver columns are left as unknowns, to be filled from an approved
Bonsai run.

What this computes:
- **Expectations, from the source scene** (`scene-snapshot.json`). Transforms
  are world-space; `parentId` only organises (docs/scene-foundation.md). The
  rotation is degrees about X, then Y, then Z, so R = Rz·Ry·Rx. It is mapped
  from scene Y-up metres to IFC Z-up metres as (x, -z, y).
- **File values, from IFC entities.** Each product's IfcLocalPlacement chain is
  composed here with plain 4×4 maths, and a rectangle extrusion's centre is
  carried through it. No geometry kernel is used, and nothing is taken from
  check_ifc.py, so this is a second derivation next to the kernel check in the
  dated IFC record.
"""

from __future__ import annotations

import hashlib
import json
import math
import sys
from pathlib import Path

import ifcopenshell

TOL = 1e-6


def rot(deg: dict) -> list[list[float]]:
    """R = Rz·Ry·Rx for degrees about X, then Y, then Z (column vectors)."""
    x, y, z = (math.radians(deg[k]) for k in "xyz")
    rx = [[1, 0, 0], [0, math.cos(x), -math.sin(x)], [0, math.sin(x), math.cos(x)]]
    ry = [[math.cos(y), 0, math.sin(y)], [0, 1, 0], [-math.sin(y), 0, math.cos(y)]]
    rz = [[math.cos(z), -math.sin(z), 0], [math.sin(z), math.cos(z), 0], [0, 0, 1]]
    return mul(rz, mul(ry, rx))


def mul(a, b):
    return [[sum(a[i][k] * b[k][j] for k in range(len(b))) for j in range(len(b[0]))] for i in range(len(a))]


def apply(m, v):
    return [sum(m[i][k] * v[k] for k in range(3)) for i in range(3)]


def zup(v):
    return [v[0], -v[2], v[1]]


CONTROL: str | None = None


def expected(o: dict) -> dict:
    r = rot(o.get("rotation") or {"x": 0, "y": 0, "z": 0})
    if CONTROL == "euler-xyz":  # the opposite order, Rx·Ry·Rz, must be refused for the rotated object
        d = o.get("rotation") or {"x": 0, "y": 0, "z": 0}
        r = mul(rot({"x": d["x"], "y": 0, "z": 0}), mul(rot({"x": 0, "y": d["y"], "z": 0}), rot({"x": 0, "y": 0, "z": d["z"]})))
    col = lambda j: [r[i][j] for i in range(3)]
    p = o["position"]
    if CONTROL == "centimetres":  # positions read as centimetres must be refused
        p = {k: v / 100 for k, v in p.items()}
    return {
        "worldCentre": zup([p["x"], p["y"], p["z"]]),
        # Scene local X (width) and local Y (up) after rotation, in IFC Z-up.
        "localX": zup(col(0)), "localUp": zup(col(1)),
        "size": o.get("size"),
    }


def axis2(a) -> list[list[float]]:
    """IfcAxis2Placement3D as a 4x4 matrix."""
    loc = list(a.Location.Coordinates) + [0.0] * (3 - len(a.Location.Coordinates))
    z = list(a.Axis.DirectionRatios) if a.Axis else [0.0, 0.0, 1.0]
    x = list(a.RefDirection.DirectionRatios) if a.RefDirection else [1.0, 0.0, 0.0]
    n = lambda v: [c / math.sqrt(sum(d * d for d in v)) for c in v]
    z = n(z)
    dot = sum(x[i] * z[i] for i in range(3))
    x = n([x[i] - dot * z[i] for i in range(3)])
    y = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]]
    return [[x[0], y[0], z[0], loc[0]], [x[1], y[1], z[1], loc[1]], [x[2], y[2], z[2], loc[2]], [0, 0, 0, 1]]


def world_of(placement) -> tuple[list[list[float]], list[str]]:
    chain, m = [], [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]]
    stack = []
    while placement is not None:
        stack.append(placement)
        chain.append(placement.PlacesObject[0].is_a() if placement.PlacesObject else "?")
        placement = placement.PlacementRelTo
    for pl in reversed(stack):
        m = mul(m, axis2(pl.RelativePlacement))
    return m, chain


def file_values(product) -> dict:
    m, chain = world_of(product.ObjectPlacement)
    out = {"placementChain": chain, "placementOrigin": [m[i][3] for i in range(3)],
           "axis": [m[i][2] for i in range(3)], "refDirection": [m[i][0] for i in range(3)]}
    rep = product.Representation.Representations[0] if product.Representation else None
    item = rep.Items[0] if rep else None
    if item is not None and item.is_a("IfcExtrudedAreaSolid") and item.SweptArea.is_a("IfcRectangleProfileDef"):
        area = item.SweptArea
        c2 = list(area.Position.Location.Coordinates) if area.Position else [0.0, 0.0]
        d = list(item.ExtrudedDirection.DirectionRatios)
        local = [c2[0] + d[0] * item.Depth / 2, c2[1] + d[1] * item.Depth / 2, d[2] * item.Depth / 2]
        pos = axis2(item.Position) if item.Position else [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]]
        w = mul(m, pos)
        out["worldCentre"] = [sum(w[i][k] * local[k] for k in range(3)) + w[i][3] for i in range(3)]
        out["extrusion"] = {"xDim": area.XDim, "yDim": area.YDim, "depth": item.Depth}
    return out


def close(a, b):
    return a is not None and b is not None and all(abs(x - y) <= TOL for x, y in zip(a, b))


def main() -> int:
    args = sys.argv[1:]
    json_out = None
    if "--json" in args:
        i = args.index("--json")
        json_out = Path(args[i + 1])
        del args[i:i + 2]
    if len(args) != 3:
        print(__doc__)
        return 2
    contracts, ifc_path, out = Path(args[0]), Path(args[1]), Path(args[2])
    scene_bytes = (contracts / "scene-snapshot.json").read_bytes()
    scene = json.loads(scene_bytes)
    f = ifcopenshell.open(str(ifc_path))
    gid = {}
    for p in f.by_type("IfcProduct"):
        for rel in p.IsDefinedBy or []:
            props = getattr(rel, "RelatingPropertyDefinition", None)
            for prop in getattr(props, "HasProperties", None) or []:
                if prop.Name == "ScenographistId" and prop.NominalValue is not None:
                    gid[prop.NominalValue.wrappedValue] = p
    units = sorted((u.UnitType, u.Prefix, u.Name) for a in f.by_type("IfcUnitAssignment") for u in a.Units if u.is_a("IfcSIUnit"))
    global CONTROL
    controls = {}
    for control in ("euler-xyz", "centimetres"):
        CONTROL = control
        flat = next(o for o in scene["objects"] if o["id"] == "flat")
        e, g = expected(flat), file_values(gid["flat"])
        refused = not (close(g["axis"], e["localUp"]) and close(g["refDirection"], e["localX"]) and close(g.get("worldCentre"), e["worldCentre"]))
        controls[control] = {"object": "flat", "refused": refused}
    CONTROL = None
    rows = []
    for o in scene["objects"]:
        p = gid.get(o["id"])
        row = {"id": o["id"], "kind": o["kind"], "sceneName": o["name"], "parentId": o.get("parentId"), "visible": o.get("visible", True),
               "inIfc": p is not None}
        if p is not None:
            row.update({"globalId": p.GlobalId, "ifcClass": p.is_a(), "ifcName": p.Name,
                        "expectedBonsaiLabel": f"{p.is_a()}/{p.Name}"})
            exp, got = expected(o), file_values(p)
            row["expected"], row["file"] = exp, got
            row["checks"] = {"axisIsLocalUp": close(got["axis"], exp["localUp"]),
                             "refDirectionIsLocalX": close(got["refDirection"], exp["localX"]),
                             "worldCentre": close(got.get("worldCentre"), exp["worldCentre"]) if "worldCentre" in got else "not a rectangle extrusion",
                             "placementRelativeToStorey": got["placementChain"][1:2] == ["IfcBuildingStorey"]}
        rows.append(row)
    result = {
        "evidence": "expectations and file values only; no IFC receiving application was run",
        "scene": {"id": scene["id"], "revision": scene["revision"], "sha256": hashlib.sha256(scene_bytes).hexdigest()},
        "ifc": {"file": ifc_path.name, "sha256": hashlib.sha256(ifc_path.read_bytes()).hexdigest(), "schema": f.schema},
        "parser": f"IfcOpenShell {ifcopenshell.version} (entities only, no geometry kernel)",
        "units": [list(u) for u in units],
        "objects": rows,
        "controls": controls,
    }
    if json_out:
        json_out.write_text(json.dumps(result, indent=1) + "\n", encoding="utf-8")
    out.write_text(render(result), encoding="utf-8")
    bad = [(r["id"], k) for r in rows for k, v in r.get("checks", {}).items() if v is False]
    for r in rows:
        print(r["id"], r.get("ifcClass"), repr(r.get("ifcName")), r.get("checks"))
    print("units", units)
    for k, v in controls.items():
        print(f"control {k}: {'refused' if v['refused'] else 'NOT REFUSED'}")
    if bad:
        print("FILE DIFFERS FROM THE SCENE:", bad)
    return 1 if bad or not all(v["refused"] for v in controls.values()) else 0


def fmt(v):
    return "(" + ", ".join(f"{x:.4f}" for x in v) + ")" if v else "n/a"


def render(r: dict) -> str:
    L = [f"# Bonsai run sheet: contract scene IFC (#148)", "",
         "**Blank until an approved Bonsai run fills the receiver columns. Not receiver evidence.**", "",
         f"- Scene `{r['scene']['id']}` revision {r['scene']['revision']}, `scene-snapshot.json` SHA-256 `{r['scene']['sha256']}`",
         f"- IFC `{r['ifc']['file']}` ({r['ifc']['schema']}), SHA-256 `{r['ifc']['sha256']}`",
         f"- File values: {r['parser']}. Units in the file: {', '.join(f'{t} {p or ''}{n}' for t, p, n in r['units'])}", "",
         "## Run conditions (fill in)", "",
         "| Field | Value |", "| --- | --- |",
         "| Date (UTC) | unknown |", "| Blender version and build | unknown (approved: bpy 5.3.1) |",
         "| Bonsai version, release URL and SHA-256 | unknown |", "| Headless or UI | unknown |",
         "| Import call and options | unknown (default options) |", "| Blender unit scale and length unit | unknown |", "",
         "## Objects", "",
         "| Scene id | IFC class / Name (GlobalId) | Expected label (assumes Bonsai's `IfcClass/Name` naming; a run must confirm) | Expected world centre (m, Z-up) | Expected local up / X | Received label | Received centre | Received axes | Present? |",
         "| --- | --- | --- | --- | --- | --- | --- | --- | --- |"]
    for o in r["objects"]:
        if not o["inIfc"]:
            reason = "hidden" if not o["visible"] else "not written"
            L.append(f"| `{o['id']}` | not in the IFC ({reason}) | must be absent | n/a | n/a | n/a | n/a | n/a | unknown (must be no) |")
            continue
        e = o["expected"]
        L.append(f"| `{o['id']}` | {o['ifcClass']} / {json.dumps(o['ifcName'], ensure_ascii=False)} (`{o['globalId']}`) | `{json.dumps(o['expectedBonsaiLabel'], ensure_ascii=False)[1:-1]}` | "
                 f"{fmt(e['worldCentre'])} | {fmt(e['localUp'])} / {fmt(e['localX'])} | unknown | unknown | unknown | unknown |")
    L += ["", "## Measurements only a Bonsai run can give", "",
          "- The object label Bonsai shows, especially for the chair name with a comma, quotes, `é` and a carriage return.",
          "- Whether the `(visual only)` proxies are distinguishable from authored boxes in Bonsai's class and property panels.",
          "- The world position and axes after import, including any false-origin or georeference offset Bonsai applies.",
          "- Bonsai's unit scale on import, and the length unit it shows.",
          "- That `hidden` is absent, and that the generated chair's own mesh is absent (only its 8-vertex box proxy may appear).",
          "- The `SourceParentId` property on `flat` (parent `deck`) in Bonsai's property panel, and the outliner nesting.", ""]
    return "\n".join(L)


if __name__ == "__main__":
    sys.exit(main())
