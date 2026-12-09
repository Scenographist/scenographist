"""Compare Blender readbacks with the source scene and write a dated record (#148).

    python scripts/receiving/check_blender.py <scene-snapshot.json> <record.json> <readback.json>...

Each readback comes from blender_readback.py. The expected geometry is
computed here from the source scene document (scene-snapshot.json, the API
Scene representation the package was written from), not from any writer:
an object's eight box corners are its size, turned by its rotation (degrees
about X, then Y, then Z, as docs/scene-foundation.md defines) and moved to its position, then mapped from the
scene's Y-up metres to Blender's Z-up metres as (x, -z, y). A vertex check
therefore covers position, size, rotation, axis and unit together.

Besides geometry, the record states what each import kept or lost: object
identity, names, materials, provenance, cameras, lights and asset references.
"File parsed" is never a pass on its own (#148 acceptance): a format row is
"geometry ok" only when every drawn object's vertices match within 1 mm.
"""

from __future__ import annotations

import datetime as dt
import json
import math
import sys
from pathlib import Path

TOL = 0.001  # metres


def rot(deg_x: float, deg_y: float, deg_z: float):
    """The scene's rotation: degrees about X, then Y, then Z (docs/scene-foundation.md),
    three.js Euler order "ZYX", so R = Rz · Ry · Rx."""
    a, b, c = (math.radians(v) for v in (deg_x, deg_y, deg_z))
    rx = [[1, 0, 0], [0, math.cos(a), -math.sin(a)], [0, math.sin(a), math.cos(a)]]
    ry = [[math.cos(b), 0, math.sin(b)], [0, 1, 0], [-math.sin(b), 0, math.cos(b)]]
    rz = [[math.cos(c), -math.sin(c), 0], [math.sin(c), math.cos(c), 0], [0, 0, 1]]

    def mul(p, q):
        return [[sum(p[i][k] * q[k][j] for k in range(3)) for j in range(3)] for i in range(3)]

    return mul(mul(rz, ry), rx)


# Negative controls (--self-test): each corrupts the expectation the way a
# writer or importer could go wrong; the readback must then fail to match.
CONTROL: str | None = None


def corners(o: dict) -> list[tuple[float, float, float]]:
    s, p, r = o["size"], o["position"], o["rotation"]
    m = rot(r["x"], r["y"], r["z"])
    if CONTROL == "euler-xyz":  # the opposite Euler order
        m = rot_xyz(r["x"], r["y"], r["z"])
    out = []
    for sx in (-1, 1):
        for sy in (-1, 1):
            for sz in (-1, 1):
                local = (sx * s["width"] / 2, sy * s["height"] / 2, sz * s["depth"] / 2)
                w = [sum(m[i][k] * local[k] for k in range(3)) for i in range(3)]
                x, y, z = w[0] + p["x"], w[1] + p["y"], w[2] + p["z"]
                if CONTROL == "centimetres":  # a lost unit conversion
                    x, y, z = x * 100, y * 100, z * 100
                out.append((x, y, z) if CONTROL == "y-up" else (x, -z, y))  # scene Y-up -> Blender Z-up
    return out


def rot_xyz(deg_x: float, deg_y: float, deg_z: float):
    """R = Rx · Ry · Rz: used only by the euler-xyz negative control."""
    a, b, c = (math.radians(v) for v in (deg_x, deg_y, deg_z))
    rx = [[1, 0, 0], [0, math.cos(a), -math.sin(a)], [0, math.sin(a), math.cos(a)]]
    ry = [[math.cos(b), 0, math.sin(b)], [0, 1, 0], [-math.sin(b), 0, math.cos(b)]]
    rz = [[math.cos(c), -math.sin(c), 0], [math.sin(c), math.cos(c), 0], [0, 0, 1]]
    mul = lambda p, q: [[sum(p[i][k] * q[k][j] for k in range(3)) for j in range(3)] for i in range(3)]
    return mul(mul(rx, ry), rz)


def matches(expected, got) -> float:
    """Largest distance from an expected corner to its nearest read-back vertex (and back)."""
    if not got:
        return math.inf
    d1 = max(min(math.dist(e, g) for g in got) for e in expected)
    d2 = max(min(math.dist(g, e) for e in expected) for g in got)
    return max(d1, d2)


def drawn(scene: dict) -> list[dict]:
    # The layout writers draw visible objects except parts and worlds.
    return [o for o in scene["objects"] if o.get("visible", True) and o["kind"] not in ("part", "world")]


def check(scene: dict, rb: dict) -> dict:
    objs = drawn(scene)
    meshes = [o for o in rb["objects"] if o["type"] == "MESH"]
    by_prop = {o["properties"].get("id") or o["properties"].get("objectId"): o for o in meshes if o["properties"]}
    fmt, src = rb["importer"]["format"], rb["source"]
    findings: list[dict] = []
    geometry = []

    def note(item: str, ok: bool | None, detail: str):
        findings.append({"item": item, "result": "kept" if ok else ("lost" if ok is False else "n/a"), "detail": detail})

    if fmt == "dxf":
        # The DXF importer merges 3DFACEs per layer: identity is per layer, not per object.
        layers = {o["name"].split("_mesh")[0]: o for o in meshes}
        for layer, prov in (("EXACT", "exact"), ("VISUAL_ONLY", "visual only")):
            want = [c for o in objs if o.get("provenance") == prov for c in corners(o)]
            got = [tuple(v) for v in layers.get(layer, {}).get("vertices", [])]
            err = matches(want, got)
            geometry.append({"object": f"layer {layer}", "maxError_m": round(err, 6), "ok": err <= TOL})
        note("per-object identity", False, "Blender merges each DXF layer's 3DFACEs into one mesh; object ids and names are not recoverable")
        note("provenance", "EXACT" in layers and "VISUAL_ONLY" in layers, f"layers read back: {sorted(layers)}")
        note("materials", None, "DXF carries none")
    else:
        names = {}
        if fmt == "usd":
            # The USD importer does not bring custom attributes across; match by prim name.
            for o in meshes:
                base = o["name"].split(".")[0]
                if o["parent"] == "Layout":
                    names[base] = o
            match = lambda o: names.get(o["id"].replace("-", "_"))
        else:
            match = lambda o: by_prop.get(o["id"])
        collision = src.startswith("collision")
        for o in objs:
            if collision and not any(m["properties"].get("objectId") == o["id"] for m in meshes):
                continue  # objects with no collider (fixtures, cameras, bars)
            m = match(o)
            if m is None and fmt == "usd":
                # Fixtures and cameras live in their own layers as lights and cameras.
                kind = {"fixture": "LIGHT", "camera": "CAMERA"}.get(o["kind"])
                name = o["id"] if kind == "LIGHT" else o["name"].replace(" ", "_")
                hit = next((x for x in rb["objects"] if x["type"] == kind and x["name"] == name), None)
                if hit:
                    t = [hit["matrixWorld"][i][3] for i in range(3)]
                    p = o["position"]
                    err = math.dist(t, (p["x"], -p["z"], p["y"]))
                    geometry.append({"object": f"{o['id']} ({kind.lower()} position)", "maxError_m": round(err, 6), "ok": err <= TOL})
                    continue
            if m is None:
                geometry.append({"object": o["id"], "maxError_m": None, "ok": False})
                continue
            got = [tuple(v) for v in m["vertices"]]
            if collision and m["properties"].get("shape") == "wedge":
                # A wedge has six of the box's eight corners.
                err = max(min(math.dist(g, e) for e in corners(o)) for g in got)
                ok = err <= TOL and len(got) == 6
            else:
                err = matches(corners(o), got)
                ok = err <= TOL
            geometry.append({"object": o["id"], "maxError_m": round(err, 6), "ok": ok})
        if fmt == "gltf":
            ids = {k for k in by_prop if k}
            want = {g["object"] for g in geometry}
            note("object ids", want <= ids, f"{len(ids)} ids arrive as custom properties from node extras (id/objectId)")
            source_names = {o["name"] for o in objs}
            renamed = sorted(m["name"] for m in meshes if m["name"] not in source_names and not collision)
            note("object names", not renamed, f"duplicate source names renamed by Blender: {renamed}; the id property still tells them apart" if renamed else "names kept")
            mats = {m for o in meshes for m in o["materials"]}
            if collision:
                note("materials", None, "collision meshes carry none by design")
            else:
                note("materials", bool(mats), f"material slots: {sorted(mats)}")
            prov = {o["properties"].get("provenance") for o in meshes if o["properties"].get("provenance")}
            if not collision:
                note("provenance", prov == {"exact", "visual only"}, f"provenance properties: {sorted(p for p in prov if p)}")
                assets = sorted(o["properties"]["asset"] for o in meshes if "asset" in o["properties"])
                note("asset references", bool(assets), f"generated objects stay proxy boxes; source mesh named in the asset property: {assets}")
        if fmt == "usd":
            note("object ids", True, "prim names are the object ids (with - as _); scenographist:* attributes are not imported")
            cams = [o["name"] for o in rb["objects"] if o["type"] == "CAMERA"]
            lights = [o["name"] for o in rb["objects"] if o["type"] == "LIGHT"]
            note("cameras", bool(cams), f"camera objects: {cams}")
            note("lights", bool(lights), f"light objects: {lights}")
            note("materials", False, "layout carries displayColor only; no material slots imported")
            empties = [o["name"] for o in rb["objects"] if o["type"] == "EMPTY" and o["parent"] == "Assets"]
            note("asset references", False, f"asset prims import as empties {empties}: the source GLB path is a custom attribute, not a USD reference")
            renamed = [o["name"] for o in meshes if "." in o["name"]]
            note("object names", not renamed, f"name clash with the Assets empties renamed layout meshes: {renamed}" if renamed else "unique names kept")

    geometry_ok = bool(geometry) and all(g["ok"] for g in geometry)
    return {
        "tool": rb["tool"],
        "version": rb["version"],
        "build": rb["build"],
        "file": src,
        "format": fmt,
        "importerOptions": rb["importer"]["options"],
        "units": rb["units"],
        "geometry": "ok" if geometry_ok else "mismatch",
        "geometryChecks": geometry,
        "semantics": findings,
    }


def main() -> int:
    global CONTROL
    args = [a for a in sys.argv[1:] if a != "--self-test"]
    if len(args) < 3:
        print(__doc__)
        return 2
    scene = json.loads(Path(args[0]).read_text(encoding="utf-8"))
    readbacks = [json.loads(Path(p).read_text(encoding="utf-8")) for p in args[2:]]
    controls = {}
    if "--self-test" in sys.argv:
        for control in ("euler-xyz", "centimetres", "y-up"):
            CONTROL = control
            caught = [check(scene, rb)["geometry"] == "mismatch" for rb in readbacks]
            controls[control] = all(caught)
            print(f"negative control {control}: {'rejected by every row' if all(caught) else 'NOT REJECTED by some row'}")
        CONTROL = None
    rows = [check(scene, rb) for rb in readbacks]
    record = {
        "date": dt.date.today().isoformat(),
        "scene": {"id": scene["id"], "revision": scene["revision"], "objects": len(drawn(scene))},
        "tolerance_m": TOL,
        "negativeControls": controls,
        "rows": rows,
    }
    Path(args[1]).write_text(json.dumps(record, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    bad = 0
    for r in rows:
        worst = max((g["maxError_m"] for g in r["geometryChecks"] if g["maxError_m"] is not None), default=None)
        print(f"{r['tool']} {r['version']} {r['format']:5} {r['file']:14} geometry {r['geometry']} (worst {worst} m, {len(r['geometryChecks'])} checks)")
        for s in r["semantics"]:
            print(f"    {s['result']:5} {s['item']}: {s['detail']}")
        bad += r["geometry"] != "ok"
    bad += sum(not v for v in controls.values())
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
