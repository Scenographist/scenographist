"""Blender import of every case with default options. Compares each wall's volume with the exact solid."""
import bpy,json,sys,glob,os,bmesh
out={}
root=sys.argv[-1]
for p in sorted(glob.glob(root+"/*/*.glb")):
    bpy.ops.wm.read_factory_settings(use_empty=True); bpy.ops.import_scene.gltf(filepath=p); rows=[]
    for o in bpy.data.objects:
        if o.type!="MESH": continue
        b=bmesh.new(); b.from_mesh(o.data); bmesh.ops.remove_doubles(b,verts=b.verts,dist=1e-7); b.transform(o.matrix_world.to_3x3().to_4x4())
        rows.append({"id":o.get("id") or o.get("objectId"),"volume":b.calc_volume(signed=True),"at":list(o.matrix_world.translation),"bbox":[list(o.matrix_world@__import__("mathutils").Vector(c)) for c in o.bound_box]}); b.free()
    out[os.path.relpath(p,root)]={"objects":rows,"empties":[[o.name,o.get("id"),o.get("opensWall")] for o in bpy.data.objects if o.type=="EMPTY"]}
cases={c["name"]:c for c in json.load(open(sys.argv[-2]))}; wrong=[]
for path,row in out.items():
    c=cases[os.path.dirname(path)]; s=c["holes"][0][1]; want={"cut":c["cutVolume"],"whole":c["wholeVolume"],"recess":c["wholeVolume"]-s[0]*s[1]*c["wall"][2]}[c["engine"]]
    got=sum(o["volume"] for o in row["objects"] if o["id"]=="wall")
    if abs(got-want)>1e-4*want*(50 if max(map(abs,c["wpos"]))>1000 else 1): wrong.append([path,got,want])
print("blender",bpy.app.version_string,len(out),"files, wrong volumes:",wrong or 0)
json.dump({"version":bpy.app.version_string,"build":bpy.app.build_hash.decode(),"files":out},open(root+"/blender.json","w"))
sys.exit(bool(wrong))
