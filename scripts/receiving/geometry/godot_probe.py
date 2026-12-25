"""Writes physics point queries for Godot (w) or compares its answers with the exact solid (r)."""
import json,random,sys,numpy as np
from cases import R
mode,root=sys.argv[1:]; C=json.load(open(root+"/cases.json")); P=[];W={}
for c in C:
    rnd=random.Random("g"+c["name"]); w=np.array(c["wall"]); M=np.array(R(c["wrot"])); pts=[];want=[]
    while len(pts)<200:
        l=np.array([rnd.uniform(-.6,.6)*x for x in w])
        if min([abs(abs(l[k])-w[k]/2) for k in range(3)]+[abs(abs(l[k]-ce[k])-s[k]/2) for ce,s in c["holes"] for k in range(3)])<5e-3: continue
        ins=(np.abs(l)<w/2).all(); ks=[k for k in range(3) if c["engine"]!="recess" or k!=2]
        if c["engine"] in("cut","recess"): ins=ins and not any(all(abs(l[k]-ce[k])<s[k]/2 for k in ks) for ce,s in c["holes"])
        pts.append((np.array(c["wpos"])+M@l).tolist()); want.append(bool(ins))
    P.append({"name":c["name"],"points":pts}); W[c["name"]]=want
if mode=="w": json.dump(P,open(root+"/points.json","w"))
else:
    g=json.load(open(root+"/godot.json")); bad={k:sum(a!=b for a,b in zip(g[k],W[k])) for k in W}; print("godot",len(C),"cases,",{k:v for k,v in bad.items() if v} or "all agree", sum(map(len,W.values())),"points")
    sys.exit(any(bad.values()))
