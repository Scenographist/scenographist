"""Compares every object's corners in GLB, IFC, DXF and USD with the source scene, within 0.1 mm."""
import json,itertools,hashlib,sys,numpy as np
from cases import R
import glb_check as G, ezdxf, ifcopenshell, ifcopenshell.geom
from pxr import Usd,UsdGeom
d=sys.argv[1]; s=json.load(open(d+"/scene.json")); vis=[o for o in s["objects"] if o["visible"]]
def corners(o,conv=lambda p:p):
    m=np.array(R([o["rotation"][k] for k in "xyz"])); h=np.array([o["size"][k] for k in("width","height","depth")])/2; p=np.array([o["position"][k] for k in "xyz"])
    return np.array([conv(p+m@(h*np.array(q))) for q in itertools.product((-1,1),repeat=3)])
Z=lambda p:np.array([p[0],-p[2],p[1]])
def worst(a,b): return max(min(np.linalg.norm(x-y) for y in b) for x in a)
rep={}
doc,acc=G.read(d+"/scene.glb"); M=G.world(doc); g={n["extras"]["id"]:i for i,n in enumerate(doc["nodes"]) if "id" in n.get("extras",{})}
rep["glb"]={o["id"]:worst(corners(o),(acc(0)[0]@M(g[o["id"]])[:3,:3].T+M(g[o["id"]])[:3,3])) for o in vis}
assert len(g)==len(vis); names=[n["name"] for n in doc["nodes"]]; print("glb names unique ignoring case",len({n.lower() for n in names})==len(names))
f=ifcopenshell.open(d+"/scene.ifc"); st=ifcopenshell.geom.settings(); st.set("use-world-coords",True); e={x.Tag:x for x in f.by_type("IfcElement")}; assert len(e)==len(vis)
print("ifc guid unique",len({x.GlobalId for x in f.by_type("IfcRoot")})==len(f.by_type("IfcRoot")),"names",all(e[o["id"]].Name.startswith(o["name"]) for o in vis))
rep["ifc"]={}
for o in vis:
    if o["kind"]=="ramp": continue
    try: v=np.array(ifcopenshell.geom.create_shape(st,e[o["id"]]).geometry.verts).reshape(-1,3); rep["ifc"][o["id"]]=worst(corners(o,Z),v)
    except Exception as x: rep["ifc"][o["id"]]=str(x)[:60]
dx=ezdxf.readfile(d+"/scene.dxf"); fc=list(dx.modelspace().query("3DFACE")); assert len(fc)==6*len(vis); rep["dxf"]={o["id"]:worst(corners(o,Z),np.array([list(q.dxf.get(f"vtx{k}")) for q in fc[i*6:i*6+6] for k in range(4)])) for i,o in enumerate(vis)}
stg=Usd.Stage.Open(d+"/usd/scene.usda"); xc=UsdGeom.XformCache(); u=UsdGeom.GetStageMetersPerUnit(stg); rep["usd"]={}
for p in stg.Traverse():
    if p.IsA(UsdGeom.Cube):
        i=p.GetAttribute("scenographist:id").Get(); o=[x for x in vis if x["id"]==i][0]; m=np.array(xc.GetLocalToWorldTransform(p)); 
        rep["usd"][i]=worst(corners(o),np.array([(np.array([*np.array(q)/2,1])@m)[:3]*u for q in itertools.product((-1,1),repeat=3)]))
print("usd prims",len(rep["usd"]),len(vis),"up",UsdGeom.GetStageUpAxis(stg),"mpu",u)
for k,v in rep.items():
    w=sorted(((x,i) for i,x in v.items() if not isinstance(x,str)),reverse=True)[:3]; print(k,len(v),[(i,f"{x:.2e} m") for x,i in w],[ (i,x) for i,x in v.items() if isinstance(x,str)])
bad=[(k,i,x) for k,v in rep.items() for i,x in v.items() if isinstance(x,str) or x>1e-4]
for n in("scene.glb","collision.glb","scene.ifc","scene.dxf"):
    a,b=n.split("."); same=open(f"{d}/{n}","rb").read()==open(f"{d}/{a}.again.{b}","rb").read(); print(n,"repeat bytes equal",same); bad+=[] if same else [n]
json.dump(rep,open(d+"/result.json","w"),indent=1); print("over 0.1 mm or changed:",bad or 0); sys.exit(bool(bad))
