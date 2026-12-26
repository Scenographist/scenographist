"""The display frame of one revision, measured in every geometry file of its four packages (#543).

  python revision_check.py engine.zip previs.zip stage.zip bim.zip --aperture 2.2

Independent of the writers: volumes come from the faces in each file by the divergence theorem, and a
frame that is missing, open or still solid fails. The frame is 3 x 2 x 0.1 m with a 1.5 m high aperture.
Reading a file is not acceptance in the application that will use it.
"""
import argparse, collections, json, math, struct, sys, tempfile, zipfile
from pathlib import Path
import ezdxf, ifcopenshell, ifcopenshell.geom, numpy as np
from pxr import Usd, UsdGeom

FRAME = "display-frame"
Y_UP, Z_UP = [0, 1, 3], [0, -3, 1]  # the frame's centre in metres; the projection surface has the same size elsewhere
def measure(faces):
    """Volume, extents and whether each directed edge is met once from the other side (0.01 mm grid)."""
    six, edges, points = 0.0, collections.Counter(), []
    origin = np.array(faces[0][0], float)
    for face in faces:
        f = [np.array(p, float) for p in face]; points += f
        for a, b in zip(f, f[1:] + f[:1]):
            i, j = (tuple(np.round((p - origin) * 1e5).astype(int)) for p in (a, b)); edges[i, j] += 1; edges[j, i] -= 1
        for b, c in zip(f[1:], f[2:]): six += np.dot(f[0] - origin, np.cross(b - origin, c - origin))
    size = np.ptp(np.array(points), axis=0); centre = (np.max(points, axis=0) + np.min(points, axis=0)) / 2
    return {"m3": round(six / 6, 6), "sizeM": sorted(round(float(v), 4) for v in size), "centreM": [round(float(v), 4) + 0.0 for v in centre], "closed": not any(edges.values()), "faces": len(faces)}
def frame_of(solids, at):
    """The body of the frame's outer size in its place; a DXF names no object."""
    found = [m for m in map(measure, solids) if m["sizeM"] == [.1, 2, 3] and m["centreM"] == at]
    if len(found) != 1: raise SystemExit(f"expected one frame, found {len(found)}")
    return found[0]
def bodies(faces):
    """Split loose faces into connected bodies by shared corners."""
    parent = {}
    def root(k):
        while parent.setdefault(k, k) != k: k = parent[k]
        return k
    key = lambda p: tuple(round(v, 5) for v in p)
    for f in faces:
        for p in f[1:]: parent[root(key(p))] = root(key(f[0]))
    out = collections.defaultdict(list)
    for f in faces: out[root(key(f[0]))].append(f)
    return list(out.values())
def glb(data):
    n = struct.unpack_from("<I", data, 12)[0]; doc = json.loads(data[20:20 + n]); base = 28 + n; out = []
    def read(i, kind, width):
        a = doc["accessors"][i]; v = doc["bufferViews"][a["bufferView"]]
        return np.frombuffer(data, kind, a["count"] * width, base + v.get("byteOffset", 0) + a.get("byteOffset", 0)).reshape(-1, width)
    for node in doc["nodes"]:
        if node.get("extras", {}).get("id") != FRAME: continue
        x, y, z, w = node["rotation"]; r = np.array([[1-2*(y*y+z*z), 2*(x*y-z*w), 2*(x*z+y*w)], [2*(x*y+z*w), 1-2*(x*x+z*z), 2*(y*z-x*w)], [2*(x*z-y*w), 2*(y*z+x*w), 1-2*(x*x+y*y)]])
        part = doc["meshes"][node["mesh"]]["primitives"][0]
        p = (read(part["attributes"]["POSITION"], "<f4", 3).astype(float) * node["scale"]) @ r.T + node["translation"]
        order = read(part["indices"], "<u2", 1).ravel() if "indices" in part else range(len(p))
        p = [p[i] for i in order]; out.append([p[i:i + 3] for i in range(0, len(p), 3)])
    return out
def usd(path):
    stage = Usd.Stage.Open(str(path)); scale = UsdGeom.GetStageMetersPerUnit(stage); cache = UsdGeom.XformCache(); out = []
    for prim in stage.Traverse():
        ident = prim.GetAttribute("scenographist:id")
        if not ident or ident.Get() != FRAME: continue
        if not prim.IsA(UsdGeom.Mesh): raise SystemExit(f"the USD frame is a {prim.GetTypeName()}, so its aperture is not cut")
        mesh = UsdGeom.Mesh(prim); m = cache.GetLocalToWorldTransform(prim); p = [np.array(m.Transform(q)) * scale for q in mesh.GetPointsAttr().Get()]
        index = iter(mesh.GetFaceVertexIndicesAttr().Get()); out.append([[p[next(index)] for _ in range(k)] for k in mesh.GetFaceVertexCountsAttr().Get()])
    return out
def dxf(path):
    corners = lambda e: [tuple(e.dxf.get(k)) for k in ("vtx0", "vtx1", "vtx2", "vtx3")]
    return bodies([corners(e) for e in ezdxf.readfile(path).modelspace().query("3DFACE")])
def ifc(path):
    out, model = [], ifcopenshell.open(str(path))  # the walls are only valid while the model is held
    for wall in model.by_type("IfcWall"):
        settings = ifcopenshell.geom.settings(); settings.set("use-world-coords", True)
        g = ifcopenshell.geom.create_shape(settings, wall).geometry; v = np.array(g.verts).reshape(-1, 3); out.append([v[list(t)] for t in np.array(g.faces).reshape(-1, 3)])
    return out

def main():
    parser = argparse.ArgumentParser(description=__doc__); parser.add_argument("archives", nargs=4); parser.add_argument("--aperture", type=float, required=True)
    args = parser.parse_args(); want = (3 * 2 - args.aperture * 1.5) * .1; got = {}
    with tempfile.TemporaryDirectory() as tmp:
        for kind, archive in zip(("engine", "previs", "stage", "bim"), args.archives):
            zipfile.ZipFile(archive).extractall(Path(tmp) / kind)
        t = Path(tmp)
        got["engine/scene.glb"] = frame_of(glb((t / "engine/engine/scene.glb").read_bytes()), Y_UP)
        got["previs/scene.usda"] = frame_of(usd(t / "previs/previs/scene.usda"), Y_UP)
        got["stage/layout.dxf"] = frame_of(dxf(t / "stage/stage/layout.dxf"), Z_UP)
        got["bim/scene.dxf"] = frame_of(dxf(t / "bim/bim/scene.dxf"), Z_UP)
        got["bim/scene.ifc"] = frame_of(ifc(t / "bim/bim/scene.ifc"), Z_UP)
    bad = [k for k, m in got.items() if not math.isclose(m["m3"], want, abs_tol=1e-5) or not m["closed"]]
    print(json.dumps({"apertureM": args.aperture, "expectedM3": round(want, 6), "files": got, "wrong": bad}, indent=1)); sys.exit(bool(bad))
if __name__ == "__main__": main()
