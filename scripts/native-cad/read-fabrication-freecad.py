"""Run with the Python bundled with FreeCAD and its library on PYTHONPATH."""
import FreeCAD
import Import
import Part

import hashlib
import json
import math
import sys
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile


def read(root, name, expected_volume, analytic):
    path = root / (name + ".step")
    manifest = json.loads((root / (name + "-manifest.json")).read_text())
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    assert digest == manifest["stepSha256"], "STEP digest"
    recipe = root / (name + "-recipe.json")
    assert hashlib.sha256(recipe.read_bytes()).hexdigest() == manifest["recipeSha256"], "recipe digest"
    assert manifest["units"] == "mm", "authored units"
    doc = FreeCAD.newDocument("Readback")
    try:
        Import.insert(str(path), doc.Name)
        doc.recompute()
        roots = doc.RootObjects
        assert len(roots) == 1, [item.Label for item in roots]
        assembly = roots[0]
        assert hasattr(assembly, "Group"), "receiver flattened assembly"
        child_labels = [item.Label for item in assembly.Group]
        # Root shape traversal also works for App::Link repeats without
        # counting the unplaced shared definition as a third occurrence.
        shape = Part.getShape(assembly, "", needSubElement=False, refine=False)
        solids = sorted(shape.Solids, key=lambda solid: solid.CenterOfMass.x)
        assert len(solids) == 2, "occurrence count"
        records = []
        for i, solid in enumerate(solids):
            assert solid.isValid(), "invalid receiver solid"
            assert abs(solid.Volume - expected_volume) < 0.001, solid.Volume
            bounds = solid.BoundBox
            dimensions = [bounds.XLength, bounds.YLength, bounds.ZLength]
            assert all(abs(a - b) < 1e-6 for a, b in zip(dimensions, [200, 10, 100])), dimensions
            center = solid.CenterOfMass
            assert abs(center.x - i * 300) < 1e-6, center
            diameters = [2 * face.Surface.Radius for face in solid.Faces if isinstance(face.Surface, Part.Cylinder)]
            if analytic:
                assert diameters and all(abs(d - 20) < 1e-6 for d in diameters), diameters
            else:
                assert not diameters, "faceted control contained a cylinder"
            records.append({"volumeMm3": solid.Volume, "boundsMm": dimensions,
                            "centroidMm": [center.x, center.y, center.z], "analyticDiametersMm": diameters})
        return {"file": path.name, "sha256": digest, "expectedVolumeMm3": expected_volume,
                "rootLabel": assembly.Label, "childLabels": child_labels, "occurrences": records}
    finally:
        FreeCAD.closeDocument(doc.Name)


def rig_readback(root):
    path = root / "native-rig.step"
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    manifest = json.loads((root / "manifest.json").read_text())
    assert digest == manifest["stepSha256"]
    assert hashlib.sha256((root / "recipe.json").read_bytes()).hexdigest() == manifest["recipeSha256"]
    doc = FreeCAD.newDocument("RigReadback")
    try:
        Import.insert(str(path), doc.Name)
        doc.recompute()
        assert len(doc.RootObjects) == 1
        assembly = doc.RootObjects[0]
        assert len(assembly.Group) == 3
        group = next(item for item in assembly.Group if item.TypeId == "App::Part")
        assert len(group.Group) == 1
        nested = group.Group[0]
        translation = tuple(nested.Placement.Base)
        assert all(abs(a - b) < 1e-6 for a, b in zip(translation, (250, -1500, 750)))
        # Compare transformed basis columns to the independently constructed
        # Rz Ry Rx, conjugated by the turn from scene to STEP, (x, y, z) -> (x, -z, y).
        x, y, z = map(math.radians, (20, 30, 40))
        cx, sx, cy, sy, cz, sz = math.cos(x), math.sin(x), math.cos(y), math.sin(y), math.cos(z), math.sin(z)
        authored = [[cz*cy, cz*sy*sx-sz*cx, cz*sy*cx+sz*sx],
                    [sz*cy, sz*sy*sx+cz*cx, sz*sy*cx-cz*sx],
                    [-sy, cy*sx, cy*cx]]
        matrix = nested.Placement.Rotation.toMatrix()
        axis_map = [(0, 1), (2, -1), (1, 1)]  # file axis -> (scene axis, sign)
        for row in range(3):
            for col in range(3):
                assert abs(getattr(matrix, f"A{row + 1}{col + 1}") - axis_map[row][1] * axis_map[col][1] * authored[axis_map[row][0]][axis_map[col][0]]) < 1e-10
        shape = Part.getShape(assembly, "", needSubElement=False, refine=False)
        solids = sorted(shape.Solids, key=lambda solid: solid.CenterOfMass.x)
        assert len(solids) == 3 and all(solid.isValid() for solid in solids)
        plate_volume = (500 * 400 - math.pi * 100 ** 2) * 20
        plate_area = 2 * (500 * 400 - math.pi * 100 ** 2) + 2 * (500 + 400) * 20 + 2 * math.pi * 100 * 20
        results = []
        for i, solid in enumerate(solids):
            expected_volume, expected_area = (600 * 300 * 100, 540000) if i == 0 else (plate_volume, plate_area)
            assert abs(solid.Volume - expected_volume) < 0.001
            assert abs(solid.Area - expected_area) < 0.001
            cylinders = [2 * face.Surface.Radius for face in solid.Faces if isinstance(face.Surface, Part.Cylinder)]
            assert (not cylinders if i == 0 else cylinders and all(abs(value - 200) < 1e-6 for value in cylinders))
            results.append({"volumeMm3": solid.Volume, "surfaceAreaMm2": solid.Area,
                            "centroidMm": list(solid.CenterOfMass), "analyticDiametersMm": cylinders})
        return {"sha256": digest, "rootLabel": assembly.Label, "nestedLabel": group.Label,
                "nestedPartLabel": nested.Label, "nestedTranslationMm": translation, "occurrences": results}
    finally:
        FreeCAD.closeDocument(doc.Name)

def frozen_take_readback(archive, expected_volume):
    with TemporaryDirectory() as directory, ZipFile(archive) as package:
        root = Path(directory)
        manifest = json.loads(package.read("manifest.json"))
        assert manifest["schema"] == "scenographist.frozen-cad-step/v1"
        assert manifest["source"]["authority"] == "owned-take-snapshot"
        assert len(manifest["instances"]) == 2 and len(manifest["definitions"]) == 1
        (root / "frozen.step").write_bytes(package.read("assembly.step"))
        (root / "frozen-recipe.json").write_bytes(package.read("recipe.json"))
        (root / "frozen-manifest.json").write_bytes(package.read("manifest.json"))
        result = read(root, "frozen", expected_volume, True)
        result["file"] = "assembly.step"
        result["archiveSha256"] = hashlib.sha256(archive.read_bytes()).hexdigest()
        result["source"] = {k: manifest["source"][k] for k in ("authority", "sceneRevision", "snapshotSha256")}
        result["instanceFeatureIds"] = [instance["featureIds"] for instance in manifest["instances"]]
        return result


root = Path(sys.argv[1])
plate = 200 * 100 * 10
exact = plate - math.pi * 10 ** 2 * 10
polygon = plate - 0.5 * 24 * 10 ** 2 * math.sin(2 * math.pi / 24) * 10
results = [read(root, "analytic", exact, True), read(root, "faceted", polygon, False)]
record = {"reader": "FreeCAD Import.insert and Part", "version": list(FreeCAD.Version()),
          "mode": "application libraries via bundled Python without GUI",
          "volumeToleranceMm3": 0.001, "lengthToleranceMm": 1e-6,
          "physicalVerification": "pending", "cases": results}
if len(sys.argv) > 2:
    record["rig"] = rig_readback(Path(sys.argv[2]))
if len(sys.argv) > 3:
    record["frozenTake"] = frozen_take_readback(Path(sys.argv[3]), exact)
(root / "freecad-readback.json").write_text(json.dumps(record, indent=2) + "\n")
print(json.dumps(record, indent=2))
