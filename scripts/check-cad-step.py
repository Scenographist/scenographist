"""Independent OpenCascade readback of template/custom STEP validation contracts."""
import hashlib
import importlib.metadata
import json
import math
from pathlib import Path
from OCP.STEPControl import STEPControl_Reader
from OCP.IFSelect import IFSelect_RetDone
from OCP.BRepCheck import BRepCheck_Analyzer
from OCP.BRepGProp import BRepGProp
from OCP.GProp import GProp_GProps
from OCP.TopExp import TopExp_Explorer
from OCP.TopAbs import TopAbs_SOLID, TopAbs_FACE
from OCP.Bnd import Bnd_Box
from OCP.BRepBndLib import BRepBndLib
from OCP.TColStd import TColStd_SequenceOfAsciiString


def count(shape, kind):
    explorer = TopExp_Explorer(shape, kind)
    total = 0
    while explorer.More():
        total += 1
        explorer.Next()
    return total


def read_case(root, sample):
    reader = STEPControl_Reader()
    assert reader.ReadFile(str(root / sample["file"])) == IFSelect_RetDone, sample["name"]
    length, angle, solid_angle = [TColStd_SequenceOfAsciiString() for _ in range(3)]
    reader.FileUnits(length, angle, solid_angle)
    assert [length.Value(i).ToCString() for i in range(1, length.Length()+1)] == ["millimetre"], "STEP declared length units must be mm"
    assert reader.TransferRoots() > 0, sample["name"]
    shape = reader.OneShape()
    assert not shape.IsNull() and BRepCheck_Analyzer(shape).IsValid(), sample["name"]
    solids, faces = count(shape, TopAbs_SOLID), count(shape, TopAbs_FACE)
    expected = sample["expected"]
    assert math.isfinite(expected["volumeM3"]) and all(math.isfinite(n) for n in expected["dimensionsMm"]), "nonfinite STEP expectations"
    assert solids > 0 and faces > 0, "STEP has no solid geometry"
    if "solids" in expected:
        assert solids == expected["solids"], (sample["name"], "solid count", solids)
    if "faces" in expected:
        assert faces == expected["faces"], (sample["name"], "face count", faces)
    # Signed mass rejects inverted shell orientation. No abs(volume) masking.
    properties = GProp_GProps()
    BRepGProp.VolumeProperties_s(shape, properties)
    volume = properties.Mass()
    expected_volume = expected["volumeM3"] * 1e9
    assert abs(volume - expected_volume) <= max(.001, expected_volume * 1e-9), (sample["name"], "volume", volume, expected_volume)
    box = Bnd_Box()
    BRepBndLib.Add_s(shape, box)
    limits = box.Get()
    dimensions = [limits[i + 3] - limits[i] for i in range(3)]
    assert all(abs(a-b) < .001 for a,b in zip(dimensions, expected["dimensionsMm"])), (sample["name"], "dimensions", dimensions)
    for key, values in [("minMm", limits[:3]), ("maxMm", limits[3:])]:
        if key in expected:
            assert all(abs(a-b) < .001 for a,b in zip(values, expected[key])), (sample["name"], key, values)
    # sha256 binds this readback to the exact bytes read (SCENO-INT-09 receipts, #589).
    digest = hashlib.sha256((root / sample["file"]).read_bytes()).hexdigest()
    return {"file":sample["file"], "sha256":digest, "valid":True, "solids":solids, "faces":faces, "volumeMm3":volume, "dimensionsMm":dimensions, "boundsMm":list(limits)}


def validate(directory, self_test=False):
    from copy import deepcopy
    from jsonschema import Draft202012Validator
    root = Path(directory)
    contract = json.loads((root / "validation-contract.json").read_text())
    schema = json.loads(Path(__file__).with_name("export-validation").joinpath("step-contract.schema.json").read_text())
    Draft202012Validator.check_schema(schema)
    Draft202012Validator(schema).validate(contract)
    names = [sample["file"] for sample in contract["cases"]]
    assert len(set(names)) == len(names), "duplicate STEP contract files"
    results = [read_case(root, sample) for sample in contract["cases"]]
    rejected = []
    if self_test:
        # Independent known geometry succeeds first. Only expectation changes here.
        for label in ["volume", "dimensions", "placement", "missing file"]:
            sample = deepcopy(contract["cases"][0])
            if label == "volume":sample["expected"]["volumeM3"] *= 1000
            if label == "dimensions":sample["expected"]["dimensionsMm"][0] *= 1000
            if label == "placement":sample["expected"]["minMm"] = [1e6,1e6,1e6]
            if label == "missing file":sample["file"] = "absent.step"
            try:
                read_case(root,sample)
            except AssertionError:
                rejected.append(label)
            else:
                raise AssertionError("STEP negative control escaped: "+label)
    return {"reader":"cadquery-ocp", "version":importlib.metadata.version("cadquery-ocp"),
            "contractVersion":contract["contractVersion"], "source":contract["source"], "axes":contract["axes"],
            "fixtures":results, "rejectedMutations":rejected, "providerCalls":0, "structuralCertification":False}


if __name__ == "__main__":
    import argparse
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory")
    parser.add_argument("--self-test",action="store_true")
    parser.add_argument("--report")
    args=parser.parse_args()
    report=json.dumps(validate(args.directory,args.self_test),indent=2)
    if args.report:Path(args.report).write_text(report+"\n")
    print(report)
