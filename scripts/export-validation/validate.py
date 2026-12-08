"""Reproducible independent checks, including negative controls. No provider or network access."""
import copy
from io import BytesIO
import json
from pathlib import Path
import sys
import tempfile
import zipfile
import shutil
import pygltflib
from pypdf import PdfReader, PdfWriter
from pypdf.errors import PdfReadError
from pypdf.generic import DecodedStreamObject
from pxr import Sdf, Usd, UsdGeom
from core import Suite, load, require
from documents import snapshot, manifests, csv_checks, all_pdfs, scale_pdf
from geometry import glb, dxf, usd, usd_errors, usdz

root = Path(sys.argv[1]) / "contracts"
suite = Suite()
scene = load(root / "scene-snapshot.json")
suite.run("Scene JSON schema, hierarchy, materials, shots and canonical metres", lambda: snapshot(scene))
suite.run("Actual contributor manifest sizes, references and material metadata", lambda: manifests(root,scene))
suite.run("CSV independent parsing, quoting, grouping, Unicode and professional units", lambda: csv_checks(root))
suite.run("PDF all production writers, pages, fonts, provenance, table and shot pagination", lambda: all_pdfs(root))
for units in ["metric","imperial"]:
    suite.run(f"PDF physical geometry and {units} scale bar", lambda u=units: scale_pdf(root/f"scale-{u}.pdf",u))
suite.run("GLB decoded triangles, volume, normals, world poses, materials and bounds", lambda: glb(root/"engine/scene.glb",scene))
suite.run("Collision GLB boxes and wedge decoded volume, world poses and bounds", lambda: glb(root/"engine/collision.glb",scene,True))
suite.run("DXF audit and compound world-pose bounds in metre Z-up coordinates", lambda:dxf(root/"stage/layout.dxf",scene))
suite.run("OpenUSD native validation, world poses, bounds, cameras and lights", lambda: usd(root,scene))
for name in ["chair","chair-copy"]:
    suite.run(f"USDZ original fixture copied through production contributor: {name}",
              lambda n=name: usdz(root/f"models/{n}.usdz",load(root/"copy-contract.json")["sourceSha256"]))

for label, mutate in [
    ("negative dimensions",lambda s:s["objects"][0]["size"].update(width=-8)),
    ("duplicate object ID",lambda s:s["objects"].append(copy.deepcopy(s["objects"][0]))),
    ("missing parent",lambda s:s["objects"][1].update(parentId="missing")),
    ("parent cycle",lambda s:s["objects"][0].update(parentId="flat")),
    ("missing palette entry",lambda s:s["objects"][0].update(material="missing")),
    ("missing camera",lambda s:s["settings"]["lens-film"]["shots"][0].update(cameraId="missing")),
]:
    corrupt=copy.deepcopy(scene);mutate(corrupt)
    suite.run("Reject JSON "+label,lambda s=corrupt:snapshot(s),rejects=True)
manifest=load(root/"engine/manifest.json")
for label, mutate in [
    ("missing mesh",lambda m:m["objects"][0].update(mesh="models/missing.glb")),
    ("unit drift",lambda m:m.update(units="millimetres")),
    ("axis drift",lambda m:m.update(upAxis="Z")),
    ("changed pose",lambda m:m["objects"][0]["position_m"].update(y=200)),
]:
    corrupt=copy.deepcopy(manifest);mutate(corrupt)
    suite.run("Reject manifest "+label,lambda m=corrupt:manifests(root,scene,m),rejects=True)
with tempfile.TemporaryDirectory() as tmp:
    directory=Path(tmp)
    for label,text in [("duplicate-key",'{"id":1,"id":2}'),("nonfinite",'{"x":NaN}')]:
        path=directory/(label+".json");path.write_text(text)
        suite.run("Reject JSON "+label,lambda p=path:load(p),rejects=True)
    # The strict CSV oracle must detect a metric-to-mm regression even though the file parses.
    with (root/"bim/schedule.csv").open(newline="") as stream:
        wrong_units=stream.read().replace("0.500,0.500,0.900","500.000,500.000,900.000")
    suite.run("Reject CSV dimension unit drift",lambda:csv_checks(root,wrong_units),rejects=True)
    reader=PdfReader(root/"scale-metric.pdf",strict=True)
    page=reader.pages[0]
    contents=page.get_contents().get_data()
    # Change content coordinates, preserving a well-formed PDF and its text/metadata.
    stream=DecodedStreamObject();stream.set_data(b"q 2 0 0 2 0 0 cm\n"+contents+b"\nQ")
    from pypdf.generic import NameObject
    page[NameObject("/Contents")]=stream
    writer=PdfWriter();writer.add_page(page);writer.add_metadata(reader.metadata)
    path=directory/"wrong-scale.pdf"
    with path.open("wb") as file:writer.write(file)
    suite.run("Reject PDF doubled physical scale despite valid structure/text",lambda:scale_pdf(path,"metric"),rejects=True)
    def truncated_pdf():
        try:PdfReader(BytesIO(b"%PDF-1.7\ntruncated"),strict=True)
        except PdfReadError as error:raise ValueError(str(error)) from error
    suite.run("Reject truncated PDF",truncated_pdf,rejects=True)
    # Composition can succeed while dropping missing sublayers: native validation must catch it.
    for label,author in [
        ("missing sublayer",lambda stage:stage.GetRootLayer().subLayerPaths.append("absent.usda")),
        ("missing asset",lambda stage:UsdGeom.Xform.Define(stage,"/Root/Missing").GetPrim().CreateAttribute("source",Sdf.ValueTypeNames.Asset).Set(Sdf.AssetPath("absent.glb"))),
    ]:
        path=directory/(label.replace(" ","-")+".usda")
        stage=Usd.Stage.CreateNew(str(path));root_prim=UsdGeom.Xform.Define(stage,"/Root");stage.SetDefaultPrim(root_prim.GetPrim())
        UsdGeom.SetStageMetersPerUnit(stage,1);UsdGeom.SetStageUpAxis(stage,"Y");author(stage);stage.GetRootLayer().Save()
        suite.run("Reject USD "+label,lambda p=path:usd_errors(p),rejects=True)
    # Re-ZIP is still a readable ZIP but breaks USDZ storage/alignment requirements.
    path=directory/"compressed.usdz"
    with zipfile.ZipFile(root/"models/chair.usdz") as source,zipfile.ZipFile(path,"w",zipfile.ZIP_DEFLATED) as target:
        for name in source.namelist():target.writestr(name,source.read(name))
    suite.run("Reject compressed/misaligned USDZ",lambda:usdz(path),rejects=True)
    for label,collision,mutate in [
        ("lost orientation",False,lambda d:setattr(next(n for n in d.nodes if n.extras.get("id")=="flat"),"rotation",[0,0,0,1])),
        ("opposing normals",False,lambda d:None),
        ("wedge replaced by box",True,lambda d:setattr(next(n for n in d.nodes if n.extras.get("objectId")=="wedge"),"mesh",0)),
    ]:
        source=root/("engine/collision.glb" if collision else "engine/scene.glb")
        document=pygltflib.GLTF2().load_binary(str(source));mutate(document)
        if label=="opposing normals":
            import struct
            payload=bytearray(document.binary_blob());offset=document.bufferViews[1].byteOffset
            for index in range(72):
                value=struct.unpack_from("<f",payload,offset+index*4)[0]
                struct.pack_into("<f",payload,offset+index*4,-value)
            document.set_binary_blob(bytes(payload))
        path=directory/(label.replace(" ","-")+".glb");document.save_binary(str(path))
        suite.run("Reject GLB "+label,lambda p=path,c=collision:glb(p,scene,c),rejects=True)
    bad_root=directory/"bad-usd";shutil.copytree(root,bad_root)
    path=bad_root/"previs/layout.usda"
    stage=Usd.Stage.Open(str(path));stage.GetPrimAtPath("/Scene/Layout/flat").GetAttribute("xformOp:rotateXYZ").Set((0,0,0));stage.GetRootLayer().Save()
    suite.run("Reject USD lost compound orientation",lambda:usd(bad_root,scene),rejects=True)
    import ezdxf
    document=ezdxf.readfile(root/"stage/layout.dxf");document.units=4
    path=directory/"millimetres.dxf";document.saveas(path)
    suite.run("Reject DXF unit conversion drift",lambda:dxf(path,scene),rejects=True)

ok=suite.report(root.parent/"independent-report.json")
print(f"{len(suite.results)} independent cases; {sum(not x['pass'] for x in suite.results)} failures")
sys.exit(0 if ok else 1)
