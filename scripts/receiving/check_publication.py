"""Independent readback of a #145 frozen-take publication drop.

    python scripts/receiving/check_publication.py <drop dir> <fixture.json> <out.json>
        [--frame y-up-right|z-up-right] [--returned readback.json]
        [--expect frozen|live] [--negative] [--self-test]

<drop dir> is what scripts/receiving/publication-fixture.ts writes. Expected
values come from the fixture's frozen take, computed here with no
Scenographist code: drawn objects, XYZ-degree rotation (R = Rz Ry Rx), extents
as scale, and the palette (sRGB to linear for colours). What came back is read
from engine/scene.glb with pygltflib (the parser pinned in
scripts/export-validate-requirements.txt). For a named-editor run, pass
--returned with the editor's own readback, in the frame given by --frame
(a hand-off-*.json from the drop is also accepted, to check the mock
receiver's plan):

    [{"id": "obj_chair", "location": [x, y, z],
      "rotation_matrix": [[...], [...], [...]]  or  "rotation_euler_xyz_deg": [x, y, z],
      "scale": [x, y, z], "material": "mat_oak" or "Oak veneer",
      "proxy": true|false (optional)}]

It also checks the drop's integrity: the manifest's canonical digest and
publication id, and every file's size and SHA-256.

<out.json> lists, per object, the expected and returned id, transform and
material, and every discrepancy. The exit code is 0 when nothing is
discrepant. With --negative (a control, such as --expect live, which builds
expectations from the scene as edited after the freeze), it is 0 only when
discrepancies are found. --self-test also checks that swapped materials, a
2 mm move, a 0.1 degree turn, a missing node and a flipped byte are caught.
"""

from __future__ import annotations

import argparse
import copy
import hashlib
import json
import math
import re
import sys
from pathlib import Path

import pygltflib

TOL_LOCATION = 1e-3  # metres
TOL_ANGLE_DEG = 0.01
TOL_SCALE = 1e-4
TOL_COLOUR = 1e-6


# ------------------------------------------------------------ integrity

def js_number(v: float | int) -> str:
    """ECMAScript Number::toString, so the digest matches JSON.stringify."""
    if isinstance(v, bool):
        raise TypeError("bool is not a number")
    if isinstance(v, int):
        return str(v)
    if v == 0:
        return "0"
    if not math.isfinite(v):
        raise ValueError("non-finite number")
    sign = "-" if v < 0 else ""
    text = repr(abs(v))  # shortest round-trip digits, as ECMAScript uses
    if "e" in text:
        mant, _, exp = text.partition("e")
        whole, _, frac = mant.partition(".")
        digits = (whole + frac).rstrip("0") or "0"
        n = int(exp) + len(whole)
    else:
        whole, _, frac = text.partition(".")
        frac = "" if frac == "0" else frac
        if whole != "0":
            digits, n = (whole + frac).rstrip("0"), len(whole)
        else:
            stripped = frac.lstrip("0")
            digits, n = stripped.rstrip("0"), -(len(frac) - len(stripped))
    k = len(digits)
    if k <= n <= 21:
        return sign + digits + "0" * (n - k)
    if 0 < n <= 21:
        return sign + digits[:n] + "." + digits[n:]
    if -6 < n <= 0:
        return sign + "0." + "0" * (-n) + digits
    e = n - 1
    mant = digits[0] + ("." + digits[1:] if k > 1 else "")
    return f"{sign}{mant}e{'+' if e >= 0 else '-'}{abs(e)}"


def canonical(value) -> str:
    if value is None or isinstance(value, bool):
        return json.dumps(value)
    if isinstance(value, (int, float)):
        return js_number(value)
    if isinstance(value, str):
        return json.dumps(value, ensure_ascii=False)
    if isinstance(value, list):
        return "[" + ",".join(canonical(v) for v in value) + "]"
    keys = sorted(value.keys())
    return "{" + ",".join(json.dumps(k, ensure_ascii=False) + ":" + canonical(value[k]) for k in keys) + "}"


def integrity(drop: Path) -> tuple[dict, list[str]]:
    pub = json.loads((drop / "publication.json").read_text())
    problems: list[str] = []
    digest = hashlib.sha256(canonical(pub["manifest"]).encode()).hexdigest()
    if digest != pub["digest"]:
        problems.append(f"manifest hashes to {digest}, not the stated digest {pub['digest']}")
    if pub["publicationId"] != "pub_" + digest[:24]:
        problems.append(f"publication id {pub['publicationId']} is not derived from the digest")
    listed = {f["path"] for f in pub["manifest"]["files"]}
    on_disk = {p.relative_to(drop / "files").as_posix() for p in (drop / "files").rglob("*") if p.is_file()}
    for path in sorted(on_disk - listed):
        problems.append(f"files/{path} is delivered but not listed")
    for f in pub["manifest"]["files"]:
        p = drop / "files" / f["path"]
        if not p.exists():
            problems.append(f"files/{f['path']} is listed but missing")
            continue
        data = p.read_bytes()
        if len(data) != f["bytes"] or hashlib.sha256(data).hexdigest() != f["sha256"]:
            problems.append(f"files/{f['path']} does not match its listed size and SHA-256")
    return pub, problems


# ------------------------------------------------------------ expected

def rot_xyz(deg: dict) -> list[list[float]]:
    x, y, z = (math.radians(deg[k]) for k in ("x", "y", "z"))
    rx = [[1, 0, 0], [0, math.cos(x), -math.sin(x)], [0, math.sin(x), math.cos(x)]]
    ry = [[math.cos(y), 0, math.sin(y)], [0, 1, 0], [-math.sin(y), 0, math.cos(y)]]
    rz = [[math.cos(z), -math.sin(z), 0], [math.sin(z), math.cos(z), 0], [0, 0, 1]]
    return matmul(rz, matmul(ry, rx))


def matmul(a, b):
    return [[sum(a[i][k] * b[k][j] for k in range(3)) for j in range(3)] for i in range(3)]


def transpose(a):
    return [[a[j][i] for j in range(3)] for i in range(3)]


C = [[1, 0, 0], [0, 0, -1], [0, 1, 0]]  # Y up to Z up: (x, y, z) -> (x, -z, y)


def linear(hex_colour: str) -> list[float]:
    out = []
    for i in (1, 3, 5):
        c = int(hex_colour[i:i + 2], 16) / 255
        out.append(c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4)
    return out


def scene_for(fixture: dict, expect: str) -> dict:
    scene = copy.deepcopy(fixture["snapshot"])
    if expect == "live":
        live = fixture["liveAfterFreeze"]
        scene["revision"] = live["revision"]
        for o in scene["objects"]:
            o.update(copy.deepcopy(live["objectPatches"].get(o["id"], {})))
        added = copy.deepcopy(scene["objects"][1])
        added.update({"id": live["addedObjectId"], "name": "Riser"})
        scene["objects"].append(added)
    return scene


def expected_objects(scene: dict, frame: str) -> dict[str, dict]:
    palette = {m["id"]: m for m in scene["settings"].get("parts-materials", {}).get("materials", [])}
    out = {}
    for o in scene["objects"]:
        if not o["visible"] or o["kind"] in ("part", "world"):
            continue
        if o["kind"] == "part" or o["parentId"]:
            raise SystemExit(f"{o['id']}: this checker covers top-level objects only")
        p, s = o["position"], o["size"]
        r = rot_xyz(o["rotation"])
        if frame == "z-up-right":
            loc, rot, scale = [p["x"], -p["z"], p["y"]], matmul(matmul(C, r), transpose(C)), [s["width"], s["depth"], s["height"]]
        else:
            loc, rot, scale = [p["x"], p["y"], p["z"]], r, [s["width"], s["height"], s["depth"]]
        mat = o["material"]
        out[o["id"]] = {
            "id": o["id"],
            "name": o["name"],
            "location": loc,
            "rotation_matrix": rot,
            "scale": scale,
            "material": mat,
            "materialName": palette[mat]["name"] if mat in palette else mat,
            "linearColour": linear(palette[mat]["color"]) if mat in palette else None,
            "proxy": o["provenance"] != "exact" or o["asset"] is not None,
        }
    return out


# ------------------------------------------------------------ returned

def quat_matrix(q):
    x, y, z, w = q
    return [
        [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
        [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
        [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
    ]


def returned_from_glb(path: Path, frame: str) -> dict[str, dict]:
    gltf = pygltflib.GLTF2().load_binary(str(path))
    out = {}
    for node in gltf.nodes:
        extras = node.extras or {}
        mesh = gltf.meshes[node.mesh]
        material = gltf.materials[mesh.primitives[0].material]
        mat_extras = material.extras or {}
        r = quat_matrix(node.rotation or [0, 0, 0, 1])
        t, s = node.translation or [0, 0, 0], node.scale or [1, 1, 1]
        if frame == "z-up-right":
            loc, rot, scale = [t[0], -t[2], t[1]], matmul(matmul(C, r), transpose(C)), [s[0], s[2], s[1]]
        else:
            loc, rot, scale = list(t), r, list(s)
        out[extras.get("id")] = {
            "id": extras.get("id"),
            "name": node.name,
            "location": loc,
            "rotation_matrix": rot,
            "scale": scale,
            "material": mat_extras.get("materialId"),
            "materialName": material.name if mat_extras.get("materialId") else None,
            "linearColour": material.pbrMetallicRoughness.baseColorFactor[:3] if mat_extras.get("materialId") else None,
            "proxy": extras.get("provenance") != "exact" or "asset" in extras,
        }
    return out


def returned_from_readback(path: Path) -> dict[str, dict]:
    data = json.loads(path.read_text())
    if isinstance(data, dict) and "steps" in data:
        # The mock receiver's hand-off (handoff-*.json): what a receiver is told to place.
        data = [{"id": s["objectId"], "name": s["name"], "location": [s["location"][k] for k in "xyz"],
                 "rotation_euler_xyz_deg": [s["rotationXyzDeg"][k] for k in "xyz"],
                 "scale": [s["scale"][k] for k in "xyz"], "material": s["materialId"],
                 "proxy": s["action"] == "place_proxy"} for s in data["steps"]]
    out = {}
    for r in data:
        rot = r.get("rotation_matrix") or rot_xyz(dict(zip("xyz", r["rotation_euler_xyz_deg"])))
        out[r["id"]] = {"id": r["id"], "name": r.get("name"), "location": r["location"], "rotation_matrix": rot,
                        "scale": r["scale"], "material": r.get("material"), "materialName": r.get("material"),
                        "linearColour": r.get("linearColour"), "proxy": r.get("proxy")}
    return out


# ------------------------------------------------------------ compare

def angle_between(a, b) -> float:
    """The angle of the relative rotation, as atan2(sin, cos).

    acos of the trace alone is ill-conditioned near zero: an editor that
    stores matrices in float32 (Blender does) leaves about 1e-7 in each entry,
    which acos turns into about 0.02 degrees. The skew part gives the sine
    directly, so the angle keeps the entries' precision at every size.
    """
    rel = matmul(transpose(a), b)
    cos = (rel[0][0] + rel[1][1] + rel[2][2] - 1) / 2
    sin = math.hypot(rel[2][1] - rel[1][2], rel[0][2] - rel[2][0], rel[1][0] - rel[0][1]) / 2
    return math.degrees(math.atan2(sin, cos))


def compare(expected: dict[str, dict], returned: dict[str, dict]) -> dict:
    objects, missing, unexpected = [], sorted(set(expected) - set(returned)), sorted(set(returned) - set(expected))
    for oid in sorted(set(expected) & set(returned)):
        e, r, d = expected[oid], returned[oid], []
        dl = max(abs(a - b) for a, b in zip(e["location"], r["location"]))
        if dl > TOL_LOCATION:
            d.append(f"location off by {dl:.6f} m")
        da = angle_between(e["rotation_matrix"], r["rotation_matrix"])
        if da > TOL_ANGLE_DEG:
            d.append(f"rotation off by {da:.4f} deg")
        ds = max(abs(a - b) for a, b in zip(e["scale"], r["scale"]))
        if ds > TOL_SCALE:
            d.append(f"scale off by {ds:.6f}")
        if r["material"] not in (e["material"], e["materialName"]) and not (e["material"] is None and r["material"] is None):
            d.append(f"material {r['material']!r}, expected {e['material']!r}")
        if e["linearColour"] and r["linearColour"]:
            dc = max(abs(a - b) for a, b in zip(e["linearColour"], r["linearColour"]))
            if dc > TOL_COLOUR:
                d.append(f"colour off by {dc:.2e}")
        if r["proxy"] is not None and r["proxy"] != e["proxy"]:
            d.append("returned as exact geometry, but it is a proxy" if e["proxy"] else "returned as a proxy, but it is exact")
        objects.append({"id": oid, "expected": e, "returned": r, "discrepancies": d})
    return {"objects": objects, "missing": missing, "unexpected": unexpected,
            "discrepant": sum(1 for o in objects if o["discrepancies"]) + len(missing) + len(unexpected)}


def self_test(drop: Path, expected: dict[str, dict], returned: dict[str, dict]) -> list[str]:
    fails = []
    same_size = [(a, b) for a in expected for b in expected
                 if a < b and expected[a]["scale"] == expected[b]["scale"] and expected[a]["material"] != expected[b]["material"]]
    controls = []
    if same_size:
        a, b = same_size[0]
        swapped = copy.deepcopy(returned)
        for k in ("material", "materialName", "linearColour"):
            swapped[a][k], swapped[b][k] = swapped[b][k], swapped[a][k]
        controls.append((f"swapped materials of {a} and {b}", swapped, {a, b}))
    first = sorted(returned)[0]
    moved = copy.deepcopy(returned)
    moved[first]["location"][0] += 0.002
    controls.append(("2 mm move", moved, {first}))
    turned = copy.deepcopy(returned)
    turned[first]["rotation_matrix"] = matmul(turned[first]["rotation_matrix"], rot_xyz({"x": 0, "y": 0, "z": 0.1}))
    controls.append(("0.1 degree turn", turned, {first}))
    dropped = copy.deepcopy(returned)
    del dropped[first]
    controls.append(("missing node", dropped, {first}))
    for label, data, ids in controls:
        result = compare(expected, data)
        hit = {o["id"] for o in result["objects"] if o["discrepancies"]} | set(result["missing"])
        if not ids <= hit:
            fails.append(f"self-test: {label} was not detected")
    glb = drop / "files" / "engine" / "scene.glb"
    original = glb.read_bytes()
    try:
        glb.write_bytes(original[:-1] + bytes([original[-1] ^ 0xFF]))
        if not any("scene.glb" in p for p in integrity(drop)[1]):
            fails.append("self-test: a flipped GLB byte was not detected")
    finally:
        glb.write_bytes(original)
    return fails


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("drop", type=Path)
    ap.add_argument("fixture", type=Path)
    ap.add_argument("out", type=Path)
    ap.add_argument("--frame", choices=["y-up-right", "z-up-right"], default="y-up-right")
    ap.add_argument("--returned", type=Path)
    ap.add_argument("--expect", choices=["frozen", "live"], default="frozen")
    ap.add_argument("--negative", action="store_true")
    ap.add_argument("--self-test", action="store_true")
    a = ap.parse_args()

    pub, problems = integrity(a.drop)
    fixture = json.loads(a.fixture.read_text())
    m = pub["manifest"]
    if m["source"]["takeId"] != fixture["take"]["id"] or m["source"]["sceneRevision"] != fixture["take"]["sceneRevision"]:
        problems.append("the drop is not a publication of this fixture's take and revision")
    expected = expected_objects(scene_for(fixture, a.expect), a.frame)
    source = "readback" if a.returned else "glb"
    returned = returned_from_readback(a.returned) if a.returned else returned_from_glb(a.drop / "files" / "engine" / "scene.glb", a.frame)
    result = compare(expected, returned)
    # The publisher's own claims, checked against the independent expectation (frozen only).
    if a.expect == "frozen":
        for o in m["objects"]:
            e = expected.get(o["id"])
            if e and (o["materialId"] != e["material"] or (o["fidelity"] == "visual_only") != e["proxy"]):
                problems.append(f"manifest object {o['id']} disagrees with the frozen take")
    fails = self_test(a.drop, expected, returned) if a.self_test else []
    report = {
        "checker": "scripts/receiving/check_publication.py",
        "parser": f"pygltflib {pygltflib.__version__}" if source == "glb" else "editor readback",
        "publicationId": pub["publicationId"], "digest": pub["digest"], "source": m["source"],
        "expect": a.expect, "frame": a.frame, "returnedFrom": source,
        "tolerances": {"location_m": TOL_LOCATION, "angle_deg": TOL_ANGLE_DEG, "scale": TOL_SCALE, "linear_colour": TOL_COLOUR},
        "integrity": problems, "selfTest": fails, **result,
    }
    a.out.parent.mkdir(parents=True, exist_ok=True)
    a.out.write_text(json.dumps(report, indent=2) + "\n")
    for o in result["objects"]:
        print(("FAIL " if o["discrepancies"] else "ok   ") + o["id"] + ("" if not o["discrepancies"] else ": " + "; ".join(o["discrepancies"])))
    for oid in result["missing"]:
        print(f"FAIL {oid}: not returned")
    for oid in result["unexpected"]:
        print(f"FAIL {oid}: returned but not in the take")
    for p in problems + fails:
        print("FAIL " + p)
    if problems or fails:
        return 1
    found = result["discrepant"] > 0
    print(f"{result['discrepant']} discrepant of {len(expected)} expected ({'negative control' if a.negative else a.expect})")
    return 0 if found == a.negative else 1


if __name__ == "__main__":
    sys.exit(main())
