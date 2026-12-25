"""Local test package and checker for a Unity or Unreal run of the walkthrough level (#562).

  python3 -I engine_sheet.py package <godot-fixture out>/walk unity6|ue5 OUT
  python3 -I engine_sheet.py check OUT/expected.json READBACK.json
  python3 -I engine_sheet.py self-test OUT/expected.json

`package` copies the unmodified engine files and writes what a correct import must show, worked out from the
source scene. The operator's readback script runs inside the engine. `self-test` checks this checker on
made-up readbacks; it is not evidence that an engine ran. Standard library only.
"""
import copy, hashlib, itertools, json, math, pathlib, random, shutil, struct, sys

# How each importer is documented to turn glTF (metres, right-handed, Y up) into its own space.
FRAME = {
    "unity6": {"importer": "glTFast", "unit": "metre", "axes": "left-handed, Y up", "map": lambda p: (-p[0], p[1], p[2])},
    "ue5": {"importer": "Interchange glTF", "unit": "centimetre", "axes": "left-handed, Z up", "map": lambda p: (100 * p[0], 100 * p[2], 100 * p[1])},
}
SCRIPT = {"unity6": "unity/ScenographistReadback.cs", "ue5": "unreal/scenographist_readback.py"}
VERSION = {"unity6": ("Unity", "6000."), "ue5": ("Unreal Engine", "5.")}

def rotate(p, r, back=False):
    """Degrees about X, then Y, then Z; `back` undoes it."""
    x, y, z = p
    for axis in ("zyx" if back else "xyz"):
        a = math.radians(r[axis]) * (-1 if back else 1); c, s = math.cos(a), math.sin(a)
        if axis == "x": y, z = y * c - z * s, y * s + z * c
        elif axis == "y": x, z = x * c + z * s, -x * s + z * c
        else: x, y = x * c - y * s, x * s + y * c
    return x, y, z
def half(o): return [o["size"][k] / 2 for k in ("width", "height", "depth")]
def bounds(o, to):
    c = []
    for s in itertools.product((-1, 1), repeat=3):
        q = rotate([a * b for a, b in zip(s, half(o))], o["rotation"]); c.append(to([q[i] + o["position"][k] for i, k in enumerate("xyz")]))
    return [min(v[i] for v in c) for i in range(3)], [max(v[i] for v in c) for i in range(3)]
def inside(o, p):
    """Signed margin in metres: positive inside the solid. A ramp rises along its own +Z."""
    q = rotate([p[i] - o["position"][k] for i, k in enumerate("xyz")], o["rotation"], back=True); h = half(o)
    m = min(h[i] - abs(q[i]) for i in range(3))
    if o["kind"] != "ramp": return m
    slope = h[1] / h[2]
    return min(m, (slope * q[2] - q[1]) / math.hypot(1, slope))
def glb_nodes(path):
    b = path.read_bytes(); n = struct.unpack_from("<I", b, 12)[0]; return json.loads(b[20:20 + n])["nodes"]

def package(walk, target, out):
    walk, out, frame = pathlib.Path(walk), pathlib.Path(out), FRAME[target]
    scene = json.loads((walk / "scene.json").read_text()); objects = {o["id"]: o for o in scene["objects"] if o["visible"]}
    engine = walk / target / "engine"; out.mkdir(parents=True); shutil.copytree(engine, out / "engine")
    shutil.copy(pathlib.Path(__file__).parent / SCRIPT[target], out)
    visual, solids = [], sorted({n["extras"]["objectId"] for n in glb_nodes(engine / "collision.glb") if "objectId" in n.get("extras", {})})
    for n in glb_nodes(engine / "scene.glb"):
        if "mesh" not in n: continue
        o = objects[n["extras"]["id"]]; lo, hi = bounds(o, frame["map"]); visual.append({"node": n["name"], "id": o["id"], "label": o["name"], "min": lo, "max": hi})
    # A door makes a passage through the whole thickness of its wall, when the package cut that wall.
    pieces = [n.get("extras", {}).get("objectId") for n in glb_nodes(engine / "collision.glb")]
    doors = {}
    for o in objects.values():
        if o["kind"] == "opening" and o["params"].get("type") == "door" and pieces.count(o["parentId"]) > 1:
            wall = objects[o["parentId"]]["size"]; across = "depth" if wall["width"] >= wall["depth"] else "width"
            doors.setdefault(o["parentId"], []).append({**o, "size": {**o["size"], across: 9}})
    def solid(p):
        return max(min([inside(objects[i], p), *(-inside(d, p) for d in doors.get(i, []))]) for i in solids)
    rnd, points = random.Random("scenographist"), []
    while len(points) < 240:
        o = objects[rnd.choice(solids)]; h = half(o); q = rotate([rnd.uniform(-1.4, 1.4) * v for v in h], o["rotation"]); p = [q[i] + o["position"][k] for i, k in enumerate("xyz")]
        if abs(solid(p)) > .02: points.append({"at": frame["map"](p), "solid": solid(p) > 0})
    (out / "expected.json").write_text(json.dumps({
        "format": "scenographist.engine-run/1", "target": target, "importer": frame["importer"], "unit": frame["unit"], "axes": frame["axes"], "sceneRevision": scene["revision"],
        "files": {f"engine/{p.name}": hashlib.sha256(p.read_bytes()).hexdigest() for p in sorted(engine.iterdir())},
        "toleranceMetres": .001, "visual": visual, "collisionPieces": sum("mesh" in n for n in glb_nodes(engine / "collision.glb")), "probes": points}, indent=1))
    (out / "probes.json").write_text(json.dumps({"points": [{"x": p["at"][0], "y": p["at"][1], "z": p["at"][2]} for p in points]}))

def check(expected, got):
    bad, scale = [], 100 if expected["unit"] == "centimetre" else 1
    name, version = VERSION[expected["target"]]
    if got.get("engine") != name or not str(got.get("version", "")).startswith(version): bad.append(f"readback is not from {name} {version}x")
    if not got.get("importer"): bad.append("importer version not recorded")
    if got.get("files") != expected["files"]: bad.append("file digests differ from the package")
    rows = {}
    for r in got.get("visual", []): rows.setdefault(r["node"], []).append(r)
    for e in expected["visual"]:
        r = rows.pop(e["node"], [])
        if len(r) != 1: bad.append(f"{e['node']}: {len(r)} imported, expected 1"); continue
        d = max(abs(a - b) for a, b in zip(e["min"] + e["max"], r[0]["min"] + r[0]["max"])) / scale
        if not d <= expected["toleranceMetres"]: bad.append(f"{e['node']}: bounds differ by {d:.4f} m")
    bad += [f"{n}: not in the package" for n in rows]
    if got.get("collisionPieces") != expected["collisionPieces"]: bad.append(f"{got.get('collisionPieces')} collision pieces, expected {expected['collisionPieces']}")
    hits = got.get("probes")
    if hits is None: bad.append("collision probes not run")
    elif len(hits) != len(expected["probes"]): bad.append("wrong number of collision probes")
    else:
        n = sum(bool(h) != p["solid"] for h, p in zip(hits, expected["probes"]))
        if n: bad.append(f"{n} of {len(hits)} collision probes differ")
    return bad

def self_test(expected):
    good = {"engine": VERSION[expected["target"]][0], "version": VERSION[expected["target"]][1] + "0", "importer": "x", "files": expected["files"],
            "visual": [{k: e[k] for k in ("node", "min", "max")} for e in expected["visual"]], "collisionPieces": expected["collisionPieces"], "probes": [p["solid"] for p in expected["probes"]]}
    assert not check(expected, good), check(expected, good)
    def mirrored(g):
        for r in g["visual"]: r["min"][0], r["max"][0] = -r["max"][0], -r["min"][0]
    def scaled(g):
        for r in g["visual"]: r["min"], r["max"] = [v * 100 for v in r["min"]], [v * 100 for v in r["max"]]
    faults = {"mirrored": mirrored, "wrong unit": scaled, "missing object": lambda g: g["visual"].pop(), "extra object": lambda g: g["visual"].append({"node": "other", "min": [0] * 3, "max": [0] * 3}),
              "renamed object": lambda g: g["visual"][0].update(node="Renamed"), "2 mm shift": lambda g: g["visual"][0].update(min=[v + .002 * (100 if expected["unit"] == "centimetre" else 1) for v in g["visual"][0]["min"]]),
              "no collision": lambda g: g.update(probes=[False] * len(g["probes"])), "doors closed": lambda g: g.update(probes=[True] * len(g["probes"])), "probes not run": lambda g: g.pop("probes"),
              "another engine": lambda g: g.update(engine="Godot"), "another version": lambda g: g.update(version="4.27"), "changed file": lambda g: g.update(files={}), "missing collider": lambda g: g.update(collisionPieces=0)}
    for name, break_it in faults.items():
        g = copy.deepcopy(good); break_it(g); assert check(expected, g), f"missed: {name}"
    print(f"checker: accepts a correct made-up readback and refuses {len(faults)} faults. No engine ran.")

if __name__ == "__main__":
    mode, *a = sys.argv[1:]
    if mode == "package": package(*a)
    elif mode == "self-test": self_test(json.loads(pathlib.Path(a[0]).read_text()))
    elif mode == "check":
        problems = check(*[json.loads(pathlib.Path(p).read_text()) for p in a]); print("\n".join(problems) or "passed"); sys.exit(bool(problems))
    else: sys.exit(__doc__)
