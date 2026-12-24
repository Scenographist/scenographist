"""Checks planar CAD parts against exact arithmetic: volume, closed shell and point samples. No product code."""
import json,numpy as np
from fractions import Fraction as F
import sys
from glb_check import winding
def A(l):
    q=[(F(x),F(y)) for x,y in l]; return abs(sum(a[0]*b[1]-b[0]*a[1] for a,b in zip(q,q[1:])))/2
bad=0; errs={}; n=0
rng=np.random.default_rng(3)
def inside(p,l):
    r=False
    for (ax,ay),(bx,by) in zip(l,l[1:]):
        if (ay>p[1])!=(by>p[1]) and p[0]<(bx-ax)*(p[1]-ay)/(by-ay)+ax: r=not r
    return r
def dist(p,l):
    m=9
    for a,b in zip(l,l[1:]):
        a,b=np.array(a),np.array(b); u=b-a; t=np.clip((p-a)@u/(u@u),0,1); m=min(m,np.linalg.norm(p-a-t*u))
    return m
for r in json.load(open(sys.argv[1])):
    if "error" in r: errs.setdefault(r["error"][:70],[]).append(r["name"]); continue
    s=r["spec"]; n+=1; d=F(s["extrusion"]["distance"])
    want=(A(s["profile"]["outer"])-sum(A(h["loop"]) for h in s["profile"]["holes"]))*d-sum(A(p["loop"])*F(p["depth"]) for p in s["pockets"])
    V=np.array(r["vertices"]); T=np.array(r["triangles"]); t=V[T]; o=np.array(s["workplane"]["origin"]); u,v=map(np.array,(s["workplane"]["u"],s["workplane"]["v"])); w=np.cross(u,v)
    vol=np.einsum("ij,ij->i",t[:,0]-o,np.cross(t[:,1]-o,t[:,2]-o)).sum()/6
    e={}
    for a in T:
        for k in range(3): e[(a[k],a[(k+1)%3])]=e.get((a[k],a[(k+1)%3]),0)+1
    if any(c!=1 or e.get((b,a),0)!=1 for (a,b),c in e.items()): bad+=1; print("open",r["name"])
    if abs(vol-float(want))>1e-9 or abs(r["volume"]-float(want))>1e-9: bad+=1; print("volume",r["name"],vol,r["volume"],float(want))
    if n%10==0:
        for _ in range(40):
            p=np.array([*rng.uniform(-5,5,2),rng.uniform(-.2,1.4)*float(d)]); ls=[s["profile"]["outer"],*[h["loop"] for h in s["profile"]["holes"]],*[h["loop"] for h in s["pockets"]]]
            hs=[0,float(d),*[float(d)-q["depth"] for q in s["pockets"]]]
            if min(dist(p[:2],l) for l in ls)<1e-3 or min(abs(p[2]-h) for h in hs)<1e-3: continue
            want_in=0<p[2]<float(d) and inside(p,ls[0]) and not any(inside(p,h["loop"]) for h in s["profile"]["holes"]) and not any(inside(p,q["loop"]) and p[2]>float(d)-q["depth"] for q in s["pockets"])
            if (round(winding(t,o+u*p[0]+v*p[1]+w*p[2]))==1)!=want_in: bad+=1; print("sample",r["name"])
    if r["name"]=="issue-378": print("issue-378",vol)
print("solids",n,"bad",bad); [print(k,len(v),v[:3]) for k,v in errs.items()]
# rand143: its pocket crosses the outline. Any other refusal, or one of these accepted, is a failure.
invalid={"rand143","crossing","open","deep-pocket","hole-on-edge","hole-outside","touching-holes","nested-holes"}
refused={x for v in errs.values() for x in v}
print("valid parts refused",sorted(refused-invalid) or 0,"invalid parts accepted",sorted(invalid-refused) or 0); sys.exit(bool(bad or refused!=invalid or n!=800))
