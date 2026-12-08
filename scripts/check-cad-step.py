"""Independent OpenCascade read-back of authored custom-part STEP fixtures."""
import importlib.metadata
import json
from pathlib import Path
import sys
from OCP.STEPControl import STEPControl_Reader
from OCP.IFSelect import IFSelect_RetDone
from OCP.BRepCheck import BRepCheck_Analyzer
from OCP.BRepGProp import BRepGProp
from OCP.GProp import GProp_GProps
from OCP.TopExp import TopExp_Explorer
from OCP.TopAbs import TopAbs_SOLID, TopAbs_FACE
from OCP.Bnd import Bnd_Box
from OCP.BRepBndLib import BRepBndLib


def count(shape, kind):
    explorer = TopExp_Explorer(shape, kind)
    total = 0
    while explorer.More():
        total += 1
        explorer.Next()
    return total


def validate(directory):
    root = Path(directory)
    manifest = json.loads((root / "manifest.json").read_text())
    results = []
    for sample in manifest["results"]:
        reader = STEPControl_Reader()
        assert reader.ReadFile(str(root / sample["file"])) == IFSelect_RetDone, sample["name"]
        assert reader.TransferRoots() > 0, sample["name"]
        shape = reader.OneShape()
        assert not shape.IsNull() and BRepCheck_Analyzer(shape).IsValid(), sample["name"]
        solids, faces = count(shape, TopAbs_SOLID), count(shape, TopAbs_FACE)
        assert solids == sample["solids"] and faces == 6 * solids, sample["name"]
        properties = GProp_GProps()
        BRepGProp.VolumeProperties_s(shape, properties)
        volume = properties.Mass()
        expected = sample["expected"]["volumeM3"] * 1e9
        assert abs(volume - expected) <= max(.001, expected * 1e-9), (sample["name"], volume, expected)
        box = Bnd_Box()
        BRepBndLib.Add_s(shape, box)
        limits = box.Get()
        dimensions = [limits[i + 3] - limits[i] for i in range(3)]
        # Existing writer contract: CAD X=scene X, Y=scene Z, Z=scene Y, mm.
        overall = sample["expected"]["overall"]
        expected_dimensions = [overall[k] * 1000 for k in ["width", "depth", "height"]]
        assert all(abs(a - b) < .001 for a, b in zip(dimensions, expected_dimensions)), (sample["name"], dimensions)
        results.append({"file": sample["file"], "valid": True, "solids": solids, "faces": faces, "volumeMm3": volume, "dimensionsMm": dimensions})
    return {"reader": "cadquery-ocp", "version": importlib.metadata.version("cadquery-ocp"), "fixtures": results, "providerCalls": 0, "structuralCertification": False}


if __name__ == "__main__":
    print(json.dumps(validate(sys.argv[1]), indent=2))
