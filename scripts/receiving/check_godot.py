"""Check a Godot 4 headless receiver run of the engine packages (#377).

    python -I scripts/receiving/check_godot.py <packages> <project> <readback.json> <walk.json> <record.json> [--self-test]

<packages> is godot-fixture.ts's output (plan.json with digests); <project> is
the Godot project the run imported. Fails unless, for every godot4 package:
  - the imported file's bytes match plan.json's digest (no stale or swapped file);
  - collision.glb imports as one StaticBody3D per manifest collider node, named as
    the manifest node without the -convcolonly hint, with the object ID in its
    glTF extras, exactly one convex CollisionShape3D whose hull vertices are
    the file's unit box or wedge under that node's transform (5 mm), and that
    node's translation equal to the manifest's position;
  - a wall with doors is several bodies: worked out here from scene.json, they lie
    in the wall, do not overlap each other or a door, and fill the rest of it;
  - no body exists for an object the manifest declares without a collider, and
    collision.glb keeps no render mesh;
scene.glb (render) imports one MeshInstance3D per manifest object, each with
its object ID in metadata, the file's materialId on node and material, and the
file's mesh sharing (instances of one glTF mesh share one Godot mesh); node
names Godot changed are recorded as losses, not failures;
and the walk on the walkthrough level climbs the ramp onto the landing without
rising above it, stops at the solid wall, passes the 1 m gap, stops at a jamb it
overlaps by 0.1 m and passes one it clears by 0.05 m, settles on the floor when
dropped from 1 m, walks through the hosted door from both sides, stops at that
door's jamb, and never falls. Each rendered wall encloses the wall's volume less
its doors and windows, and an opening that is cut out is a node with no mesh. A
window is still solid in collision.glb. Every render MeshInstance3D must be visible. The ue5 packages are
recorded, not imported as Godot collision: Godot makes no bodies of UCX_ nodes.
A missing readback is "not run" and a malformed one "fail", never a pass. --self-test also checks that
broken readbacks are rejected.
"""
import copy, hashlib, json, math, os, re, sys
from pathlib import Path

HINT = "-convcolonly"
TOL = 0.005


class Fail(Exception):
    pass


def need(ok, msg):
    if not ok:
        raise Fail(msg)


def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


BOX = [(x, y, z) for x in (-.5, .5) for y in (-.5, .5) for z in (-.5, .5)]
# The writer's unit wedge: zero height at local -Z, full height at +Z.
WEDGE = [(-.5, -.5, -.5), (.5, -.5, -.5), (.5, -.5, .5), (-.5, -.5, .5), (.5, .5, .5), (-.5, .5, .5)]


def glb_nodes(path):
    b = Path(path).read_bytes()
    n = int.from_bytes(b[12:16], "little")
    return {x["name"]: x for x in json.loads(b[20:20 + n])["nodes"]}


def place(node, v):
    """glTF TRS: T + R(q) * (S * v)."""
    x, y, z, w = node.get("rotation", [0, 0, 0, 1])
    s = node.get("scale", [1, 1, 1])
    t = node.get("translation", [0, 0, 0])
    a, b, c = v[0] * s[0], v[1] * s[1], v[2] * s[2]
    r = [
        [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
        [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
        [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
    ]
    return [t[i] + r[i][0] * a + r[i][1] * b + r[i][2] * c for i in range(3)]


def unrotate(v, deg):
    """Inverse of the scene's rotation: X, then Y, then Z, degrees."""
    x, y, z = v
    a, b, c = (math.radians(deg[k]) for k in "xyz")
    x, y = x * math.cos(c) + y * math.sin(c), -x * math.sin(c) + y * math.cos(c)
    x, z = x * math.cos(b) - z * math.sin(b), x * math.sin(b) + z * math.cos(b)
    y, z = y * math.cos(a) + z * math.sin(a), -y * math.sin(a) + z * math.cos(a)
    return (x, y, z)


def local_box(points, frame):
    pts = [unrotate([p[i] - frame["position"]["xyz"[i]] for i in range(3)], frame["rotation"]) for p in points]
    return [(min(p[i] for p in pts), max(p[i] for p in pts)) for i in range(3)]


def volume(box):
    return math.prod(max(0, hi - lo) for lo, hi in box)


def overlap(a, b):
    return volume([(max(p[0], q[0]), min(p[1], q[1])) for p, q in zip(a, b)])


def own_box(o, frame):
    """An object that shares its frame's rotation, as a box in that frame."""
    c = unrotate([o["position"][k] - frame["position"][k] for k in "xyz"], frame["rotation"])
    s = [o["size"][k] / 2 for k in ("width", "height", "depth")]
    return [(c[i] - s[i], c[i] + s[i]) for i in range(3)]


def wall_without_openings(scene, wall_id, types=None):
    """What is left of a wall once its openings are out: every one, or only the types named."""
    objects = {o["id"]: o for o in scene["objects"]}
    wall = objects[wall_id]
    holes = [own_box(o, wall) for o in scene["objects"]
             if o["kind"] == "opening" and o.get("parentId") == wall_id and (types is None or o["params"].get("type") in types)]
    whole = own_box(wall, wall)
    need(all(overlap(a, b) == 0 for i, a in enumerate(holes) for b in holes[i + 1:]), f"{wall_id}: this check cannot add up overlapping openings")
    return wall, whole, holes, volume(whole) - sum(overlap(whole, h) for h in holes)


def check_pieces(scene, o, hulls):
    """The bodies of one cut wall, against the source scene only."""
    wall, whole, doors, rest = wall_without_openings(scene, o["id"], ("door",))
    need(doors, f"{o['id']}: several bodies but no door in the scene")
    boxes = [local_box(h, wall) for h in hulls]
    for b in boxes:
        need(all(b[i][0] >= whole[i][0] - TOL and b[i][1] <= whole[i][1] + TOL for i in range(3)), f"{o['id']}: a body leaves the wall")
        need(all(overlap(b, d) <= 1e-3 for d in doors), f"{o['id']}: a body stands in a door")
    need(all(overlap(a, b) <= 1e-3 for i, a in enumerate(boxes) for b in boxes[i + 1:]), f"{o['id']}: bodies overlap")
    got = sum(volume(b) for b in boxes)
    need(abs(got - rest) <= 1e-3, f"{o['id']}: bodies fill {got:.4f} m³ of {rest:.4f} m³")
    return {"bodies": len(boxes), "doors": len(doors), "volume_m3": round(got, 5), "expected_m3": round(rest, 5)}


def import_params(path):
    """The [params] section Godot wrote for a file (its default import settings)."""
    text = Path(str(path) + ".import").read_text()
    params = text.split("[params]", 1)[1].strip()
    values = dict(line.split("=", 1) for line in params.splitlines() if "=" in line)
    return {"sha256": hashlib.sha256(params.encode()).hexdigest(), "use_name_suffixes": values.get("nodes/use_name_suffixes"),
            "use_node_type_suffixes": values.get("nodes/use_node_type_suffixes")}


def glb_json(path):
    b = Path(path).read_bytes()
    n = int.from_bytes(b[12:16], "little")
    return json.loads(b[20:20 + n])


def check_render(case, packages, readback, manifest):
    base = f"{case}/godot4/engine"
    src = glb_json(Path(packages) / base / "scene.glb")
    got = readback["files"].get(f"res://{base}/scene.glb")
    need(got and got.get("loaded"), f"{case}: scene.glb was not loaded")
    inst = [n for n in got["nodes"] if n["class"] == "MeshInstance3D"]
    ids = [n.get("extras", {}).get("id") for n in inst]
    opens = {o["id"]: o["opensWall"] for o in manifest["objects"] if o.get("opensWall")}
    want = [o["id"] for o in manifest["objects"] if o["id"] not in opens]
    need(sorted(map(str, ids)) == sorted(want), f"{case}: render ids {ids}, manifest {want}")
    by_id = {n["extras"]["id"]: n for n in inst}
    unmeshed = {x["extras"]["id"] for x in src["nodes"] if "mesh" not in x and "id" in x.get("extras", {})}
    need(unmeshed == set(opens), f"{case}: nodes without a mesh {sorted(unmeshed)}")
    source = {x["extras"]["id"]: x for x in src["nodes"] if "mesh" in x and "id" in x.get("extras", {})}
    need(sorted(source) == sorted(want), f"{case}: GLB occurrence coverage differs from manifest")
    groups = {n["extras"]["occurrenceGroupFor"]: n["path"] for n in got["nodes"] if "occurrenceGroupFor" in n.get("extras", {})}
    def close_vec(actual, expected):
        return len(actual) == len(expected) and all(abs(a - b) <= 1e-5 for a, b in zip(actual, expected))
    # Instances of one glTF mesh share one Godot mesh, and distinct ones stay distinct.
    pairs = {(source[i]["mesh"], by_id[i]["mesh"]) for i in want}
    need(len({a for a, _ in pairs}) == len(pairs) == len({b for _, b in pairs}), f"{case}: mesh sharing changed {sorted(pairs)}")
    empty = {n.get("extras", {}).get("id"): n for n in got["nodes"] if n["class"] == "Node3D"}
    for door, wall in opens.items():
        need(door in empty and empty[door]["extras"].get("opensWall") == wall, f"{case}: door {door} lost its node or its wall")
        entry = next(o for o in manifest["objects"] if o["id"] == door)
        need(entry["parentId"] == wall and empty[door]["path"].startswith(groups[wall] + "/"), f"{case}: logical parent lost on {door}")
        need(empty[door]["name"] == entry["renderNode"], f"{case}: starter import renamed profiled render node {door}")
        need(close_vec(empty[door]["position"], [entry["position_m"][k] for k in "xyz"]), f"{case}: world position changed on {door}")
    scene = json.loads((Path(packages) / case / "scene.json").read_text())
    walls = {}
    for wall in sorted(set(opens.values())):
        rest = wall_without_openings(scene, wall)[3]
        got_volume = abs(by_id[wall]["volume"])
        need(abs(got_volume - rest) <= 1e-3, f"{case}: {wall} is drawn with {got_volume:.4f} m³ of {rest:.4f} m³")
        walls[wall] = {"openings": sorted(d for d, w in opens.items() if w == wall), "volume_m3": round(got_volume, 5)}
    # Every solid faces outward: one sign of volume for the whole file.
    need(len({n["volume"] > 0 for n in inst}) == 1, f"{case}: a render mesh is inside out")
    renamed = []
    for i in want:
        mid = source[i]["extras"].get("materialId")
        need(by_id[i]["extras"].get("materialId") == mid, f"{case}: {i} node materialId")
        if mid is not None:
            need(by_id[i].get("materialExtras", {}).get("materialId") == mid, f"{case}: {i} material lost materialId {mid}")
        need(by_id[i].get("visible") is True, f"{case}: {i} render node is hidden after import")
        entry = next(o for o in manifest["objects"] if o["id"] == i)
        if "renderNode" in entry:
            need(by_id[i]["name"] == entry["renderNode"], f"{case}: starter import renamed profiled render node {i}")
            need(by_id[i]["extras"].get("displayName") == entry["name"], f"{case}: display label lost on {i}")
            need(close_vec(by_id[i]["position"], source[i]["translation"]), f"{case}: world position changed on {i}")
            parent = entry.get("parentId")
            if parent in source:
                need(parent in groups and by_id[i]["path"].startswith(groups[parent] + "/"), f"{case}: logical parent lost on {i}")
        if by_id[i]["name"] != source[i]["name"]:
            renamed.append({"id": i, "file": source[i]["name"], "godot": by_id[i]["name"]})
    lods = sorted({n.get("lods", -1) for n in inst})
    return {"instances": len(inst), "visible": len(inst), "meshes": {"file": len(src["meshes"]), "godot": got["meshResources"]},
            "wallsWithOpenings": walls, "lodCounts": lods, "renamedNodes": renamed}


def check_package(case, packages, project, readback, plan):
    base = f"{case}/godot4/engine"
    manifest = json.loads((Path(packages) / base / "manifest.json").read_text())
    need(manifest["engine"] == "godot4", f"{case}: manifest engine {manifest['engine']}")
    digests = {(f["case"], f["target"], f["path"]): f["sha256"] for f in plan["files"]}
    for name in ("collision.glb", "scene.glb", "manifest.json"):
        want = digests[(case, "godot4", f"engine/{name}")]
        need(sha(Path(project) / base / name) == want, f"{case}: imported {name} does not match plan.json's digest")
    settings = import_params(Path(project) / base / "collision.glb")
    need(settings["use_name_suffixes"] == "true", f"{case}: import ran with use_name_suffixes={settings['use_name_suffixes']}")
    col = readback["files"].get(f"res://{base}/collision.glb")
    need(col and col.get("loaded"), f"{case}: collision.glb was not loaded")
    declared = [o for o in manifest["objects"] if o["collision"]]
    total = sum(len(o["collision"].get("nodes", [0])) for o in declared)
    need(col["bodies"] == total, f"{case}: {col['bodies']} bodies for {total} colliders")
    need(col["shapes"] == total, f"{case}: {col['shapes']} shapes for {total} colliders")
    scene = json.loads((Path(packages) / case / "scene.json").read_text())
    need(col["meshes"] == 0, f"{case}: collision.glb kept {col['meshes']} render meshes")
    nodes = col["nodes"]
    source = glb_nodes(Path(packages) / base / "collision.glb")
    bodies = {n["name"]: n for n in nodes if n["class"] == "StaticBody3D"}
    rows, cut = [], {}
    for o in declared:
        names = o["collision"].get("nodes", [o["collision"]["node"]])
        need(names[0] == o["collision"]["node"], f"{o['id']}: first node is not the declared one")
        hulls = []
        for node in names:
            need(node.endswith(HINT), f"{o['id']}: node {node} has no Godot hint")
            name = node[: -len(HINT)]
            need(name in bodies, f"{o['id']}: no StaticBody3D {name}")
            need(bodies[name].get("extras", {}).get("objectId") == o["id"], f"{o['id']}: body {name} carries another objectId")
            shapes = [n for n in nodes if n["class"] == "CollisionShape3D" and n["path"].rsplit("/", 1)[0] == bodies[name]["path"]]
            need(len(shapes) == 1, f"{o['id']}: {len(shapes)} shapes under {name}")
            need(shapes[0]["shape"] == "ConvexPolygonShape3D", f"{o['id']}: {shapes[0]['shape']}")
            pts = shapes[0]["points"]
            need(node in source, f"{o['id']}: collision.glb has no node {node}")
            unit = WEDGE if o["collision"]["shape"] == "wedge" else BOX
            need(len(pts) == len(unit), f"{o['id']}: {len(pts)} hull points for {len(unit)}")
            for v in unit:
                e = place(source[node], v)
                need(any(max(abs(p[i] - e[i]) for i in range(3)) <= TOL for p in pts), f"{o['id']}: no hull point at {[round(c, 3) for c in e]}")
            hulls.append(pts)
            rows.append({"objectId": o["id"], "node": node, "body": name, "shape": shapes[0]["shape"], "hullPoints": len(pts)})
        if len(names) > 1 or any(m.get("opensWall") == o["id"] for m in manifest["objects"]):
            cut[o["id"]] = check_pieces(scene, o, hulls)
        else:
            pos = o["position_m"]
            need(all(abs(a - b) <= 1e-6 for a, b in zip(source[names[0]]["translation"], (pos["x"], pos["y"], pos["z"]))), f"{o['id']}: file and manifest positions differ")
    files = {f"{case}/godot4/engine/{n}": digests[(case, "godot4", f"engine/{n}")] for n in ("collision.glb", "scene.glb", "manifest.json")}
    ids = {b.get("extras", {}).get("objectId") for b in bodies.values()}
    need(ids == {o["id"] for o in declared}, f"{case}: bodies for undeclared objects {sorted(map(str, ids - {o['id'] for o in declared}))}")
    return {"importSettings": settings, "sha256": files, "colliders": rows, "cutWalls": cut, "render": check_render(case, packages, readback, manifest)}


def check_walk(walk):
    w = {x["name"]: x for x in walk["walks"]}
    need(walk["shapes"] > 0, "walk: the level has no collision shapes")
    for x in walk["walks"]:
        need(x["minY"] > -0.05, f"walk {x['name']}: fell to y {x['minY']:.3f}")
    need(abs(w["ramp"]["end"][1] - 0.6) <= 0.02 and w["ramp"]["end"][2] >= 4.9, f"walk ramp: ended at {w['ramp']['end']}")
    need(2.5 <= w["solid-wall"]["end"][0] <= 2.62, f"walk solid wall: ended at {w['solid-wall']['end']}")
    need(w["ramp"]["maxY"] <= 0.62, f"walk ramp: rose to y {w['ramp']['maxY']:.3f} above the 0.6 m landing")
    need(w["gap"]["end"][0] <= -4.4, f"walk gap: ended at {w['gap']['end']}")
    # The jamb (gap wall face x = -2.9): 0.1 m overlap stops at -2.6; 0.05 m clear passes.
    need(-2.62 <= w["jamb"]["end"][0] <= -2.5, f"walk jamb: ended at {w['jamb']['end']}")
    need(w["jamb-clear"]["end"][0] <= -4.4, f"walk jamb-clear: ended at {w['jamb-clear']['end']}")
    # Dropped from 1 m: on the floor top (y 0), never above the start.
    need(abs(w["drop"]["end"][1]) <= 0.02 and w["drop"]["onFloor"], f"walk drop: ended at {w['drop']['end']} onFloor={w['drop']['onFloor']}")
    need(w["drop"]["maxY"] <= 1.0 + 1e-6, f"walk drop: rose to {w['drop']['maxY']:.3f}")
    door, back = w["hosted-door"]["end"][2], w["hosted-door-back"]["end"][2]
    # The wall is z -3.9 … -4.1. Both walks go 3 m, through the 1 m door.
    need(door <= -5.4, f"walk hosted door: ended at {w['hosted-door']['end']}")
    need(back >= -2.6, f"walk hosted door from behind: ended at {w['hosted-door-back']['end']}")
    need(-3.62 <= w["door-jamb"]["end"][2] <= -3.5, f"walk door jamb: ended at {w['door-jamb']['end']}")
    return {
        "ramp": "climbed onto the 0.6 m landing", "solid-wall": "stopped at the wall face less the capsule radius",
        "gap": "passed the 1 m gap", "hosted-door": "passed the 1 m door", "hosted-door-back": "passed the 1 m door from behind",
        "door-jamb": "stopped at the door jamb it overlaps by 0.1 m",
        "jamb": "stopped at the jamb it overlaps by 0.1 m", "jamb-clear": "passed 0.05 m clear of the jamb",
        "drop": "settled on the floor from 1 m",
    }


def check_lods(packages, project, readback, plan):
    base = "lod/godot4/engine"
    manifest = json.loads((Path(packages) / base / "manifest.json").read_text())
    need(manifest["scene"]["revision"] == 11, "LOD: wrong frozen revision")
    instances = {n["extras"]["id"]: n for n in readback["files"][f"res://{base}/scene.glb"]["nodes"]
                 if n["class"] == "MeshInstance3D"}
    source = {n["extras"]["id"]: n for n in glb_nodes(Path(packages) / base / "scene.glb").values()}
    need(set(instances) == {"instance-a", "instance-b"}, "LOD: missing or extra instance")
    digests = {f["path"]: f["sha256"] for f in plan["files"] if f["case"] == "lod" and f["target"] == "godot4"}
    rows = []
    for obj in manifest["objects"]:
        instance = obj["id"]
        path = f"engine/lods/{instance}_lod1.glb"
        need(obj["lods"] == [path], f"LOD: {instance} missing manifest binding")
        need(obj["fidelity"] == "visual_only", f"LOD: {instance} promoted from visual only")
        imported = instances[instance]
        origin = place(source[instance], (0, 0, 0))
        vector = [p - o for p, o in zip(place(source[instance], (1, 0, 0)), origin)]
        for key, expected in (("position", origin), ("basisX", vector)):
            got = imported.get(key, [])
            need(len(got) == 3 and all(abs(a - b) < TOL for a, b in zip(expected, got)), f"LOD: {instance} wrong {key}")
        src = digests.get(path)
        need(src and sha(Path(project) / "lod/godot4" / path) == src, f"LOD: {instance} imported bytes differ from package")
        lod = readback["files"].get(f"res://lod/godot4/{path}")
        need(lod and lod["loaded"] and lod["meshes"] == 1, f"LOD: {instance} separate GLB did not import")
        meshes = [node for node in lod["nodes"] if node["class"] == "MeshInstance3D"]
        need(len(meshes) == 1, f"LOD: {instance} separate GLB has wrong mesh count")
        need(meshes[0].get("materialExtras", {}).get("materialId") == imported.get("materialExtras", {}).get("materialId") == "Receiver oak",
             f"LOD: {instance} lost assigned material")
        rows.append({"instanceId": instance, "lod": path, "sha256": src, "position": imported["position"], "basisX": imported["basisX"]})
    need(len(rows) == 2 and len({row["sha256"] for row in rows}) == 1, "LOD: instances should share the same stored LOD bytes")
    return {"revision": 11, "files": rows, "binding": "separate files; no automatic Godot LOD hookup tested"}


def check(packages, project, readback, walk):
    plan = json.loads((Path(packages) / "plan.json").read_text())
    need(re.match(r"4\.7\.2-stable", readback["godot"]), f"Godot {readback['godot']}, pinned 4.7.2")
    out = {"godot": readback["godot"], "godotBinarySha256": os.environ.get("GODOT_SHA256"), "packages": {}}
    for case in ("contract", "walk", "lod"):
        out["packages"][case] = check_package(case, packages, project, readback, plan)
        ue5 = readback["files"].get(f"res://{case}/ue5/engine/collision.glb")
        need(ue5 and ue5["bodies"] == 0, f"{case}: ue5 readback missing or has bodies")
        need(all(n["name"].startswith("UCX_") for n in ue5["nodes"]), f"{case}: ue5 node not UCX_")
    out["lod"] = check_lods(packages, project, readback, plan)
    out["walk"] = check_walk(walk)
    return out


def self_test(packages, project, readback, walk):
    bad = []
    zero = copy.deepcopy(readback)
    for f in zero["files"].values():
        if f.get("loaded"):
            f["bodies"] = f["shapes"] = 0
            f["nodes"] = [n for n in f["nodes"] if n["class"] not in ("StaticBody3D", "CollisionShape3D")]
    bad.append(("zero shapes (pre-fix import)", zero, walk))
    renamed = copy.deepcopy(readback)
    for n in renamed["files"]["res://contract/godot4/engine/collision.glb"]["nodes"]:
        if n["name"] == "deck":
            n["name"] = "deck-renamed"
    bad.append(("a renamed body", renamed, walk))
    moved = copy.deepcopy(readback)
    for n in moved["files"]["res://walk/godot4/engine/collision.glb"]["nodes"]:
        if n.get("points"):
            n["points"] = [[p[0] + 0.05, p[1], p[2]] for p in n["points"]]
            break
    bad.append(("a shape moved 5 cm", moved, walk))
    old = copy.deepcopy(readback)
    old["godot"] = "4.3-stable (official)"
    bad.append(("another Godot version", old, walk))
    flattened = copy.deepcopy(readback)
    for n in flattened["files"]["res://walk/godot4/engine/scene.glb"]["nodes"]:
        if n.get("extras", {}).get("parentId") == "door-wall":
            n["path"] = n["name"]
    bad.append(("a render occurrence flattened out of its logical parent", flattened, walk))
    lost = copy.deepcopy(readback)
    for n in lost["files"]["res://contract/godot4/engine/scene.glb"]["nodes"]:
        n.pop("materialExtras", None)
    bad.append(("a render material without its materialId", lost, walk))
    split = copy.deepcopy(readback)
    for i, n in enumerate(x for x in split["files"]["res://walk/godot4/engine/scene.glb"]["nodes"] if x["class"] == "MeshInstance3D"):
        n["mesh"] = i
    bad.append(("shared meshes imported as copies", split, walk))
    fell = copy.deepcopy(walk)
    fell["walks"][0]["minY"] = -3
    bad.append(("a walk that falls", readback, fell))
    through = copy.deepcopy(walk)
    for x in through["walks"]:
        if x["name"] == "solid-wall":
            x["end"][0] = 4.5
    bad.append(("a walk through the solid wall", readback, through))
    jammed = copy.deepcopy(walk)
    for x in jammed["walks"]:
        if x["name"] == "jamb":
            x["end"][0] = -4.5
    bad.append(("a walk through the jamb it overlaps", readback, jammed))
    shut = copy.deepcopy(walk)
    for x in shut["walks"]:
        if x["name"] == "hosted-door":
            x["end"][2] = -3.6
    bad.append(("a walk stopped at the hosted door", readback, shut))
    filled = copy.deepcopy(readback)
    for n in filled["files"]["res://walk/godot4/engine/scene.glb"]["nodes"]:
        if n.get("extras", {}).get("id") == "door-wall":
            n["volume"] = math.copysign(2.4, n["volume"])
    bad.append(("a wall drawn without its door", filled, walk))
    glazed = copy.deepcopy(readback)
    for n in glazed["files"]["res://walk/godot4/engine/scene.glb"]["nodes"]:
        if n.get("extras", {}).get("id") == "turned-wall":
            n["volume"] = math.copysign(abs(n["volume"]) + .25 * .9 * .8, n["volume"])
    bad.append(("a wall drawn without its window", glazed, walk))
    sank = copy.deepcopy(walk)
    for x in sank["walks"]:
        if x["name"] == "drop":
            x["end"][1], x["onFloor"] = -0.2, False
    bad.append(("a drop that sinks through the floor", readback, sank))
    hidden = copy.deepcopy(readback)
    for n in hidden["files"]["res://walk/godot4/engine/scene.glb"]["nodes"]:
        if n["class"] == "MeshInstance3D":
            n["visible"] = False
            break
    bad.append(("a hidden render node", hidden, walk))
    missing_lod = copy.deepcopy(readback)
    missing_lod["files"].pop("res://lod/godot4/engine/lods/instance-b_lod1.glb")
    bad.append(("a missing separate LOD import", missing_lod, walk))
    moved_lod_instance = copy.deepcopy(readback)
    for n in moved_lod_instance["files"]["res://lod/godot4/engine/scene.glb"]["nodes"]:
        if n.get("extras", {}).get("id") == "instance-a":
            n["position"][0] += 0.01
    bad.append(("a transformed LOD instance moved 10 mm", moved_lod_instance, walk))
    for label, r, w in bad:
        try:
            check(packages, project, r, w)
        except Fail:
            continue
        raise Fail(f"self-test: {label} was accepted")
    # A package file that differs from plan.json's digest is rejected.
    target = Path(project) / "walk/godot4/engine/scene.glb"
    saved = target.read_bytes()
    try:
        target.write_bytes(saved + b" ")
        try:
            check(packages, project, readback, walk)
        except Fail:
            pass
        else:
            raise Fail("self-test: a file with another digest was accepted")
    finally:
        target.write_bytes(saved)
    return [label for label, _, _ in bad] + ["a file with another digest"]


def main(argv):
    packages, project, readback_path, walk_path, record = argv[:5]
    if not Path(readback_path).exists() or not Path(walk_path).exists():
        Path(record).write_text(json.dumps({"status": "not run", "reason": "no Godot readback"}, indent=2))
        print("Godot readback: not run (no readback file); this is not a pass", file=sys.stderr)
        return 2
    try:
        readback, walk = json.loads(Path(readback_path).read_text()), json.loads(Path(walk_path).read_text())
    except ValueError as e:
        Path(record).write_text(json.dumps({"status": "fail", "reason": f"readback or walk is not valid JSON: {e}"}, indent=2))
        print(f"Godot readback: FAIL readback or walk is not valid JSON: {e}", file=sys.stderr)
        return 1
    try:
        result = check(packages, project, readback, walk)
        if "--self-test" in argv:
            result["rejected"] = self_test(packages, project, readback, walk)
    except Fail as e:
        Path(record).write_text(json.dumps({"status": "fail", "reason": str(e)}, indent=2))
        print(f"Godot readback: FAIL {e}", file=sys.stderr)
        return 1
    result["status"] = "pass"
    Path(record).write_text(json.dumps(result, indent=2))
    print(json.dumps(result, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
