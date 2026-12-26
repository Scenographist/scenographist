"""Independent OpenCascade STEP/XDE readback of the synthetic native rig.

Test-only dependency: the repository's pinned cad-validate-requirements.txt.
This parser receipt is not a desktop application or fabrication acceptance.
"""
import argparse
from copy import deepcopy
import hashlib
import importlib.metadata
import json
import math
from pathlib import Path
import re
import tempfile
import zipfile

from OCP.BRep import BRep_Tool
from OCP.BRepAdaptor import BRepAdaptor_Surface
from OCP.BRepCheck import BRepCheck_Analyzer
from OCP.BRepGProp import BRepGProp
from OCP.GeomAbs import GeomAbs_Cylinder
from OCP.GProp import GProp_GProps
from OCP.IFSelect import IFSelect_RetDone
from OCP.STEPCAFControl import STEPCAFControl_Reader
from OCP.STEPControl import STEPControl_Reader
from OCP.TCollection import TCollection_ExtendedString
from OCP.TColStd import TColStd_SequenceOfAsciiString
from OCP.TDataStd import TDataStd_Name
from OCP.TDF import TDF_Label, TDF_LabelSequence
from OCP.TDocStd import TDocStd_Document
from OCP.TopAbs import TopAbs_FACE, TopAbs_SOLID, TopAbs_VERTEX
from OCP.TopExp import TopExp_Explorer
from OCP.TopoDS import TopoDS
from OCP.XCAFDoc import XCAFDoc_DocumentTool


def sha(data):
    return hashlib.sha256(data).hexdigest()


def near(actual, expected, tolerance, message):
    assert len(actual) == len(expected), message
    assert all(math.isfinite(a) and abs(a-b) <= tolerance for a, b in zip(actual, expected)), (message, actual, expected)


def rotation(angles):
    # Independent Rz Ry Rx construction, then conjugation with the turn onto Z up, (x, y, z) -> (x, -z, y).
    a, b, c = [math.radians(v) for v in angles]
    ca, sa, cb, sb, cc, sc = math.cos(a), math.sin(a), math.cos(b), math.sin(b), math.cos(c), math.sin(c)
    r = [[cc*cb, cc*sb*sa-sc*ca, cc*sb*ca+sc*sa], [sc*cb, sc*sb*sa+cc*ca, sc*sb*ca-cc*sa], [-sb, cb*sa, cb*ca]]
    turn = [(0, 1), (2, -1), (1, 1)]  # file axis -> (scene axis, sign)
    return [[s*t*r[i][j] for j, t in turn] for i, s in turn]


def transform(matrix, point):
    return [sum(matrix[i][j]*point[j] for j in range(3)) for i in range(3)]


def expected_solids():
    removed = math.pi*100**2*20
    volume = 500*400*20-removed
    center = [-removed*50/volume, -10, 0]  # file coordinates before occurrence placement
    area = 2*(500*400-math.pi*100**2)+2*(500+400)*20+2*math.pi*100*20
    a = [x+y for x, y in zip(transform(rotation([15, 25, 35]), center), [1000, -3000, 2000])]
    local = [x+y for x, y in zip(transform(rotation([20, 30, 40]), center), [250, -1500, 750])]
    b = [x+y for x, y in zip(transform(rotation([0, 90, 0]), local), [10000, -5000, 0])]
    return [{"id": "base-instance", "volumeMm3": 600*300*100, "areaMm2": 2*(600*300+600*100+300*100), "centroidMm": [-1000, -2050, 200]},
            {"id": "panel-a", "volumeMm3": volume, "areaMm2": area, "centroidMm": a},
            {"id": "panel-b", "volumeMm3": volume, "areaMm2": area, "centroidMm": b}]


def supplemental(root):
    results = []
    cases = [("planar-features", .178*1e9, 4.45*1e6, [(.2-.0175-.0027-.0066)/.178*1000, -.00875/.178*1000, .0865/.178*1000], []),
             ("oblique-cylinder", math.pi*120**2*300, 2*math.pi*120*(120+300), [272, -490, 204], [240, 240])]
    for identity, volume, area, center, bore in cases:
        path = root/(identity+".step")
        manifest = json.loads((root/(identity+"-manifest.json")).read_text())
        assert sha(path.read_bytes()) == manifest["stepSha256"], "supplemental STEP digest"
        assert sha((root/(identity+"-recipe.json")).read_bytes()) == manifest["recipeSha256"], "supplemental recipe digest"
        reader = STEPControl_Reader()
        assert reader.ReadFile(str(path)) == IFSelect_RetDone and reader.TransferRoots() == 1, identity
        shape = reader.OneShape()
        assert not shape.IsNull() and BRepCheck_Analyzer(shape).IsValid(), (identity, "valid boundary")
        explorer = TopExp_Explorer(shape, TopAbs_SOLID)
        assert explorer.More(), (identity, "solid missing")
        solid = explorer.Current()
        explorer.Next()
        assert not explorer.More(), (identity, "disconnected box approximation")
        mass, surface = GProp_GProps(), GProp_GProps()
        BRepGProp.VolumeProperties_s(solid, mass)
        BRepGProp.SurfaceProperties_s(solid, surface)
        c = mass.CentreOfMass()
        measured = [c.X(), c.Y(), c.Z()]
        near([mass.Mass()], [volume], .001, identity+" signed volume")
        near([surface.Mass()], [area], .001, identity+" surface area")
        near(measured, center, 1e-5, identity+" centroid")
        faces = TopExp_Explorer(solid, TopAbs_FACE)
        diameters = []
        while faces.More():
            s = BRepAdaptor_Surface(TopoDS.Face_s(faces.Current()))
            if s.GetType() == GeomAbs_Cylinder:
                diameters.append(2*s.Cylinder().Radius())
            faces.Next()
        near(diameters, bore, 1e-6, identity+" analytic diameter")
        results.append({
            "id": identity, "stepSha256": manifest["stepSha256"], "recipeSha256": manifest["recipeSha256"],
            "valid": True, "solids": 1, "volumeMm3": mass.Mass(), "areaMm2": surface.Mass(),
            "centroidMm": measured, "analyticDiametersMm": diameters,
            "expected": {"volumeMm3": volume, "areaMm2": area, "centroidMm": center, "analyticDiametersMm": bore},
        })
    return results


# The left-hand hook, measured by hand in the file's frame: X along the arm, Z up. The foot points to scene +z,
# which is file -Y; the pocket, 30 mm deep, opens at the top. Its mirror image has the same volume, area and validity.
HOOK_CORNERS = {(x, y, z) for x, y in [(0, 0), (0, -400), (1600, -400), (1600, -1000), (2000, -1000), (2000, 0)] for z in (0, 100)} \
    | {(x, y, z) for x in (200, 400) for y in (-100, -300) for z in (70, 100)}


def hand(path):
    reader = STEPControl_Reader()
    assert reader.ReadFile(str(path)) == IFSelect_RetDone and reader.TransferRoots() == 1, "hook parse"
    shape = reader.OneShape()
    assert BRepCheck_Analyzer(shape).IsValid(), "hook boundary"
    mass, corners = GProp_GProps(), set()
    BRepGProp.VolumeProperties_s(shape, mass)
    near([mass.Mass()], [1.04*.1*1e9-.2*.2*.03*1e9], .001, "hook volume")
    vertices = TopExp_Explorer(shape, TopAbs_VERTEX)
    while vertices.More():
        p = BRep_Tool.Pnt_s(TopoDS.Vertex_s(vertices.Current()))
        corners.add(tuple(round(c, 6)+0.0 for c in (p.X(), p.Y(), p.Z())))
        vertices.Next()
    assert corners == HOOK_CORNERS, "the part has the wrong hand or size"
    return {"valid": True, "corners": len(corners), "volumeMm3": mass.Mass()}


EXPECTED_OCCURRENCES = {"base-instance": ("rig", "base-def"), "panel-a": ("rig", "panel-def"), "rotated-group": ("rig", "rotated-group"), "panel-b": ("rotated-group", "panel-def")}
PLACEMENTS = {("Rig", "Base"): ([-1000, -2000, 200], [0, 0, 0]), ("Rig", "Panel"): ([1000, -3000, 2000], [15, 25, 35]),
              ("Rig", "Rotated group"): ([10000, -5000, 0], [0, 90, 0]), ("Rig", "Rotated group", "Panel"): ([250, -1500, 750], [20, 30, 40])}


def read_case(path, manifest, recipe_bytes):
    data = path.read_bytes()
    assert sha(data) == manifest["stepSha256"], "STEP digest"
    assert sha(recipe_bytes) == manifest["recipeSha256"], "recipe digest"
    recipe = json.loads(recipe_bytes)
    assert recipe["id"] == "native-rig" and recipe["revision"] == 7, "source recipe revision"
    assert manifest["source"] == {"id": "native-rig", "revision": 7, "authority": "caller-supplied-recipe-port", "frozenTake": False}, "authority must remain explicit"
    reader = STEPCAFControl_Reader()
    assert reader.ReadFile(str(path)) == IFSelect_RetDone, "STEP parse"
    lengths, angles, solids = [TColStd_SequenceOfAsciiString() for _ in range(3)]
    reader.Reader().FileUnits(lengths, angles, solids)
    assert [lengths.Value(i).ToCString() for i in range(1, lengths.Length()+1)] == ["millimetre"], "units must be millimetres"
    model = reader.Reader().WS().Model()
    occurrences, products, refs = {}, [], {}
    for i in range(1, model.NbEntities()+1):
        entity = model.Value(i)
        kind = type(entity).__name__
        if kind == "StepBasic_Product":
            products.append(entity.Id().ToCString())
        if kind == "StepRepr_NextAssemblyUsageOccurrence":
            identity = entity.Id().ToCString()
            assert identity not in occurrences, "duplicate occurrence identity"
            parent, child = entity.RelatingProductDefinition(), entity.RelatedProductDefinition()
            occurrences[identity] = (parent.Formation().OfProduct().Id().ToCString(), child.Formation().OfProduct().Id().ToCString())
            refs[identity] = {"entity": i, "parent": model.Number(parent), "child": model.Number(child)}
    assert sorted(products) == ["base-def", "panel-def", "rig", "rotated-group"], "reusable product definitions"
    assert occurrences == EXPECTED_OCCURRENCES, "assembly parent identity"
    doc = TDocStd_Document(TCollection_ExtendedString("native-step-readback"))
    assert reader.Transfer(doc), "XDE transfer"
    tool = XCAFDoc_DocumentTool.ShapeTool_s(doc.Main())
    roots = TDF_LabelSequence()
    tool.GetFreeShapes(roots)
    assert roots.Length() == 1, "one assembly root"
    seen, definition_tags = [], []

    def label_name(label):
        value = TDataStd_Name()
        assert label.FindAttribute(TDataStd_Name.GetID_s(), value), "human label retained"
        return value.Get().ToExtString()

    def walk(label, parent):
        current = (*parent, label_name(label))
        children = TDF_LabelSequence()
        tool.GetComponents_s(label, children)
        if not children.Length():
            definition_tags.append(label.Tag())
        for i in range(1, children.Length()+1):
            component = children.Value(i)
            ref = TDF_Label()
            assert tool.GetReferredShape_s(component, ref), "reusable definition reference"
            key = (*current, label_name(ref))
            assert key in PLACEMENTS and key not in seen, "named hierarchy"
            seen.append(key)
            pos, angles = PLACEMENTS[key]
            tr = tool.GetLocation_s(component).Transformation()
            near([tr.Value(i, 4) for i in [1, 2, 3]], pos, 1e-6, "parent-relative placement")
            wanted = rotation(angles)
            near([tr.Value(i+1, j+1) for i in range(3) for j in range(3)], [v for row in wanted for v in row], 1e-12, "full rotation conjugation")
            walk(ref, current)

    root = roots.Value(1)
    walk(root, ())
    assert set(seen) == set(PLACEMENTS), "all nested occurrences"
    assert len(definition_tags) == 3 and len(set(definition_tags)) == 2, "three instances reuse two actual XDE definitions"
    shape = tool.GetShape_s(root)
    assert not shape.IsNull() and BRepCheck_Analyzer(shape).IsValid(), "valid closed outward solids"
    expected = expected_solids()
    results, diameters = [], []
    explorer = TopExp_Explorer(shape, TopAbs_SOLID)
    while explorer.More():
        solid = explorer.Current()
        mass, surface = GProp_GProps(), GProp_GProps()
        BRepGProp.VolumeProperties_s(solid, mass)
        BRepGProp.SurfaceProperties_s(solid, surface)
        c = mass.CentreOfMass()
        centroid = [c.X(), c.Y(), c.Z()]
        candidates = [e for e in expected if e["id"] not in [r["id"] for r in results]]
        assert candidates, "extra solid"
        target = min(candidates, key=lambda e: sum((a-b)**2 for a, b in zip(centroid, e["centroidMm"])))
        near(centroid, target["centroidMm"], 1e-5, "world centroid / axis conversion")
        near([mass.Mass()], [target["volumeMm3"]], .001, "signed solid volume")
        near([surface.Mass()], [target["areaMm2"]], .001, "surface area including internal bore")
        results.append({"id": target["id"], "volumeMm3": mass.Mass(), "areaMm2": surface.Mass(), "centroidMm": centroid})
        faces = TopExp_Explorer(solid, TopAbs_FACE)
        while faces.More():
            surf = BRepAdaptor_Surface(TopoDS.Face_s(faces.Current()))
            if surf.GetType() == GeomAbs_Cylinder:
                diameters.append(2*surf.Cylinder().Radius())
            faces.Next()
        explorer.Next()
    assert len(results) == 3, "three solids"
    near(diameters, [200]*4, 1e-6, "two analytic half-faces per repeated bore")
    return {"stepSha256": sha(data), "valid": True, "partDefinitions": 2, "partOccurrences": 3,
            "nestedTranslationMm": [250, -1500, 750], "analyticBoreDiametersMm": diameters,
            "solids": results, "sourceRevision": 7}, refs


def validate(directory, self_test):
    root = Path(directory)
    manifest = json.loads((root/"manifest.json").read_text())
    recipe = (root/"recipe.json").read_bytes()
    path = root/"native-rig.step"
    with zipfile.ZipFile(root/"native-rig.zip") as archive:
        assert sorted(archive.namelist()) == ["assembly.step", "manifest.json", "recipe.json"], "exact archive contents"
        assert archive.testzip() is None, "archive CRC"
        assert archive.read("assembly.step") == path.read_bytes(), "archive STEP identity"
        assert archive.read("recipe.json") == recipe, "archive editable recipe identity"
        assert json.loads(archive.read("manifest.json")) == manifest, "archive manifest identity"
    baseline, _refs = read_case(path, manifest, recipe)
    rejected = []
    if self_test:
        source = path.read_text()
        # Update each mutant's checksum so these controls exercise the actual
        # independent unit/assembly/placement checks, not merely digest checks.
        parent = re.search(r"NEXT_ASSEMBLY_USAGE_OCCURRENCE\('panel-a','Panel','',(#\d+),", source).group(1)
        flattened = re.sub(r"(NEXT_ASSEMBLY_USAGE_OCCURRENCE\('panel-b','Panel','',)#\d+(,)", lambda m: m.group(1)+parent+m.group(2), source)
        mutants = [("wrong units", source.replace('SI_UNIT(.MILLI.,.METRE.)', 'SI_UNIT($,.METRE.)'), "units"),
                   ("swapped parent axes", source.replace('(250.,-1500.,750.)', '(250.,750.,-1500.)'), "placement"),
                   ("mirrored placement", source.replace('(250.,-1500.,750.)', '(250.,1500.,750.)'), "placement"),
                   ("flattened hierarchy", flattened, "assembly parent identity")]
        with tempfile.TemporaryDirectory(prefix="native-step-controls-") as temp:
            for label, text, reason in mutants:
                assert text != source, ("inactive negative control", label)
                mutant = Path(temp)/"mutant.step"
                mutant.write_text(text)
                altered = deepcopy(manifest)
                altered["stepSha256"] = sha(mutant.read_bytes())
                try:
                    read_case(mutant, altered, recipe)
                except AssertionError as error:
                    assert reason in str(error), (label, "unexpected refusal", str(error))
                    rejected.append(label)
                else:
                    raise AssertionError("negative control escaped: "+label)
        try:
            hand(root/"handed-hook-writer-1.step")
        except AssertionError as error:
            assert "wrong hand" in str(error), error  # and nothing else: it is a valid solid of the right volume
            rejected.append("mirrored part")
        else:
            raise AssertionError("mirror control escaped")
        altered = deepcopy(manifest)
        altered["recipeSha256"] = "0"*64
        try:
            read_case(path, altered, recipe)
        except AssertionError as error:
            assert str(error) == "recipe digest"
            rejected.append("recipe digest mismatch")
        else:
            raise AssertionError("recipe control escaped")
    return {"reader": "cadquery-ocp STEPCAF/XDE", "version": importlib.metadata.version("cadquery-ocp"),
            "desktopApplication": False, "structuralCertification": False, "frozenTakeAuthority": False,
            "tolerances": {"centroidMm": 1e-5, "volumeMm3": .001, "areaMm2": .001, "localTranslationMm": 1e-6, "rotationComponent": 1e-12},
            # The analytic values the readback was held to, for the #589 receipt builder.
            "expectedSolids": expected_solids(),
            "fixture": baseline, "archiveSha256": sha((root/"native-rig.zip").read_bytes()), "supplemental": supplemental(root), "handedPart": hand(root/"handed-hook.step"), "rejectedMutations": rejected}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory")
    parser.add_argument("--self-test", action="store_true")
    parser.add_argument("--report")
    args = parser.parse_args()
    output = json.dumps(validate(args.directory, args.self_test), indent=2)+"\n"
    if args.report:
        Path(args.report).write_text(output)
    print(output)
