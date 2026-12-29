"""Wall and opening matrix. Scenes and analytic expectations only; no product code is read."""
import itertools, json, math, sys
from fractions import Fraction as F

def obj(id, kind="box", pos=(0,0,0), size=(1,1,1), rot=(0,0,0), parent=None, **k):
    return {"id":id,"parentId":parent,"name":k.pop("name",id),"group":"set","role":"","kind":kind,"params":k.pop("params",{}),
        "position":dict(zip("xyz",pos)),"size":{"width":size[0],"height":size[1],"depth":size[2]},"rotation":dict(zip("xyz",rot)),
        "status":"blockout","provenance":k.pop("provenance","exact"),"asset":None,"material":k.pop("material",None),"notes":None,
        "visible":k.pop("visible",True),"locked":False}
def R(r):
    a,b,c=[math.radians(v) for v in r]
    X=[[1,0,0],[0,math.cos(a),-math.sin(a)],[0,math.sin(a),math.cos(a)]]
    Y=[[math.cos(b),0,math.sin(b)],[0,1,0],[-math.sin(b),0,math.cos(b)]]
    Z=[[math.cos(c),-math.sin(c),0],[math.sin(c),math.cos(c),0],[0,0,1]]
    m=lambda p,q:[[sum(p[i][k]*q[k][j] for k in range(3)) for j in range(3)] for i in range(3)]
    return m(Z,m(Y,X))
def place(wpos,wrot,local):
    m=R(wrot); return tuple(wpos[i]+sum(m[i][j]*local[j] for j in range(3)) for i in range(3))

cases=[]
# local opening: centre and size in the wall's own frame. engine: what a door does to the engine files. glass: what a window
# does to the wall that is seen; it never opens the wall a player walks into. recess: a shallow door is cut right through.
def case(name, wall, holes, wpos=(0,1.5,0), wrot=(0,0,0), engine="cut", glass="cut", ifc="cut", note="", extra=(), thick=2, door_rot=None, wallkw={}, holekw=[]):
    objs=[*extra, obj("wall","wall",wpos,wall,wrot,**wallkw)]; types=[]
    for i,(c,s) in enumerate(holes):
        kw=dict(holekw[i]) if i<len(holekw) else {}
        rot=kw.pop("rot",wrot); size=kw.pop("size",s); t=kw.pop("type","door"); types.append(t)
        objs.append(obj(f"door{i}","opening",place(wpos,wrot,c),size,rot,"wall",params={"type":t},**kw))
    cases.append({"name":name,"wall":wall,"holes":holes,"types":types,"wpos":wpos,"wrot":wrot,"engine":engine,"glass":glass,"ifc":ifc,"note":note,"thick":thick,
      "scene":{"id":"q-"+name,"projectId":"q","title":name,"discipline":"architecture","bounds":{"width":9000,"depth":9000,"height":9000},
        "revision":3,"settings":{},"objects":objs}})
W=(5,3,0.2); D=((0,-0.45,0),(1,2.1,0.2))
case("plain",W,[D])
case("along-z",(0.2,3,5),[((0,-0.45,0),(0.2,2.1,1))],thick=0)
case("yaw37",W,[D],wrot=(0,37,0),wpos=(3,1.5,-2))
case("compound",W,[((0.7,-0.45,0),(1,2.1,0.2))],wrot=(20,-35,15),wpos=(3,4,-2))
case("quarter-turned-door",W,[D],holekw=[{"rot":(0,90,0),"size":(0.2,2.1,1)}])
case("half-turned-door",W,[((1,-0.45,0),(1,2.1,0.2))],wrot=(0,33,0),holekw=[{"rot":(0,213,0)}])
case("end-full-height",W,[((-2,0,0),(1,3,0.2))])
case("end-to-floor",W,[((-2,-0.45,0),(1,2.1,0.2))])
case("full-height-middle",W,[((0.5,0,0),(1,3,0.2))])
case("top-strip",W,[((0,1,0),(5,1,0.2))])
case("two-doors",W,[((-1.2,-0.45,0),(1,2.1,0.2)),((1.2,-0.4,0),(0.8,2.2,0.2))])
case("touching-edges",W,[((-0.5,-0.45,0),(1,2.1,0.2)),((0.5,-0.45,0),(1,2.1,0.2))])
case("overlapping",W,[((-0.3,-0.45,0),(1,2.1,0.2)),((0.3,-0.2,0),(1,2.1,0.2))],ifc="first")
case("diagonal-corners",W,[((-0.5,-0.5,0),(1,1,0.2)),((0.5,0.5,0),(1,1,0.2))])
case("thicker-door",W,[((0,-0.45,0),(1,2.1,0.6))])
case("above-top",W,[((0,1,0),(1,2,0.2))],ifc="refuse")
case("misses",W,[((0,-0.45,3),(1,2.1,0.2))],engine="whole",ifc="refuse")
case("larger-than-wall",W,[((0,0,0),(6,4,0.4))],engine="whole",ifc="refuse")
case("recess",W,[((0,-0.45,0.075),(1,2.1,0.05))],ifc="refuse",engine="recess")
case("sliver-left",W,[((-2,-0.45,0),(0.99998,2.1,0.2))],note="10 micrometre pier at the end")
case("turned-10",W,[D],engine="whole",ifc="refuse",holekw=[{"rot":(0,10,0)}])
GLASS={"type":"window"}; PANE=((0,0.3,0),(1.2,1.1,0.2))
case("window",W,[PANE],holekw=[GLASS])
case("window-along-z",(0.2,3,5),[((0,0.3,0.6),(0.2,1.1,1.2))],thick=0,holekw=[GLASS])
case("window-compound",W,[((-0.8,0.3,0),(1.2,1.1,0.2))],wrot=(20,-35,15),wpos=(3,4,-2),holekw=[GLASS])
case("window-quarter-turned",W,[PANE],holekw=[{**GLASS,"rot":(0,90,0),"size":(0.2,1.1,1.2)}])
case("window-thicker",W,[((0,0.3,0.1),(1.2,1.1,0.6))],holekw=[GLASS])
case("window-niche",W,[((0,0.3,0.05),(1.2,1.1,0.1))],glass="whole",ifc="refuse",holekw=[GLASS])
case("window-turned-10",W,[PANE],glass="whole",ifc="refuse",holekw=[{**GLASS,"rot":(0,10,0)}])
case("window-hidden",W,[PANE],glass="whole",ifc="whole",holekw=[{**GLASS,"visible":False}])
case("window-end-full-height",W,[((2,0,0),(1,3,0.2))],holekw=[GLASS])
case("window-larger-than-wall",W,[((0,0,0),(6,4,0.4))],glass="whole",ifc="refuse",holekw=[GLASS])
case("window-far",W,[PANE],wpos=(-4000,1.5,4000),wrot=(0,37,0),holekw=[GLASS])
case("window-beside-door",W,[((-1,-0.45,0),(1,2.1,0.2)),((1,0.3,0),(1.2,1.1,0.2))],wrot=(0,-50,0),holekw=[{},GLASS])
case("window-over-door-edge",W,[((0,-0.45,0),(1,2.1,0.2)),((0.6,0.2,0),(1,1.1,0.2))],ifc="first",holekw=[{},GLASS])
case("window-inside-door",W,[((0,-0.45,0),(1,2.1,0.2)),((0,0,0),(0.4,0.5,0.2))],ifc="first",holekw=[{},GLASS])
case("windows-overlapping",W,[((-0.3,0,0),(1,1,0.2)),((0.3,0.4,0),(1,1,0.2))],ifc="first",holekw=[GLASS,GLASS])
case("windows-around-solid",(5,3,0.2),[((0,1,0),(3,0.5,0.2)),((0,-1,0),(3,0.5,0.2)),((-1.25,0,0),(0.5,1.5,0.2)),((1.25,0,0),(0.5,1.5,0.2))],holekw=[GLASS]*4,note="a piece of wall hangs free in the middle")
case("far",W,[D],wpos=(4000,1.5,-4000),wrot=(0,37,0))
case("square-plan",(2,3,2),[((0,-0.45,0),(1,2.1,2))])
case("material-on-door",W,[D],holekw=[{"material":"oak"}],wallkw={"material":"steel"})
case("nested",W,[D],wpos=(3,2.5,-2),wrot=(0,30,0),wallkw={"parent":None},extra=[obj("deck","platform",(3,0.5,-2),(8,1,6),(0,30,0),params={"deckThickness":0.1})])
cases[-1]["scene"]["objects"][1]["parentId"]="deck"
case("twelve",(20,3,0.2),[((-9+i*1.6,-0.45,0),(0.9,2.1,0.2)) for i in range(12)])
case("hidden-door",W,[D],engine="whole",ifc="whole",holekw=[{"visible":False}])
case("tilted-wall-90",W,[D],wrot=(90,0,0),wpos=(0,3,0))

def volume(c, holes):
    """Exact volume of the wall less the union of these holes, clipped to the wall (rational arithmetic)."""
    q=lambda v:F(str(v)); w=[q(v) for v in c["wall"]]; t=c["thick"]
    hs=[]
    for ce,s in holes:
        lo=[max(-w[i]/2,q(ce[i])-q(s[i])/2) for i in range(3)]; hi=[min(w[i]/2,q(ce[i])+q(s[i])/2) for i in range(3)]
        hs.append((lo,hi))
    ax=[sorted({-w[i]/2,w[i]/2,*[h[k][i] for h in hs for k in (0,1)]}) for i in range(3)]
    v=F(0)
    for i,j,k in itertools.product(*[range(len(a)-1) for a in ax]):
        m=[(ax[n][x]+ax[n][x+1])/2 for n,x in enumerate((i,j,k))]
        if not any(all(h[0][n]<m[n]<h[1][n] for n in range(3)) for h in hs):
            v+=(ax[0][i+1]-ax[0][i])*(ax[1][j+1]-ax[1][j])*(ax[2][k+1]-ax[2][k])
    return float(v)
for c in cases:
    c["cutVolume"]=volume(c,c["holes"]); c["wholeVolume"]=float(F(str(c["wall"][0]))*F(str(c["wall"][1]))*F(str(c["wall"][2])))
    # The two solids of an engine package: the wall that is seen, and the wall that stops a player.
    doors=[] if c["engine"]=="whole" else [h for h,t in zip(c["holes"],c["types"]) if t=="door"]
    if c["engine"]=="recess": doors=[((ce[0],ce[1],0),(s[0],s[1],c["wall"][2])) for ce,s in doors]
    panes=[] if c["glass"]=="whole" else [h for h,t in zip(c["holes"],c["types"]) if t=="window"]
    c["solids"]={k:{"holes":h,"volume":volume(c,h)} for k,h in (("scene",doors+panes),("collision",doors))}
if __name__=="__main__": json.dump(cases,open(sys.argv[1],"w"),indent=1); print(len(cases))
