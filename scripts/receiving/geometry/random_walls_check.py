"""Judge the exported walls with Shapely's exact area, Pixar's USD, ezdxf and trimesh. Shares no code with the writers."""
import json, math, sys, os, numpy as np, trimesh, ezdxf
from collections import Counter
from shapely.geometry import Point, box
from shapely.ops import unary_union
from pxr import Usd, UsdGeom, Gf
d = sys.argv[1]; worst = 0; rng = np.random.default_rng(1)
def R(r):
    x, y, z = [math.radians(r[k]) for k in "xyz"]; c, s = math.cos, math.sin
    X = np.array([[1,0,0],[0,c(x),-s(x)],[0,s(x),c(x)]]); Y = np.array([[c(y),0,s(y)],[0,1,0],[-s(y),0,c(y)]]); Z = np.array([[c(z),-s(z),0],[s(z),c(z),0],[0,0,1]])
    return Z @ Y @ X
def tri(polys):
    a = [(p[0], p[i], p[i+1]) for p in polys for i in range(1, len(p)-1)]
    return np.array(a, float)
def measure(polys, digits):
    t = tri(polys); vol = np.einsum("ij,ij->i", t[:,0], np.cross(t[:,1], t[:,2])).sum() / 6
    q = np.round(t * 10**digits).astype(np.int64); _, idx = np.unique(q.reshape(-1,3), axis=0, return_inverse=True); f = idx.reshape(-1,3); N = f.max()+1
    e = np.concatenate([f[:,[0,1]], f[:,[1,2]], f[:,[2,0]]]); e = e[e[:,0] != e[:,1]]
    fwd, rev = np.sort(e[:,0]*N+e[:,1]), np.sort(e[:,1]*N+e[:,0])
    return vol, bool(np.array_equal(fwd, rev)), t
def inside_face(t, pt, normal):
    """How many triangles looking along normal hold the point."""
    m = np.cross(t[:,1]-t[:,0], t[:,2]-t[:,0]); L = np.linalg.norm(m, axis=1); m = m / L[:,None]
    ok = (m @ normal > .999) & (np.abs(np.einsum("ij,ij->i", pt-t[:,0], m)) < 1e-3)
    for i in range(3): ok &= np.einsum("ij,ij->i", np.cross(t[:,(i+1)%3]-t[:,i], pt-t[:,i]), m) >= 0
    return int(ok.sum())
def one(k):
    worst = bad = 0
    j = json.load(open(f"{d}/{k}.json")); W, H, T = j["W"], j["H"], j["T"]
    left = box(-W/2, -H/2, W/2, H/2).difference(unary_union([box(*r) for r in j["rects"]])); want = left.area * T
    full = box(-W/2, -H/2, W/2, H/2); loose = sum(box(*r).area for r in j['rects'] if box(*r).intersection(full).area == 0) * T  # beside the wall: drawn as their own boxes
    m = R(j["rotation"]); pos = np.array([j["position"][a] for a in "xyz"])
    got = {}
    faces = [[np.array([v.x, v.z, -v.y]) for v in (f.dxf.vtx0, f.dxf.vtx1, f.dxf.vtx2, f.dxf.vtx3)] for f in ezdxf.readfile(f"{d}/{k}.dxf").modelspace().query("3DFACE")]
    faces = [f[:3] if np.array_equal(f[2], f[3]) else f for f in faces]; got["dxf"] = (faces, 5)
    st = Usd.Stage.Open(f"{d}/{k}.usda"); meshes = [p for p in st.Traverse() if p.IsA(UsdGeom.Mesh)]; assert len(meshes) == 1
    g = UsdGeom.Mesh(meshes[0]); x = UsdGeom.Xformable(meshes[0]).ComputeLocalToWorldTransform(0); mpu = UsdGeom.GetStageMetersPerUnit(st)
    pts = [np.array(x.Transform(Gf.Vec3d(*map(float, p)))) * mpu for p in g.GetPointsAttr().Get()]; idx = list(g.GetFaceVertexIndicesAttr().Get()); at = 0; f = []
    for c in g.GetFaceVertexCountsAttr().Get(): f.append([pts[i] for i in idx[at:at+c]]); at += c
    got["usd"] = (f, 4)
    sc = trimesh.load(f"{d}/{k}.glb", process=False); w = [n for n in sc.graph.nodes_geometry]; tris = []
    for n in w:
        tf, gn = sc.graph[n]; mesh = sc.geometry[gn].copy(); mesh.apply_transform(tf); tris += [list(t) for t in mesh.triangles]
    got["glb"] = (tris, 3)
    ext = got["usd"]; e2 = np.array(g.GetExtentAttr().Get()); P = np.array(g.GetPointsAttr().Get()); assert np.allclose([P.min(0), P.max(0)], e2, atol=1e-6)
    row = [f"{k:2d} n={j['n']:3d} faces={len(faces):6d} MB=" + "/".join(f"{os.path.getsize(f'{d}/{k}.{t}')/1e6:.1f}" for t in ("glb","dxf","usda"))]
    probes = [(rng.uniform(-W/2, W/2), rng.uniform(-H/2, H/2)) for _ in range(40)]
    for name, (polys, digits) in got.items():
        vol, closed, t = measure(polys, digits); aim = want if name == 'usd' else want + loose; err = abs(vol-aim)/aim; worst = max(worst, err)
        hits = True
        if True:
            for s, y in probes:
                if left.boundary.distance(Point(s, y)) < 1e-2: continue
                loc = np.array([T/2, y, s] if j["alongZ"] else [s, y, T/2]); nor = m @ np.array([1,0,0] if j["alongZ"] else [0,0,1])
                hits &= inside_face(t, m @ loc + pos, nor) == (1 if left.contains(Point(s, y)) else 0)
        ok = err < 2e-5 and hits and (closed or name == "glb"); bad += not ok
        row.append(f"{name} err={err:.1e} closed={closed} holes={'ok' if hits else 'WRONG'}{'' if ok else '  <-- BAD'}")
    return " | ".join(row), worst, bad
if __name__ == "__main__":
    from multiprocessing import Pool
    with Pool(4) as pool:
        w = b = 0
        for r, x, y in pool.imap(one, range(24)): print(r, flush=True); w = max(w, x); b += y
    print(f"24 walls in three formats, {b} wrong, largest volume error {w:.1e}")
    sys.exit(1 if b else 0)
