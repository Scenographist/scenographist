"""One scene with awkward rotations, names, IDs, sizes and distances. Expected poses come from here, not from the app."""
import sys
import json
from cases import obj
O=[]
rots=[(0,0,0),(0,90,0),(0,-90,0),(90,0,0),(0,0,90),(10,90,30),(20,-35,15),(180,0,0),(0,180,0),(0,270,0),(-170,100,45),(0,1e-7,0),(89.999999,45,0)]
for i,r in enumerate(rots): O.append(obj(f"rot{i}","box",(i*3-18,1.5,0),(1,2,0.5),r))
O+=[obj("a-b","box",(0,1,5)),obj("a_b","box",(2,1,5)),obj("A-b","box",(4,1,5)),obj("1st","box",(6,1,5)),obj("é木🌳","box",(8,1,5),name="Élan \"x\" <&> ' \\ 木🌳"),
 obj("tiny","box",(10,1,5),(0.0001,0.002,1e-5)),obj("huge","box",(0,50,-200),(900.123456789,100,0.3)),
 obj("far","box",(4321.123456789,12.000001,-4321.987654321),(1.000001,2,3)),obj("dup1","box",(-10,1,5),name="Same"),obj("dup2","box",(-12,1,5),name="Same"),
 obj("p0","platform",(0,.2,10),(4,.4,3),(0,30,0),params={"deckThickness":.1}),obj("p1","box",(0.5,.9,10),(1,1,1),(0,30,0),"p0"),obj("p2","box",(0.5,1.6,10),(.4,.4,.4),(15,30,5),"p1"),
 obj("ramp","ramp",(5,.5,10),(2,1,3),(0,40,0)),obj("hidden","box",(9,1,10),visible=False),obj("vis","box",(12,1,10),provenance="visual only")]
json.dump({"id":"ix","projectId":"q","title":"Interop é \"<&>'\\ 木","discipline":"architecture","bounds":{"width":9500,"depth":9500,"height":9500},"revision":9,"settings":{},"objects":O},open(sys.argv[1]+"/scene.json","w"))
