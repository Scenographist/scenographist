"""Reads GLB files without a glTF library and compares each wall with its exact solid. No product code."""
import json, struct, sys, math, random
import numpy as np
from cases import R
TY={"SCALAR":1,"VEC3":3}; CT={5126:"<f4",5123:"<u2",5125:"<u4"}
def read(p):
    b=open(p,"rb").read(); m,v,n=struct.unpack_from("<4sII",b); assert m==b"glTF" and v==2 and n==len(b)
    jl,jt=struct.unpack_from("<II",b,12); assert jt==0x4E4F534A; d=json.loads(b[20:20+jl])
    bl,bt=struct.unpack_from("<II",b,20+jl); assert bt==0x4E4942; blob=b[28+jl:28+jl+bl]
    def acc(i):
        a=d["accessors"][i]; bv=d["bufferViews"][a["bufferView"]]; k=TY[a["type"]]
        x=np.frombuffer(blob,CT[a["componentType"]],a["count"]*k,bv.get("byteOffset",0)+a.get("byteOffset",0)).reshape(-1,k).astype(float)
        return x,a
    return d,acc
def quat(q):
    x,y,z,w=q; return np.array([[1-2*(y*y+z*z),2*(x*y-z*w),2*(x*z+y*w)],[2*(x*y+z*w),1-2*(x*x+z*z),2*(y*z-x*w)],[2*(x*z-y*w),2*(y*z+x*w),1-2*(x*x+y*y)]])
def world(d):
    par={c:i for i,n in enumerate(d["nodes"]) for c in n.get("children",[])}
    def M(i):
        n=d["nodes"][i]; m=np.eye(4); m[:3,:3]=quat(n.get("rotation",[0,0,0,1]))@np.diag(n.get("scale",[1,1,1])); m[:3,3]=n.get("translation",[0,0,0])
        return M(par[i])@m if i in par else m
    return M
def tris(d,acc,i,problems):
    out=[]
    for pr in d["meshes"][d["nodes"][i]["mesh"]]["primitives"]:
        P,a=acc(pr["attributes"]["POSITION"])
        lo,hi=P.min(0),P.max(0)
        if np.abs(lo-a["min"]).max()>1e-7 or np.abs(hi-a["max"]).max()>1e-7: problems.append(f"accessor bounds declared {a['min']}..{a['max']}, actual {lo.tolist()}..{hi.tolist()}")
        idx=acc(pr["indices"])[0].astype(int).ravel() if "indices" in pr else np.arange(len(P))
        t=P[idx].reshape(-1,3,3); out.append(t)
        if "NORMAL" in pr["attributes"]:
            N=acc(pr["attributes"]["NORMAL"])[0][idx].reshape(-1,3,3); c=np.cross(t[:,1]-t[:,0],t[:,2]-t[:,0])
            if (np.linalg.norm(c,axis=1)<1e-14).any(): problems.append("degenerate triangle")
            if (np.einsum("ij,ikj->ik",c,N)<=0).any(): problems.append("normal opposes winding")
    return np.concatenate(out)
vol=lambda t:np.einsum("ij,ij->i",t[:,0],np.cross(t[:,1],t[:,2])).sum()/6
def edges(t):
    q=np.round(t/1e-7).astype(np.int64); n={}
    for a in q:
        for k in range(3):
            u,v=tuple(a[k]),tuple(a[(k+1)%3]); n[(u,v)]=n.get((u,v),0)+1
    return sum(1 for (u,v),c in n.items() if n.get((v,u),0)!=c)
def winding(t,p):
    a,b,c=[t[:,k]-p for k in range(3)]; la,lb,lc=[np.linalg.norm(x,axis=1) for x in (a,b,c)]
    return np.arctan2(np.einsum("ij,ij->i",a,np.cross(b,c)),la*lb*lc+np.einsum("ij,ij->i",a,b)*lc+np.einsum("ij,ij->i",b,c)*la+np.einsum("ij,ij->i",c,a)*lb).sum()/(2*math.pi)
def main(cf,out):
    res=[]
    for c in json.load(open(cf)):
        rnd=random.Random(c["name"]); bad=[]; M_=np.array(R(c["wrot"])); w=np.array(c["wall"]); at=np.array(c["wpos"])
        cut=c["engine"] in("cut","recess"); th=c["thick"]
        def solid(l):
            if (np.abs(l)>w/2).any(): return False
            if not cut: return True
            for ce,s in c["holes"]:
                ok=[abs(l[k]-ce[k])<s[k]/2 for k in range(3) if k!=th or c["engine"]!="recess"]
                if c["engine"]=="recess" and all(ok): return False
                if c["engine"]!="recess" and all(ok): return False
            return True
        margin=1e-3
        pts=[]
        while len(pts)<400:
            l=np.array([rnd.uniform(-.6,.6)*x for x in w])
            planes=[abs(abs(l[k])-w[k]/2) for k in range(3)]+[abs(abs(l[k]-ce[k])-s[k]/2) for ce,s in c["holes"] for k in range(3)]
            if min(planes)>margin: pts.append(l)
        want=c["cutVolume"] if c["engine"]=="cut" else c["wholeVolume"]
        if c["engine"]=="recess": ce,s=c["holes"][0]; want=c["wholeVolume"]-s[0]*s[1]*w[2]
        row={"case":c["name"],"expected":want}
        d,acc=read(f"{out}/{c['name']}/scene.glb"); M=world(d)
        n=[i for i,x in enumerate(d["nodes"]) if x.get("extras",{}).get("id")=="wall"]; assert len(n)==1
        t=tris(d,acc,n[0],bad); m=M(n[0]); tw=t@m[:3,:3].T+m[:3,3]; row["glb"]=float(vol(tw-at))
        if edges(t): bad.append(f"{edges(t)} unmatched edges")
        miss=sum((round(winding(tw,at+M_@l))==1)!=solid(l) for l in pts)
        if miss: bad.append(f"{miss}/400 sample points wrong in scene.glb")
        for i,x in enumerate(d["nodes"]):
            e=x.get("extras",{})
            if e.get("kind")=="opening" and (c["engine"] in("cut","recess"))!=("mesh" not in x): bad.append("door drawn/not drawn wrongly")
            if e.get("kind")=="opening" and "opensWall" in e and e["opensWall"]!="wall": bad.append("host id")
        d,acc=read(f"{out}/{c['name']}/collision.glb"); M=world(d); vs=0; parts=[]
        for i,x in enumerate(d["nodes"]):
            if x["extras"]["objectId"]!="wall": continue
            m=M(i); tw=tris(d,acc,i,bad)@m[:3,:3].T+m[:3,3]; parts.append(tw); vs+=float(vol(tw-at))
        row["collision"]=vs; row["pieces"]=len(parts)
        miss=sum((sum(round(winding(p,at+M_@l)) for p in parts)==1)!=solid(l) for l in pts)
        if miss: bad.append(f"{miss}/400 sample points wrong in collision.glb")
        tol=2e-6*max(1,want)*(50 if max(map(abs,c["wpos"]))>1000 else 1)
        for k in("glb","collision"):
            if abs(row[k]-want)>tol: bad.append(f"{k} volume {row[k]:.9f} expected {want:.9f}")
        row["problems"]=bad; res.append(row); print(f"{c['name']:22}{want:10.5f}{row['glb']:11.6f}{vs:11.6f} {len(parts):3} {bad or 'ok'}")
    json.dump(res,open(f"{out}/glb.json","w"),indent=1); sys.exit(any(r["problems"] for r in res))
if __name__=="__main__": main(*sys.argv[1:])
