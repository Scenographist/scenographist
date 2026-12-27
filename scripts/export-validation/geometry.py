"""Decode actual geometry with pygltflib and OpenUSD; independent pose/volume oracle."""
import hashlib
import itertools
import math
from pathlib import Path, PurePosixPath
import struct
import tempfile
import zipfile
import pygltflib
import ezdxf
from pxr import Gf, Sdf, Usd, UsdGeom, UsdShade, UsdValidation
from core import require, near, load


def rotate(p, angles):
    x,y,z = p
    a,b,c = [math.radians(angles[k]) for k in "xyz"]
    y,z = y*math.cos(a)-z*math.sin(a), y*math.sin(a)+z*math.cos(a)
    x,z = x*math.cos(b)+z*math.sin(b), -x*math.sin(b)+z*math.cos(b)
    return [x*math.cos(c)-y*math.sin(c), x*math.sin(c)+y*math.cos(c), z]


def bounds(obj, scale=1):
    size = [obj["size"][k] for k in ["width","height","depth"]]
    center = [obj["position"][k] for k in "xyz"]
    pts = [[(v+p)*scale for v,p in zip(rotate([a*b for a,b in zip(sign,size)], obj["rotation"]), center)]
           for sign in itertools.product([-.5,.5], repeat=3)]
    return [min(p[i] for p in pts) for i in range(3)], [max(p[i] for p in pts) for i in range(3)]


def glb(path, scene, collision=False):
    doc = pygltflib.GLTF2().load_binary(str(path))
    require(doc.asset.version == "2.0" and doc.extras["units"] == "metres" and doc.extras["upAxis"] == "Y", "GLB units/version")
    blob = doc.binary_blob()
    def accessor(index):
        a = doc.accessors[index]; v = doc.bufferViews[a.bufferView]
        require(a.componentType in [5126,5123], "unexpected component type")
        fmt = "f" if a.componentType == 5126 else "H"
        width = {"VEC3":3,"SCALAR":1}[a.type]
        stride = v.byteStride or struct.calcsize("<"+fmt*width)
        values = [struct.unpack_from("<"+fmt*width, blob, (v.byteOffset or 0)+(a.byteOffset or 0)+i*stride) for i in range(a.count)]
        require(all(math.isfinite(x) for p in values for x in p), "nonfinite vertex")
        return values
    expected = {o["id"]: o for o in scene["objects"] if o["visible"] and o["kind"] not in
                (["camera","fixture","lighting_position","opening","figure","seating_block","rigging_point","cable","standing_area"] if collision else ["part","world"])}
    require(len(doc.nodes) == len(expected) and doc.scenes[doc.scene].nodes == list(range(len(doc.nodes))), "flat world-pose root membership")
    triangles = 0
    for node in doc.nodes:
        identity = node.extras["objectId" if collision else "id"]
        require(identity in expected and not node.children, "GLB hierarchy duplicates or unexpected nesting")
        source = expected.pop(identity)
        near(node.translation, [source["position"][k] for k in "xyz"])
        near(node.scale, [source["size"][k] for k in ["width","height","depth"]])
        primitive = doc.meshes[node.mesh].primitives[0]
        pts = accessor(primitive.attributes.POSITION)
        indices = [v[0] for v in accessor(primitive.indices)] if primitive.indices is not None else list(range(len(pts)))
        require(len(indices)%3 == 0 and all(0 <= i < len(pts) for i in indices), "invalid triangle indices")
        normals = accessor(primitive.attributes.NORMAL) if primitive.attributes.NORMAL is not None else None
        volume = 0
        for offset in range(0,len(indices),3):
            i,j,k = indices[offset:offset+3]; a,b,c = [pts[n] for n in [i,j,k]]
            ab = [b[n]-a[n] for n in range(3)]; ac = [c[n]-a[n] for n in range(3)]
            cross = [ab[1]*ac[2]-ab[2]*ac[1],ab[2]*ac[0]-ab[0]*ac[2],ab[0]*ac[1]-ab[1]*ac[0]]
            require(sum(v*v for v in cross) > 1e-12, "degenerate triangle")
            if normals:
                require(sum(x*y for x,y in zip(cross,normals[i])) > 0, "normal opposes winding")
                near([sum(x*x for x in normals[i])], [1])
            volume += sum(a[n]*(b[(n+1)%3]*c[(n+2)%3]-b[(n+2)%3]*c[(n+1)%3]) for n in range(3))/6
        near([volume], [.5 if collision and source["kind"] == "ramp" else 1])
        # Decode quaternion with Gf rather than reuse the writer's Euler helper.
        x,y,z,w = node.rotation
        rotation = Gf.Rotation(Gf.Quatd(w,Gf.Vec3d(x,y,z)))
        actual = [rotation.TransformDir(Gf.Vec3d(*[v*s for v,s in zip(p,node.scale)]))+Gf.Vec3d(*node.translation) for p in pts]
        lo,hi = bounds(source)
        near([min(p[i] for p in actual) for i in range(3)],lo,1e-5)
        near([max(p[i] for p in actual) for i in range(3)],hi,1e-5)
        if not collision:
            require(node.extras["provenance"] == source["provenance"], "GLB source provenance")
            if source["material"]:
                material = doc.materials[primitive.material]
                require(material.extras["materialId"] == source["material"], "GLB palette binding")
                palette = next(m for m in scene["settings"]["parts-materials"]["materials"] if m["id"] == source["material"])
                require(material.name == palette["name"] and material.pbrMetallicRoughness.metallicFactor == palette["metalness"], "GLB material identity/properties")
                near([material.pbrMetallicRoughness.roughnessFactor],[palette["roughness"]])
                srgb=[int(palette["color"][i:i+2],16)/255 for i in [1,3,5]]
                linear=[c/12.92 if c<=.04045 else ((c+.055)/1.055)**2.4 for c in srgb]
                near(material.pbrMetallicRoughness.baseColorFactor,[*linear,1],1e-6)
        triangles += len(indices)//3
    require(not expected, "GLB missing objects")
    return {"nodes": len(doc.nodes),"submittedTriangles":triangles,"axes":"right-handed Y-up metres"}


def dxf(path, scene, evidence=None):
    document=ezdxf.readfile(path)
    audit=document.audit()
    require(not audit.errors and not audit.fixes,"DXF needs parser repairs")
    require(document.units==6,"DXF INSUNITS must be metres")
    faces=list(document.modelspace().query("3DFACE"))
    objects=[o for o in scene["objects"] if o["visible"] and o["kind"] not in ["part","world"]]
    require(len(faces)==6*len(objects),"DXF face/object count")
    measured = {"format.revision": [1009, int(document.dxfversion.removeprefix("AC"))],
                "units.insunits": [6, document.units], "geometry.faces": [6*len(objects), len(faces)],
                "audit.errors": [0, len(audit.errors)], "audit.repairs": [0, len(audit.fixes)]}
    # This writer emits six faces per object in scene order, with no block/assembly semantics.
    for index,obj in enumerate(objects):
        pts=[]
        for face in faces[index*6:(index+1)*6]:
            require(face.dxf.layer==("EXACT" if obj["provenance"]=="exact" else "VISUAL_ONLY"),"DXF source provenance layer")
            pts.extend([list(face.dxf.get("vtx"+str(i))) for i in range(4)])
        lo,hi=bounds(obj)
        for side, operation, expected in (("min", min, [lo[0],-hi[2],lo[1]]), ("max", max, [hi[0],-lo[2],hi[1]])):
            actual = [operation(p[i] for p in pts) for i in range(3)]
            near(actual, expected, 2e-6)
            if evidence is not None:
                for axis, want, got in zip("xyz", expected, actual):
                    measured[f"bounds.object-{index}.{side}-{axis}"] = [want, got]
    if evidence is not None:
        evidence.update(measured)
    return {"faces":len(faces),"axes":"X=scene X,Y=-scene Z,Z=scene Y","units":"metres"}


VALIDATORS = ["usdValidation:CompositionErrorTest", "usdValidation:AttributeTypeMismatch",
    "usdUtilsValidators:MissingReferenceValidator", "usdGeomValidators:StageMetadataChecker",
    "usdUtilsValidators:UsdzPackageValidator", "usdUtilsValidators:PackageEncapsulationValidator",
    "usdUtilsValidators:RootPackageValidator"]


def usd_errors(path):
    stage = Usd.Stage.Open(str(path))
    require(bool(stage), "USD stage did not open")
    registry = UsdValidation.ValidationRegistry()
    validators = [registry.GetOrLoadValidatorByName(n) for n in VALIDATORS]
    require(all(validators), "required OpenUSD validators unavailable")
    errors = UsdValidation.ValidationContext(validators).Validate(stage)
    # No errors, warnings or unknown/reference failures hidden from the result.
    require(not errors, "; ".join(e.GetErrorAsString() for e in errors))
    return stage


USD_INPUTS = ("previs/assets.usda", "previs/cameras.usda", "previs/layout.usda", "previs/lights.usda",
              "film-cameras.usda", "models/chair.glb", "models/chair-copy.glb")


def verify_usd_dependencies(root, stages):
    resolved = set()
    for stage in stages:
        resolved.update(Path(layer.realPath).resolve() for layer in stage.GetUsedLayers() if not layer.anonymous)
        for prim in stage.Traverse():
            for attr in prim.GetAttributes():
                if attr.GetTypeName() not in (Sdf.ValueTypeNames.Asset, Sdf.ValueTypeNames.AssetArray):
                    continue
                value = attr.Get()
                if value is None:
                    continue
                for asset in [value] if isinstance(value, Sdf.AssetPath) else value:
                    require(bool(asset.resolvedPath), "USD receipt dependency did not resolve")
                    resolved.add(Path(asset.resolvedPath).resolve())
    expected = {root.resolve() / path for path in (*USD_INPUTS, "previs/scene.usda")}
    require(resolved == expected, "USD receipt dependency set differs from the fixture")


def usd(root, scene, evidence=None):
    stage = usd_errors(root / "previs/scene.usda")
    require(UsdGeom.GetStageMetersPerUnit(stage) == .01 and UsdGeom.GetStageUpAxis(stage) == "Y", "USD cm/Y up")
    require(str(stage.GetDefaultPrim().GetPath()) == "/Scene", "USD default prim")
    cache = UsdGeom.BBoxCache(Usd.TimeCode.Default(), ["default","render"])
    bound_index = 0
    for obj in scene["objects"]:
        if not obj["visible"] or obj["kind"] in ["fixture","camera"]:
            continue
        prim = stage.GetPrimAtPath("/Scene/Layout/"+obj["id"].replace("-","_"))
        require(bool(prim), "missing USD layout prim")
        box = cache.ComputeWorldBound(prim).ComputeAlignedRange();lo,hi=bounds(obj,100)
        got_lo, got_hi = list(box.GetMin()), list(box.GetMax())
        near(got_lo,lo,1e-3);near(got_hi,hi,1e-3)
        require(prim.GetAttribute("scenographist:provenance").Get() == obj["provenance"], "USD provenance")
        if evidence is not None:
            for side, want, got in (("min", lo, got_lo), ("max", hi, got_hi)):
                for axis, expected, actual in zip("xyz", want, got):
                    evidence[f"bounds.object-{bound_index}.{side}-{axis}"] = [expected, actual]
            bound_index += 1
    cubes = [p for p in stage.Traverse() if p.IsA(UsdGeom.Cube)]
    cameras = [p for p in stage.Traverse() if p.IsA(UsdGeom.Camera)]
    lights = [p for p in stage.Traverse() if p.GetTypeName() == "SphereLight"]
    require(len(cubes)==6 and len(cameras)==1 and len(lights)==2, "USD prim counts")
    camera = UsdGeom.Camera(cameras[0]);near([camera.GetFocalLengthAttr().Get(),camera.GetFocusDistanceAttr().Get()],[35,600])
    near([camera.GetHorizontalApertureAttr().Get(),camera.GetVerticalApertureAttr().Get()],[24.89,24.89/2.39],1e-4)
    transforms = UsdGeom.XformCache()
    for light in lights:
        obj = next(o for o in scene["objects"] if o["id"] == light.GetAttribute("scenographist:id").Get())
        at = transforms.GetLocalToWorldTransform(light).ExtractTranslation()
        near(list(at),[obj["position"][k]*100 for k in "xyz"],1e-3)
        direction = transforms.GetLocalToWorldTransform(light).TransformDir(Gf.Vec3d(0,0,-1)).GetNormalized()
        aim = Gf.Vec3d(*[obj["params"]["focus"][k]-obj["position"][k] for k in "xyz"]).GetNormalized()
        near(list(direction),list(aim),2e-6)
        near([light.GetAttribute("inputs:shaping:cone:angle").Get()],[13])
    for identity, material_id in [("deck","oak"),("chair","steel")]:
        prim = stage.GetPrimAtPath("/Scene/Layout/"+identity)
        require(prim.GetAttribute("scenographist:materialId").Get()==material_id,"USD material preview ID")
        material=next(m for m in scene["settings"]["parts-materials"]["materials"] if m["id"]==material_id)
        srgb=[int(material["color"][i:i+2],16)/255 for i in [1,3,5]]
        linear=[c/12.92 if c<=.04045 else ((c+.055)/1.055)**2.4 for c in srgb]
        near(list(prim.GetAttribute("primvars:displayColor").Get()[0]),linear,1e-6)
    standalone = usd_errors(root / "film-cameras.usda")
    require(str(standalone.GetDefaultPrim().GetPath()) == "/Cameras" and len([p for p in standalone.Traverse() if p.IsA(UsdGeom.Camera)]) == 1, "Film camera wrapper")
    if evidence is not None:
        verify_usd_dependencies(root, (stage, standalone))
        header = (root / "previs/scene.usda").read_bytes().splitlines()[0].decode("ascii")
        major, minor = map(int, header.removeprefix("#usda ").split("."))
        evidence.update({
            "format.major": [1, major], "format.minor": [0, minor],
            "units.metres-per-unit": [.01, UsdGeom.GetStageMetersPerUnit(stage)],
            "axes.y-up": [1, int(UsdGeom.GetStageUpAxis(stage) == "Y")],
            "scene.cubes": [6, len(cubes)], "scene.cameras": [1, len(cameras)], "scene.lights": [2, len(lights)],
        })
    return {"validators":VALIDATORS,"layoutPrims":len(cubes),"cameras":len(cameras),"lights":len(lights)}


def usdz(path, expected_sha=None, evidence=None):
    data=Path(path).read_bytes()
    if expected_sha:
        require(hashlib.sha256(data).hexdigest()==expected_sha,"USDZ copy changed source bytes")
    with zipfile.ZipFile(path) as archive:
        names=archive.namelist()
        require(len(names)==len(set(names)) and names[0].endswith((".usda",".usdc",".usd")),"USDZ root member/order")
        require(archive.testzip() is None,"USDZ CRC failure")
        if evidence is not None:
            header = archive.read(names[0]).splitlines()[0].decode("ascii")
            major, minor = map(int, header.removeprefix("#usda ").split("."))
            evidence.update({"format.root-major": [1, major], "format.root-minor": [0, minor],
                             "archive.members": [1, len(names)]})
        for entry in archive.infolist():
            p=PurePosixPath(entry.filename)
            require(not p.is_absolute() and ".." not in p.parts and "\\" not in entry.filename,"USDZ unsafe path")
            require(entry.compress_type==zipfile.ZIP_STORED and not entry.flag_bits&1,"USDZ must be uncompressed and unencrypted")
            name_len,extra_len=struct.unpack_from("<HH",data,entry.header_offset+26)
            require((entry.header_offset+30+name_len+extra_len)%64==0,"USDZ member is not 64-byte aligned")
    stage=usd_errors(path)
    require(UsdGeom.GetStageMetersPerUnit(stage)==1 and UsdGeom.GetStageUpAxis(stage)=="Y","USDZ fixture axes/units")
    cube=stage.GetPrimAtPath("/Reference/Box")
    box=UsdGeom.BBoxCache(Usd.TimeCode.Default(),["default"]).ComputeWorldBound(cube).ComputeAlignedRange()
    near(list(box.GetMin()),[-1,-.5,-1.5]);near(list(box.GetMax()),[1,.5,1.5])
    material,_=UsdShade.MaterialBindingAPI(cube).ComputeBoundMaterial()
    require(bool(material) and str(material.GetPath())=="/Reference/Material","USDZ material binding lost")
    if evidence is not None:
        evidence.update({"units.metres-per-unit": [1, UsdGeom.GetStageMetersPerUnit(stage)],
                         "axes.y-up": [1, int(UsdGeom.GetStageUpAxis(stage) == "Y")]})
        for side, want, got in (("min", [-1,-.5,-1.5], list(box.GetMin())), ("max", [1,.5,1.5], list(box.GetMax()))):
            for axis, expected, actual in zip("xyz", want, got):
                evidence[f"bounds.model.{side}-{axis}"] = [expected, actual]
    return {"archiveMembers":names,"boundsM":[[-1,-.5,-1.5],[1,.5,1.5]],"sourceSha256":hashlib.sha256(data).hexdigest()}
