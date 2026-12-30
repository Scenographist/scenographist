"""IfcOpenShell readback: schema with express rules, volumes, point samples."""
import json,sys,random,math,itertools
import numpy as np, ifcopenshell, ifcopenshell.geom, ifcopenshell.util.element, ifcopenshell.validate
from cases import R
def vol(v,f,o): t=v[f]-o; return np.einsum("ij,ij->i",t[:,0],np.cross(t[:,1],t[:,2])).sum()/6
def winding(t,p):
    a,b,c=[t[:,k]-p for k in range(3)]; la,lb,lc=[np.linalg.norm(x,axis=1) for x in (a,b,c)]
    return np.arctan2(np.einsum("ij,ij->i",a,np.cross(b,c)),la*lb*lc+np.einsum("ij,ij->i",a,b)*lc+np.einsum("ij,ij->i",b,c)*la+np.einsum("ij,ij->i",c,a)*lb).sum()/(2*math.pi)
s=ifcopenshell.geom.settings(); s.set("use-world-coords",True); res=[]
whole=ifcopenshell.geom.settings(); whole.set("use-world-coords",True); whole.set("disable-opening-subtractions",True)
print("ifcopenshell",ifcopenshell.version)
for c in json.load(open(sys.argv[1])):
    # cut: every opening. first: only the first, because the second overlaps it. refuse and whole: the wall stays whole.
    holes={"cut":c["holes"],"first":c["holes"][:1]}.get(c["ifc"],[])
    f=ifcopenshell.open(f"{sys.argv[2]}/{c['name']}/scene.ifc"); bad=[]
    lg=ifcopenshell.validate.json_logger(); ifcopenshell.validate.validate(f,lg,express_rules=True)
    for m in lg.statements: bad.append(str(m.get("attribute") or "")+" "+str(m["message"]).replace("\n"," ")[:220])
    host=[e for e in f.by_type("IfcElement") if e.Tag=="wall"][0]; voids=len(f.by_type("IfcRelVoidsElement"))
    want=c["cutVolume"] if c["ifc"]=="cut" else c["wholeVolume"]-sum(q[0]*q[1]*q[2] for _,q in holes); at=np.array([c["wpos"][0],-c["wpos"][2],c["wpos"][1]])
    if voids!=len(holes): bad.append(f"voids {voids}")
    sh=ifcopenshell.geom.create_shape(s,host); v=np.array(sh.geometry.verts).reshape(-1,3); fa=np.array(sh.geometry.faces).reshape(-1,3)
    got=vol(v,fa,at); far=max(map(abs,c["wpos"]))>1000
    if abs(got-want)>(1e-6 if not far else 1e-4): bad.append(f"volume {got:.9f} expected {want:.9f}")
    # An opening is empty space: it has no material, its own or its type's, and belongs to this wall alone.
    for o in f.by_type("IfcOpeningElement"):
        if ifcopenshell.util.element.get_material(o,should_skip_usage=False) or any(o in m.RelatedObjects for m in f.by_type("IfcRelAssociatesMaterial")): bad.append("an opening has a material")
        if [x.RelatingBuildingElement for x in o.VoidsElements]!=[host]: bad.append("an opening voids another element")
    # The wall itself, before its openings are taken out, still has the eight corners it was drawn with.
    v0=np.array(ifcopenshell.geom.create_shape(whole,host).geometry.verts).reshape(-1,3)
    for k in itertools.product((-.5,.5),repeat=3):
        p=np.array(c["wpos"])+np.array(R(c["wrot"]))@(np.array(k)*c["wall"])
        if np.linalg.norm(v0-[p[0],-p[2],p[1]],axis=1).min()>1e-6: bad.append("a wall corner moved"); break
    rnd=random.Random(c["name"]); M=np.array(R(c["wrot"])); w=np.array(c["wall"]); miss=n=0
    while n<300:
        l=np.array([rnd.uniform(-.6,.6)*x for x in w])
        if min([abs(abs(l[k])-w[k]/2) for k in range(3)]+[abs(abs(l[k]-ce[k])-q[k]/2) for ce,q in c["holes"] for k in range(3)])<1e-3: continue
        n+=1; inside=(np.abs(l)<w/2).all() and not any(all(abs(l[k]-ce[k])<q[k]/2 for k in range(3)) for ce,q in holes)
        p=np.array(c["wpos"])+M@l; miss+=(round(winding(v[fa],np.array([p[0],-p[2],p[1]])))==1)!=inside
    if miss: bad.append(f"{miss}/300 samples wrong")
    res.append({"case":c["name"],"class":host.is_a(),"voids":voids,"volume":got,"expected":want,"problems":bad})
    print(f"{c['name']:22}{host.is_a():26}{voids:3} {got:11.6f} {want:9.5f} {c['ifc']:7}{bad or 'ok'}")
json.dump(res,open(sys.argv[2]+"/ifc.json","w"),indent=1)
sys.exit(any(r["problems"] for r in res))
