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

What must arrive is decided here, never by what arrived:

- EXPECTED_IMPORTS lists the imports of a run, one per tool version, source
  file and format. A missing, repeated or unlisted readback fails (#481). The
  record is still written, with the rows that did arrive, so a failed run
  keeps its partial diagnostics. A readback that parses but lacks a field the
  check needs is a "malformed readback" row, not a traceback.
- The scene document must be one whose mesh counts are pinned here
  (REFERENCE_MESHES); a run on any other scene fails as "unpinned scene",
  since its counts would follow that document alone.
- A glTF row must hold exactly one mesh per expected id: every drawn object
  for scene.glb, every collider (shared/lens/games/collision.ts) for
  collision.glb; nine and five for the reference scene. Ids are counted
  before any lookup is built, so a repeated id cannot hide behind the last
  mesh that carries it (#482). The properties are specific to each file:
  id for visible meshes and objectId for colliders. The imported boxes must
  retain twelve faces and the collider wedges eight faces.
- A DXF row must hold exactly one mesh per provenance layer and a USD row no
  layout mesh beyond the drawn objects; a repeated or extra one fails.
- A ramp's collider must be the six corners of the writer's wedge
  (worker/services/export/collision.ts): no height at local -Z, full height at
  local +Z, taken through the object's rotation and position like any corner.
"""

from __future__ import annotations

import collections
import datetime as dt
import json
import math
import sys
from pathlib import Path

TOL = 0.001  # metres

# The imports of one run (scripts/receiving/run.sh): tool, version, source
# file, format. Ubuntu 24.04's Blender 4.0.2 has no USD importer and the bpy
# 5.3.1 build has no bundled DXF importer, so each format has its named row.
EXPECTED_IMPORTS: tuple[tuple[str, str, str, str], ...] = (
    ("Blender", "4.0.2", "scene.glb", "gltf"),
    ("Blender", "4.0.2", "collision.glb", "gltf"),
    ("Blender", "4.0.2", "layout.dxf", "dxf"),
    ("Blender", "5.3.1", "scene.glb", "gltf"),
    ("Blender", "5.3.1", "collision.glb", "gltf"),
    ("Blender", "5.3.1", "scene.usda", "usd"),
)

# Kinds with no collider, as shared/lens/games/collision.ts decides (a world
# is left out by worker/services/export/collision.ts as well).
NON_SOLID = frozenset(("world", "opening", "figure", "camera", "fixture", "lighting_position", "seating_block", "rigging_point", "cable", "standing_area"))

# The reference scene's mesh counts per GLB, pinned: if the scene document or
# the rule above drifts, the row fails instead of quietly expecting less. The
# pin is keyed by scene id, so main() refuses a scene that has none ("unpinned
# scene"): run.sh always checks the reference scene. check() itself still takes
# any scene (the rotated-ramp test fixture), with counts from that document.
REFERENCE_MESHES = {"validation-reference": {"scene.glb": 9, "collision.glb": 5}}

# The writer's unit wedge (worker/services/export/collision.ts, W): the box's
# corners without the two at full height on local -Z. x is width, y is height,
# z is depth.
WEDGE = tuple((x, y, z) for x in (-0.5, 0.5) for y in (-0.5, 0.5) for z in (-0.5, 0.5) if not (y > 0 and z < 0))
BOX = tuple((x, y, z) for x in (-0.5, 0.5) for y in (-0.5, 0.5) for z in (-0.5, 0.5))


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


def placed(o: dict, unit) -> list[tuple[float, float, float]]:
    """Unit-shape vertices in the object's local frame, taken to Blender's world space."""
    s, p, r = o["size"], o["position"], o["rotation"]
    m = rot(r["x"], r["y"], r["z"])
    if CONTROL == "euler-xyz":  # the opposite Euler order
        m = rot_xyz(r["x"], r["y"], r["z"])
    out = []
    for ux, uy, uz in unit:
        local = (ux * s["width"], uy * s["height"], uz * s["depth"])
        w = [sum(m[i][k] * local[k] for k in range(3)) for i in range(3)]
        x, y, z = w[0] + p["x"], w[1] + p["y"], w[2] + p["z"]
        if CONTROL == "centimetres":  # a lost unit conversion
            x, y, z = x * 100, y * 100, z * 100
        out.append((x, y, z) if CONTROL == "y-up" else (x, -z, y))  # scene Y-up -> Blender Z-up
    return out


def corners(o: dict) -> list[tuple[float, float, float]]:
    return placed(o, BOX)


def wedge_corners(o: dict, reverse: bool = False) -> list[tuple[float, float, float]]:
    """A ramp collider's six corners; reverse gives the wrong wedge, rising along local -Z."""
    return placed(o, [(x, y, -z) for x, y, z in WEDGE] if reverse else WEDGE)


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


def finite(err: float) -> float | None:
    """A distance for the record; None when there was nothing to measure (JSON has no infinity)."""
    return None if math.isinf(err) else round(err, 6)


def drawn(scene: dict) -> list[dict]:
    # The layout writers draw visible objects except parts and worlds.
    return [o for o in scene["objects"] if o.get("visible", True) and o["kind"] not in ("part", "world")]


def solid(scene: dict) -> list[dict]:
    # One collider per visible solid object (shared/lens/games/collision.ts).
    return [o for o in scene["objects"] if o.get("visible", True) and o["kind"] not in NON_SOLID]


def identity(scene: dict, src: str, expected: list[dict], meshes: list[dict], problems: list[str]) -> dict[str, list[dict]]:
    """Count the ids a GLB readback carries against the expected ones, then group the meshes by id."""
    collision = src.startswith("collision")
    one, many = ("collider", "collision meshes") if collision else ("visible mesh", "visible meshes")
    pinned = REFERENCE_MESHES.get(scene["id"], {}).get(src)
    if pinned is not None and len(expected) != pinned:
        problems.append(f"expectation drift: the reference scene gives {len(expected)} {many} for {src}, pinned at {pinned}")
    if len(meshes) != len(expected):
        problems.append(f"mesh count: {src} has {len(meshes)} {many}, expected {len(expected)}")
    key, other = ("objectId", "id") if collision else ("id", "objectId")
    groups: dict[str, list[dict]] = {}
    for m in meshes:
        properties = m["properties"]
        value = properties.get(key)
        if not isinstance(value, str) or not value.strip():
            continue
        if other in properties and properties[other] != value:
            problems.append(f"conflicting ids: {m['name']} in {src} has {key}={value!r} and {other}={properties[other]!r}")
        groups.setdefault(value, []).append(m)
    missing = len(meshes) - sum(map(len, groups.values()))
    if missing:
        problems.append(f"no id: {missing} of the {many} in {src} lack a valid {key} property")
    want = [o["id"] for o in expected]
    for i in want:
        count = len(groups.get(i, []))
        if count == 0:
            problems.append(f"missing {one}: {i} has no mesh in {src}")
        elif count > 1:
            problems.append(f"duplicate {'collision' if collision else 'visible'} id: {i} is on {count} meshes in {src}")
    for i in sorted(set(groups) - set(want)):
        problems.append(f"unexpected {one}: {i} is not expected in {src}")
    return groups


def wedge_error(o: dict, got: list) -> tuple[float, str | None]:
    """Distance of a ramp collider from the writer's wedge, and what is wrong with it."""
    err = matches(wedge_corners(o), got)
    if len(got) == 6 and err <= TOL:
        return err, None
    if len(got) == 6 and matches(wedge_corners(o, reverse=True), got) <= TOL:
        return err, f"reversed ramp: {o['id']} rises along local -Z, the scene's ramp rises along local +Z"
    if len(got) != 6:
        return err, f"ramp shape: {o['id']} has {len(got)} vertices, a wedge has 6"
    return err, None


def check(scene: dict, rb: dict) -> dict:
    objs = drawn(scene)
    meshes = [o for o in rb["objects"] if o["type"] == "MESH"]
    fmt, src = rb["importer"]["format"], rb["source"]
    findings: list[dict] = []
    geometry = []
    problems: list[str] = []
    collision = src.startswith("collision")
    by_id: dict[str, list[dict]] = {}
    if fmt == "gltf":
        objs = solid(scene) if collision else objs
        by_id = identity(scene, src, objs, meshes, problems)
        identity_ok = not problems

    def note(item: str, ok: bool | None, detail: str):
        findings.append({"item": item, "result": "kept" if ok else ("lost" if ok is False else "n/a"), "detail": detail})

    if fmt == "dxf":
        # The DXF importer merges 3DFACEs per layer: identity is per layer, not per object.
        # Meshes are counted per layer before any lookup: a repeated layer cannot hide
        # behind its last mesh, and a layer the writer does not make is not ignored.
        layers: dict[str, list[dict]] = {}
        for o in meshes:
            layers.setdefault(o["name"].split("_mesh")[0], []).append(o)
        wanted = (("EXACT", "exact"), ("VISUAL_ONLY", "visual only"))
        for layer in sorted(set(layers) - {w[0] for w in wanted}):
            problems.append(f"unexpected layer: {layer} is not expected in {src}")
        for layer, prov in wanted:
            want = [c for o in objs if o.get("provenance") == prov for c in corners(o)]
            found = layers.get(layer, [])
            if len(found) > 1:
                problems.append(f"duplicate layer: {layer} is on {len(found)} meshes in {src}")
            # Only a layer that arrived exactly once is measured.
            got = [tuple(v) for v in found[0]["vertices"]] if len(found) == 1 else []
            err = matches(want, got)
            geometry.append({"object": f"layer {layer}", "maxError_m": finite(err), "ok": err <= TOL})
            if not found:
                problems.append(f"missing layer: {layer} has no mesh in {src}")
            elif len(found) == 1 and err > TOL:
                problems.append(f"geometry mismatch: layer {layer} in {src} is {err:.6f} m from the scene (tolerance {TOL} m)")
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
            layout = collections.Counter(o["name"].split(".")[0] for o in meshes if o["parent"] == "Layout")
            for base in sorted(b for b, n in layout.items() if n > 1):
                problems.append(f"duplicate layout prim: {base} is on {layout[base]} meshes in {src}")
            prims = {o["id"].replace("-", "_") for o in objs}
            for base in sorted(b for b in layout if b not in prims):
                problems.append(f"unexpected layout mesh: {base} is not a drawn object in {src}")
            match = lambda o: names.get(o["id"].replace("-", "_"))
        else:
            # Only an id that arrived exactly once names a mesh; the count check above reported the rest.
            match = lambda o: by_id[o["id"]][0] if len(by_id.get(o["id"], [])) == 1 else None
        for o in objs:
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
                    geometry.append({"object": f"{o['id']} ({kind.lower()} position)", "maxError_m": finite(err), "ok": err <= TOL})
                    if err > TOL:
                        problems.append(f"geometry mismatch: {o['id']} ({kind.lower()} position) in {src} is {err:.6f} m from the scene (tolerance {TOL} m)")
                    continue
            if m is None:
                geometry.append({"object": o["id"], "maxError_m": None, "ok": False})
                if fmt == "usd":  # a glTF row's missing or repeated id is already named by the count check
                    problems.append(f"missing layout object: {o['id']} has no mesh, light or camera in {src}")
                continue
            got = [tuple(v) for v in m["vertices"]]
            wedge = collision and o["kind"] == "ramp"
            if wedge:
                # The scene decides that this collider is a wedge, and which six corners it has.
                err, wrong = wedge_error(o, got)
                ok = wrong is None and err <= TOL
            else:
                err, wrong = matches(corners(o), got), None
                ok = err <= TOL
            if not ok:
                problems.append(wrong or f"geometry mismatch: {o['id']} in {src} is {err:.6f} m from the scene (tolerance {TOL} m)")
            if fmt == "gltf":
                expected_faces = 8 if wedge else 12
                faces = m.get("faces")
                if type(faces) is not int or faces != expected_faces:
                    ok = False
                    problems.append(f"face count: {o['id']} in {src} has {faces!r} faces, expected {expected_faces}")
            geometry.append({"object": o["id"], "maxError_m": finite(err), "ok": ok})
        if fmt == "gltf":
            ids = {k for k in by_id if k}
            key = "objectId" if collision else "id"
            note("object ids", identity_ok, f"{len(ids)} ids arrive as custom properties from node extras ({key})")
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

    geometry_ok = bool(geometry) and all(g["ok"] for g in geometry) and not problems
    row = {"synthetic": rb["synthetic"]} if "synthetic" in rb else {}
    return row | {
        "tool": rb["tool"],
        "version": rb["version"],
        "build": rb["build"],
        "file": src,
        "format": fmt,
        "importerOptions": rb["importer"]["options"],
        "units": rb["units"],
        "geometry": "ok" if geometry_ok else "mismatch",
        "geometryChecks": geometry,
        "problems": problems,
        "semantics": findings,
    }


def key_of(rb: dict) -> tuple[str, str, str, str]:
    return (rb["tool"], rb["version"], rb["source"], rb["importer"]["format"])


def safe_check(scene: dict, rb: dict, name: str = "readback") -> dict:
    """check(), with a readback that lacks what the check needs turned into a failed row.

    blender_readback.py writes every key in one dump, so this is a file that was
    altered or written by something else; the run still gets its record."""
    try:
        return check(scene, rb)
    except (KeyError, TypeError, ValueError, AttributeError, IndexError) as e:
        tool, version, src, fmt = key_of(rb)
        row = {"synthetic": rb["synthetic"]} if "synthetic" in rb else {}
        return row | {
            "tool": tool, "version": version, "build": rb.get("build"), "file": src, "format": fmt,
            "importerOptions": rb["importer"].get("options"), "units": rb.get("units"),
            "geometry": "mismatch", "geometryChecks": [],
            "problems": [f"malformed readback: {name} could not be checked ({type(e).__name__}: {e})"],
            "semantics": [],
        }


def label(key) -> str:
    tool, version, source, fmt = key
    return f"{tool} {version} {fmt} {source}"


def inventory(readbacks: list[dict]) -> dict:
    """The readbacks that arrived against EXPECTED_IMPORTS: each exactly once, nothing else."""
    seen = collections.Counter(key_of(rb) for rb in readbacks)
    problems = [f"missing import: {label(k)} has no readback" for k in EXPECTED_IMPORTS if seen[k] == 0]
    problems += [f"duplicate import: {label(k)} has {seen[k]} readbacks" for k in EXPECTED_IMPORTS if seen[k] > 1]
    problems += [f"unexpected import: {label(k)} is not in the expected list" for k in sorted(seen) if k not in EXPECTED_IMPORTS]
    return {
        "expected": [dict(zip(("tool", "version", "file", "format"), k)) for k in EXPECTED_IMPORTS],
        "received": len(readbacks),
        "problems": problems,
    }


def main() -> int:
    global CONTROL
    args = [a for a in sys.argv[1:] if a != "--self-test"]
    if len(args) < 2:
        print(__doc__)
        return 2
    scene = json.loads(Path(args[0]).read_text(encoding="utf-8"))
    readbacks, names, unreadable = [], [], []
    for p in args[2:]:
        # A readback an importer never wrote, or left half-written, is a finding, not a crash:
        # the record below still holds every row that did arrive.
        try:
            rb = json.loads(Path(p).read_text(encoding="utf-8"))
            if not all(isinstance(v, str) for v in key_of(rb)) or not isinstance(rb["objects"], list):
                raise TypeError("tool, version, source and format must be text, objects a list")
            readbacks.append(rb)
            names.append(Path(p).name)
        except (OSError, ValueError, KeyError, TypeError) as e:
            unreadable.append(f"unreadable readback: {Path(p).name} ({type(e).__name__})")
    controls = {}
    if "--self-test" in sys.argv:
        for control in ("euler-xyz", "centimetres", "y-up"):
            CONTROL = control
            # Caught means a vertex comparison failed; a count or inventory problem does not count.
            caught = [any(not g["ok"] for g in safe_check(scene, rb)["geometryChecks"]) for rb in readbacks]
            controls[control] = bool(caught) and all(caught)
            print(f"negative control {control}: {'rejected by every row' if controls[control] else 'NOT REJECTED by some row'}")
        CONTROL = None
    rows = [safe_check(scene, rb, name) for rb, name in zip(readbacks, names)]
    imports = inventory(readbacks)
    imports["problems"] += unreadable
    if scene["id"] not in REFERENCE_MESHES:
        imports["problems"].append(f"unpinned scene: {scene['id']} has no pinned mesh counts; this run checks {', '.join(sorted(REFERENCE_MESHES))}")
    bad = len(imports["problems"]) + sum(r["geometry"] != "ok" for r in rows) + sum(not v for v in controls.values())
    record = {
        "date": dt.date.today().isoformat(),
        "scene": {"id": scene["id"], "revision": scene["revision"], "objects": len(drawn(scene))},
        "tolerance_m": TOL,
        "result": "failed" if bad else "passed",
        "imports": imports,
        "negativeControls": controls,
        "rows": rows,
    }
    Path(args[1]).write_text(json.dumps(record, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    for r in rows:
        worst = max((g["maxError_m"] for g in r["geometryChecks"] if g["maxError_m"] is not None), default=None)
        print(f"{r['tool']} {r['version']} {r['format']:5} {r['file']:14} geometry {r['geometry']} (worst {worst} m, {len(r['geometryChecks'])} checks)")
        for problem in r["problems"]:
            print(f"    FAIL  {problem}")
        for s in r["semantics"]:
            print(f"    {s['result']:5} {s['item']}: {s['detail']}")
    for problem in imports["problems"]:
        print(f"FAIL  {problem}")
    print(f"imports: {imports['received']} readbacks for {len(EXPECTED_IMPORTS)} expected; record {record['result']}")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
