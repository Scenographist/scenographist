"""Revisions A and B of the exhibition, read from all eight packages and held to values written here by hand (#148, #543).

  python pair_check.py DIRECTORY [--self-test] [--report FILE]

DIRECTORY holds {engine,previs,stage,bim}-{A,B}.zip from full-second-revision.spec.ts. Each file is opened by
a reader that shares no code with the writers, turned back into scene metres with the units and up axis the
file itself declares, and compared with the authored scene. --self-test then breaks B in one way at a time and
requires the matching check to refuse it. A file that reads correctly here is not accepted by the application
that will use it.
"""
import argparse, csv, io, json, shutil, sys, tempfile, zipfile
from fractions import Fraction
from hashlib import sha256
from pathlib import Path
from xml.etree import ElementTree
import ezdxf, ezdxf.units, ifcopenshell, ifcopenshell.geom, ifcopenshell.util.element, ifcopenshell.util.unit, numpy as np
from pxr import Gf, Sdf, Usd, UsdGeom
import revision_check as solid

KINDS = ("engine", "previs", "stage", "bim")
# Centre, then width, height, depth in metres, then degrees about the fixed X, Y and Z axes in that order. Right-handed, Y up.
# Only the turned sign can show a wrong turn order: every other object, and the light, lands in the same place either way.
def authored(speaker): return {
    "graphic": ((-7, 1.2, -3), (2, 2.4, .05)), "screen": ((-3, 1, -3), (3, 2, .1)), "speaker": ((speaker, .5, -3), (.5, 1, .5)),
    "stand": ((5, .5, -3), (2, 1, 1)), solid.FRAME: ((0, 1, 3), (3, 2, .1)),
    "turned-sign": ((7, 3, 4), (1.2, .6, .1), (20, 30, 40))}
REVISIONS = {"A": {"speaker": 5, "aperture": 2.0, "m3": .300, "seconds": 1, "frame": 24, "sample": 48_000},
             "B": {"speaker": 4, "aperture": 2.2, "m3": .270, "seconds": 2, "frame": 48, "sample": 96_000}}
MATERIAL = {"graphic": "plywood", "screen": "plywood", "speaker": "plywood", "stand": "plywood", solid.FRAME: None, "turned-sign": None}
LIGHT, FOCUS, CAMERA = (0, 3, 3), (0, 1, 3), (0, 1.5, 5)
# GLB stores 32-bit floats: 5e-7 m at 7 m. Everything else is text with at least six decimals. 10 micrometres is far
# above both and a hundred times finer than any drawing here.
TOLERANCE = 1e-5
VOLUME = 1e-6  # m3; a cubic centimetre on a frame that changes by 30,000 of them

class Wrong(Exception): pass
def need(ok, what, *detail):
    if not ok: raise Wrong(" ".join([what, *map(str, detail)]))
def near(got, want, what, tolerance=TOLERANCE):
    need(len(got) == len(want) and all(abs(a - b) <= tolerance for a, b in zip(got, want)), what, "is", [round(float(v), 6) for v in got], "not", list(want))
def scene(points, up):
    """Points in file metres as scene points."""
    p = np.array(points, float).reshape(-1, 3); return p if up == "Y" else np.stack([p[:, 0], p[:, 2], -p[:, 1]], 1)
def corners(centre, size, turn=(0, 0, 0)):
    """The eight corners R s/2 + c, with R = Rz Ry Rx."""
    (a, x), (b, y), (c, z) = [(np.cos(t), np.sin(t)) for t in np.radians(turn)]
    r = np.array([[c, -z, 0], [z, c, 0], [0, 0, 1]]) @ np.array([[b, 0, y], [0, 1, 0], [-y, 0, b]]) @ np.array([[1, 0, 0], [0, a, -x], [0, x, a]])
    return np.array([[i, j, k] for i in (-.5, .5) for j in (-.5, .5) for k in (-.5, .5)]) * size @ r.T + centre
def fits(found, box):
    """None when the points reach each corner of the box and nothing outside it, else what differs."""
    want = corners(*box); low, high = found.min(0), found.max(0)
    if not np.allclose((low + high) / 2, (want.min(0) + want.max(0)) / 2, 0, TOLERANCE): return "position is", np.round((low + high) / 2, 6).tolist()
    if not np.allclose(high - low, np.ptp(want, axis=0), 0, TOLERANCE): return "size is", np.round(high - low, 6).tolist()
    if any(np.abs(found - c).max(1).min() > TOLERANCE for c in want): return "is turned another way", []

def glb(path):
    data = path.read_bytes(); n = int.from_bytes(data[12:16], "little"); doc = json.loads(data[20:20 + n]); out, mats = {}, {}
    def local(node):
        x, y, z, w = node.get("rotation", [0, 0, 0, 1]); m = np.eye(4)
        m[:3, :3] = np.array([[1-2*(y*y+z*z), 2*(x*y-z*w), 2*(x*z+y*w)], [2*(x*y+z*w), 1-2*(x*x+z*z), 2*(y*z-x*w)], [2*(x*z-y*w), 2*(y*z+x*w), 1-2*(x*x+y*y)]]) * node.get("scale", [1, 1, 1])
        m[:3, 3] = node.get("translation", [0, 0, 0]); return m
    def walk(i, above):
        node = doc["nodes"][i]; m = above @ local(node); ident = node.get("extras", {}).get("id")
        if ident and "mesh" in node:
            points = []
            for part in doc["meshes"][node["mesh"]]["primitives"]:
                a = doc["accessors"][part["attributes"]["POSITION"]]; v = doc["bufferViews"][a["bufferView"]]
                points.append(np.frombuffer(data, "<f4", a["count"] * 3, 28 + n + v.get("byteOffset", 0) + a.get("byteOffset", 0)).reshape(-1, 3))
                mats[ident] = doc["materials"][part["material"]].get("extras", {}).get("materialId")
            p = np.vstack(points) @ m[:3, :3].T + m[:3, 3]; need(ident not in out, "GLB object repeated:", ident); out[ident] = scene(p, "Y")
        for child in node.get("children", []): walk(child, m)
    for root in doc["scenes"][doc.get("scene", 0)]["nodes"]: walk(root, np.eye(4))
    return out, mats, (1, "Y"), doc["scenes"][0].get("extras", doc.get("extras", {}))
def usd(path):
    stage = Usd.Stage.Open(str(path)); scale, up = UsdGeom.GetStageMetersPerUnit(stage), str(UsdGeom.GetStageUpAxis(stage)); out, mats = {}, {}
    need(all(Sdf.Layer.FindOrOpenRelativeToLayer(stage.GetRootLayer(), p) for p in stage.GetRootLayer().subLayerPaths), "USD layer missing")
    boxes, poses = UsdGeom.BBoxCache(0, [UsdGeom.Tokens.default_]), UsdGeom.XformCache()
    for prim in stage.Traverse():
        ident = prim.GetAttribute("scenographist:id")
        if not ident: continue
        m = poses.GetLocalToWorldTransform(prim); at = np.array(m.ExtractTranslation()) * scale
        if prim.GetTypeName() in ("SphereLight", "Camera"):
            out[prim.GetTypeName()] = (scene(at, up)[0], tuple(m.TransformDir(Gf.Vec3d(0, 0, -1)))); continue
        if not prim.IsA(UsdGeom.Gprim) or prim.GetAttribute("scenographist:opensWall"): continue
        box = boxes.ComputeWorldBound(prim); out[ident.Get()] = scene([np.array(box.GetMatrix().Transform(box.GetRange().GetCorner(i))) * scale for i in range(8)], up)
        mats[ident.Get()] = prim.GetAttribute("scenographist:materialId").Get() or None
    return out, mats, (scale, up)
def dxf(path):
    doc = ezdxf.readfile(path); need(doc.units, "DXF states no units"); scale = ezdxf.units.conversion_factor(doc.units, ezdxf.units.M)
    face = lambda e: [tuple(v * scale for v in e.dxf.get(k)) for k in ("vtx0", "vtx1", "vtx2", "vtx3")]
    found = [np.array([p for f in body for p in f]) for body in solid.bodies([face(e) for e in doc.modelspace().query("3DFACE")])]
    return [scene(p, "Z") for p in found], (scale, "Z")
def ifc(path):
    model = ifcopenshell.open(str(path)); settings = ifcopenshell.geom.settings(); settings.set("use-world-coords", True); out, mats = {}, {}
    for element in model.by_type("IfcElement"):
        props = {k: v for group in ifcopenshell.util.element.get_psets(element).values() for k, v in group.items()}; ident = props.get("ScenographistId")
        if not ident or element.is_a("IfcOpeningElement") or not element.Representation: continue
        p = np.array(ifcopenshell.geom.create_shape(settings, element).geometry.verts).reshape(-1, 3); out[ident] = scene(p, "Z"); mats[ident] = props.get("MaterialId") or None
    return out, mats, (ifcopenshell.util.unit.calculate_unit_scale(model), "Z")
def mvr(path):
    with zipfile.ZipFile(path) as rig:
        root = ElementTree.fromstring(rig.read("GeneralSceneDescription.xml")); fixture, = root.findall(".//Fixture"); names = rig.namelist()
    need(fixture.findtext("GDTFSpec") in names, "MVR fixture file missing:", fixture.findtext("GDTFSpec"))
    focus = {f.get("uuid"): f for f in root.findall(".//FocusPoint")}.get(fixture.findtext("Focus")); need(focus is not None, "MVR focus missing")
    def at(node):
        x, y, z = [float(v) / 1000 for v in node.findtext("Matrix").strip("{}").split("}{")[3].split(",")]; return x, z, -y  # MVR is always mm, Z up
    return at(fixture), at(focus), {s.get("id") for s in root.findall(".//SourceObject")}, (.001, "Z")

def timing(root, want):
    data = json.loads((root / "timing/timing.json").read_text()); rows = lambda n: list(csv.DictReader(io.StringIO((root / "timing" / n).read_bytes().decode(), newline="")))
    cue, = rows("cue-sheet.csv"); sound, = rows("sound-sources.csv"); ticks = Fraction(cue["Ticks (705600000 per second)"]); at = ticks / 705_600_000
    need(at == want["seconds"] == Fraction(cue["Time (s)"]), "cue time is", at)
    need(int(cue["Frame"]) == want["frame"] and Fraction(cue["Frames per second"]) == 24, "cue frame is", cue["Frame"])
    need(int(cue["Sample at 48 kHz"]) == want["sample"], "cue sample is", cue["Sample at 48 kHz"])
    need(data["score"]["cues"][0]["trigger"]["at"] == ticks, "cue time differs between timing.json and the sheet")
    near([float(sound[k]) for k in ("World X (m)", "World Y (m, up)", "World Z (m)")], (want["speaker"], .75, -3), "sound position")
    need(data["sound"]["emitters"][0]["stem"]["sha256"] == sound["Recording SHA-256"], "recording digest differs")

def identity(root, kind, got):
    """What package-info.json says, against what the readers found."""
    info = json.loads((root / "package-info.json").read_text()); files = {f["path"]: f for f in info["files"]}
    need(info["format"] == "scenographist.package-info/v1" and info["package"]["kind"] == kind, "package details are not for this pack")
    need(set(files) == {str(p.relative_to(root)) for p in root.rglob("*") if p.is_file()}, "package details list other files")
    for path, (scale, up) in got.items():
        frame = files[path]["frame"]; need((frame["metresPerUnit"], frame["upAxis"], frame["handedness"]) == (scale, up, "right"), "package details state another frame for", path)
    return info["source"] | {"ids": sorted(o["id"] for o in info["objects"])}

def check(roots, want):
    solids, checks = authored(want["speaker"]), 0
    def same(boxes, mats, name):
        for ident, box in solids.items():
            need(ident in boxes, name, "has no", ident); wrong = fits(boxes[ident], box); need(not wrong, name, ident, *(wrong or ()))
            if mats is not None: need(mats.get(ident) == MATERIAL[ident], name, ident, "material is", mats.get(ident))
    def volume(bodies, at, name):
        frame = solid.frame_of(bodies, at); need(frame["closed"], name, "frame is open"); need(abs(frame["m3"] - want["m3"]) <= VOLUME, name, "frame volume is", frame["m3"], "not", want["m3"])
    e, p, s, b = (roots[k] for k in KINDS); frames = {k: {} for k in KINDS}
    boxes, mats, frames["engine"]["engine/scene.glb"], extras = glb(e / "engine/scene.glb"); same(boxes, mats, "GLB"); volume(solid.glb((e / "engine/scene.glb").read_bytes()), solid.Y_UP, "GLB")
    boxes, mats, frames["previs"]["previs/scene.usda"] = usd(p / "previs/scene.usda"); same(boxes, mats, "USD"); volume(solid.usd(p / "previs/scene.usda"), solid.Y_UP, "USD")
    near(boxes["SphereLight"][0], LIGHT, "USD light position"); near(boxes["SphereLight"][1], (0, -1, 0), "USD light direction"); near(boxes["Camera"][0], CAMERA, "USD camera position")
    for root, path in ((s, "stage/layout.dxf"), (b, "bim/scene.dxf")):
        found, frames["stage" if root is s else "bim"][path] = dxf(root / path)
        for ident, box in solids.items():
            hits = [p for p in found if not fits(p, box)]; need(len(hits) == 1, f"DXF {path} has {len(hits)} bodies like", ident)
        volume(solid.dxf(root / path), solid.Z_UP, "DXF")
    boxes, mats, frames["bim"]["bim/scene.ifc"] = ifc(b / "bim/scene.ifc"); same(boxes, mats, "IFC"); volume(solid.ifc(b / "bim/scene.ifc"), solid.Z_UP, "IFC")
    at, focus, ids, frames["stage"]["stage/rig.mvr"] = mvr(s / "stage/rig.mvr"); near(at, LIGHT, "MVR fixture position"); near(focus, FOCUS, "MVR focus position"); need(ids == {"key-light"}, "MVR fixture identity is", ids)
    sources = []
    for kind, root in roots.items():
        timing(root, want); sources.append(identity(root, kind, frames[kind]))
        listed = {a["objectId"]: a["effective"] for a in json.loads((root / "materials.json").read_text())["assignments"]}
        for ident, material in MATERIAL.items(): need(listed.get(ident) == material, "materials.json", ident, "is", listed.get(ident))
    need(all(x == sources[0] for x in sources), "the four packages have different sources"); need(extras["revision"] == sources[0]["sceneRevision"], "GLB is from another revision")
    need(set(solids) <= set(sources[0]["ids"]), "package details miss an object")
    return sources[0]

def swap(path, *pairs):
    text = path.read_text()
    for a, b in pairs:
        if a not in text: raise SystemExit(f"inactive fault: {path.name} has no {a!r}")
        text = text.replace(a, b)
    path.write_text(text)
def edit_glb(path, change):
    data = path.read_bytes(); n = int.from_bytes(data[12:16], "little"); doc = json.loads(data[20:20 + n]); change(doc); body = json.dumps(doc).encode(); body += b" " * (-len(body) % 4)
    path.write_bytes(data[:8] + (len(data) - n + len(body)).to_bytes(4, "little") + len(body).to_bytes(4, "little") + data[16:20] + body + data[20 + n:])
def edit_dxf(path, change):
    doc = ezdxf.readfile(path); doc.dxfversion = "R2000"; change(doc); doc.saveas(path)  # R12 would lose the units
def edit_rig(path, change):
    with zipfile.ZipFile(path) as z: files = {i: z.read(i) for i in z.namelist()}
    change(files)
    with zipfile.ZipFile(path, "w") as z: [z.writestr(k, v) for k, v in files.items()]
def rig_text(*pairs):
    def change(files):
        text = files["GeneralSceneDescription.xml"].decode()
        for a, b in pairs:
            if a not in text: raise SystemExit(f"inactive fault: the rig has no {a!r}")
            text = text.replace(a, b)
        files["GeneralSceneDescription.xml"] = text.encode()
    return change
def nodes(f): return lambda doc: [f(n) for n in doc["nodes"] if "translation" in n]
def millimetres(n): n["translation"] = [v * 1000 for v in n["translation"]]; n["scale"] = [v * 1000 for v in n["scale"]]
def mirrored(n): n["translation"][2] *= -1
def flip(doc):
    for e in doc.modelspace().query("3DFACE"):
        for k in ("vtx0", "vtx1", "vtx2", "vtx3"): x, y, z = e.dxf.get(k); e.dxf.set(k, (x, -y, z))
def drop_stand(doc):
    for e in list(doc.modelspace().query("3DFACE")):
        if all(4 <= e.dxf.get(k)[0] <= 6 and 2.5 <= e.dxf.get(k)[1] <= 3.5 for k in ("vtx0", "vtx1", "vtx2", "vtx3")) and max(e.dxf.get(k)[0] for k in ("vtx0", "vtx1", "vtx2", "vtx3")) == 6: doc.modelspace().delete_entity(e)
def drop_prim(path, prim):
    layer = Sdf.Layer.FindOrOpen(str(path)); parent = layer.GetPrimAtPath(prim).nameParent; del parent.nameChildren[Sdf.Path(prim).name]; layer.Save()
def rewrite_info(path, change): info = json.loads(path.read_text()); change(info); path.write_text(json.dumps(info))
def frame_lie(info): next(f for f in info["files"] if f["path"] == "previs/scene.usda")["frame"]["metresPerUnit"] = 1

# Name, the refusal that has to follow, and how B is broken. `a` holds revision A's folders.
FAULTS = [
    ("GLB in millimetres", "GLB graphic position", lambda r, a: edit_glb(r["engine"] / "engine/scene.glb", nodes(millimetres))),
    ("GLB mirrored front to back", "GLB graphic position", lambda r, a: edit_glb(r["engine"] / "engine/scene.glb", nodes(mirrored))),
    ("GLB material renamed", "GLB graphic material", lambda r, a: edit_glb(r["engine"] / "engine/scene.glb", lambda d: d["materials"][2]["extras"].update(materialId="oak"))),
    ("GLB aperture of the other revision", "GLB frame volume", lambda r, a: (shutil.copy(a["engine"] / "engine/scene.glb", r["engine"] / "engine/scene.glb"), edit_glb(r["engine"] / "engine/scene.glb", lambda d: [n["translation"].__setitem__(0, 4) for n in d["nodes"] if n.get("extras", {}).get("id") == "speaker"]))),
    ("USD says metres", "USD", lambda r, a: swap(r["previs"] / "previs/scene.usda", ("metersPerUnit = 0.01", "metersPerUnit = 1"))),
    ("USD says Z up", "USD", lambda r, a: swap(r["previs"] / "previs/scene.usda", ('upAxis = "Y"', 'upAxis = "Z"'))),
    ("GLB turned the other way", "GLB turned-sign", lambda r, a: edit_glb(r["engine"] / "engine/scene.glb", lambda d: [n["rotation"].__setitem__(3, -n["rotation"][3]) for n in d["nodes"] if n.get("extras", {}).get("id") == "turned-sign"])),
    ("USD turns in another axis order", "USD turned-sign", lambda r, a: swap(r["previs"] / "previs/layout.usda", ("xformOp:rotateXYZ", "xformOp:rotateZYX"))),
    ("USD moves before it turns", "USD turned-sign position", lambda r, a: swap(r["previs"] / "previs/layout.usda", ('["xformOp:translate", "xformOp:rotateXYZ"', '["xformOp:rotateXYZ", "xformOp:translate"'))),
    ("USD layer not found", "USD layer missing", lambda r, a: swap(r["previs"] / "previs/scene.usda", ("./lights.usda", "./light.usda"))),
    ("USD solid missing", "USD has no stand", lambda r, a: drop_prim(r["previs"] / "previs/layout.usda", "/Scene/Layout/stand")),
    ("DXF in millimetres", "DXF stage/layout.dxf", lambda r, a: edit_dxf(r["stage"] / "stage/layout.dxf", lambda d: d.header.__setitem__("$INSUNITS", 4))),
    ("DXF mirrored", "DXF stage/layout.dxf", lambda r, a: edit_dxf(r["stage"] / "stage/layout.dxf", flip)),
    ("DXF solid missing", "DXF bim/scene.dxf", lambda r, a: edit_dxf(r["bim"] / "bim/scene.dxf", drop_stand)),
    ("IFC in millimetres", "IFC graphic position", lambda r, a: swap(r["bim"] / "bim/scene.ifc", ("IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)", "IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.)"))),
    ("IFC opening not cut", "IFC frame volume", lambda r, a: (r["bim"] / "bim/scene.ifc").write_text("\n".join(l for l in (r["bim"] / "bim/scene.ifc").read_text().split("\n") if "IFCRELVOIDSELEMENT" not in l))),
    ("IFC material renamed", "material is oak", lambda r, a: swap(r["bim"] / "bim/scene.ifc", ("'MaterialId',$,IFCIDENTIFIER('plywood')", "'MaterialId',$,IFCIDENTIFIER('oak')"))),
    ("MVR mirrored", "MVR fixture position", lambda r, a: edit_rig(r["stage"] / "stage/rig.mvr", rig_text(("-3000.000000,3000.000000}", "3000.000000,3000.000000}")))),
    ("MVR fixture file missing", "MVR fixture file missing", lambda r, a: edit_rig(r["stage"] / "stage/rig.mvr", lambda f: f.pop(next(k for k in f if k.endswith(".gdtf"))))),
    ("cue time of the other revision", "cue time", lambda r, a: shutil.copy(a["stage"] / "timing/cue-sheet.csv", r["stage"] / "timing/cue-sheet.csv")),
    ("cue one frame late", "cue frame", lambda r, a: swap(r["bim"] / "timing/cue-sheet.csv", (",48,24,", ",49,24,"))),
    ("sound at the old position", "sound position", lambda r, a: shutil.copy(a["engine"] / "timing/sound-sources.csv", r["engine"] / "timing/sound-sources.csv")),
    ("recording digest changed", "recording digest", lambda r, a: swap(r["previs"] / "timing/sound-sources.csv", ("0" * 64, "1" * 64))),
    ("details state wrong units", "another frame", lambda r, a: rewrite_info(r["previs"] / "package-info.json", frame_lie)),
    ("one pack from another revision", "different sources", lambda r, a: rewrite_info(r["stage"] / "package-info.json", lambda i: i["source"].update(sceneRevision=1))),
    ("a file is not listed", "list other files", lambda r, a: (r["bim"] / "extra.txt").write_text("x")),
]

def unpack(directory, revision, to):
    roots = {}
    for kind in KINDS:
        roots[kind] = to / kind
        with zipfile.ZipFile(directory / f"{kind}-{revision}.zip") as z:
            if any(Path(n).is_absolute() or ".." in Path(n).parts for n in z.namelist()): raise SystemExit("unsafe path in archive")
            z.extractall(roots[kind])
    return roots

def main():
    parser = argparse.ArgumentParser(description=__doc__); parser.add_argument("directory", type=Path); parser.add_argument("--self-test", action="store_true"); parser.add_argument("--report", type=Path)
    args = parser.parse_args(); report = {"tolerances": {"lengthM": TOLERANCE, "volumeM3": VOLUME, "time": "exact"}, "readers": {"usd": list(Usd.GetVersion()), "ifcopenshell": ifcopenshell.version, "ezdxf": ezdxf.__version__}, "revisions": {}, "refused": []}
    with tempfile.TemporaryDirectory() as tmp:
        tmp = Path(tmp); roots = {r: unpack(args.directory, r, tmp / r) for r in REVISIONS}
        for revision, want in REVISIONS.items():
            source = check(roots[revision], want); source.pop("ids")
            report["revisions"][revision] = {"expected": want, "source": source, "archives": {k: sha256((args.directory / f"{k}-{revision}.zip").read_bytes()).hexdigest() for k in KINDS}}
        need(report["revisions"]["A"]["source"]["snapshotSha256"] != report["revisions"]["B"]["source"]["snapshotSha256"], "A and B state the same snapshot")
        for i, (name, reason, damage) in enumerate(FAULTS if args.self_test else []):
            broken = {k: Path(shutil.copytree(v, tmp / f"fault-{i}" / k)) for k, v in roots["B"].items()}; damage(broken, roots["A"])
            try: check(broken, REVISIONS["B"])
            except (Wrong, SystemExit) as error:
                if reason not in str(error): raise SystemExit(f"{name}: refused for another reason: {error}")
                report["refused"].append({"fault": name, "by": str(error)})
            else: raise SystemExit(f"{name}: not noticed")
    text = json.dumps(report, indent=2) + "\n"; print(text)
    if args.report: args.report.write_text(text)

if __name__ == "__main__": main()
