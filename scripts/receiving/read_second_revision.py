"""Independent local readback of synthetic second-revision Playwright ZIPs.

Pass the four exact archive paths in engine, previs, stage, BIM order.
This parser never follows a remote reference or authorizes downstream release.
"""
import argparse
import csv
from hashlib import sha256
from importlib import metadata
import io
import json
from pathlib import Path, PurePosixPath
from tempfile import TemporaryDirectory
from zipfile import ZipFile
from xml.etree import ElementTree

import ifcopenshell
import ifcopenshell.geom
import ifcopenshell.util.shape
from pxr import Usd, UsdGeom
import pygdtf
import pymvr


def safe_entries(archive):
    files = archive.infolist()
    paths = [PurePosixPath(file.filename) for file in files]
    if (len(paths) > 100 or len(set(paths)) != len(paths)
            or any(path.is_absolute() or ".." in path.parts or "\\" in file.filename
                   for path, file in zip(paths, files, strict=True))
            or sum(file.file_size for file in files) > 40 * 1024 * 1024):
        raise ValueError("Synthetic fixture archive has unexpected inventory")
    return files


def check_usd(root):
    stage = Usd.Stage.Open(str(root / "previs/scene.usda"))
    assert stage and UsdGeom.GetStageMetersPerUnit(stage) == .01
    camera = stage.GetPrimAtPath("/Scene/Cameras/Gallery_camera")
    assert camera and camera.GetAttribute("scenographist:id").Get() == "cam-1"
    lens = UsdGeom.Camera(camera)
    assert lens.GetFocalLengthAttr().Get() == 50
    assert lens.GetFocusDistanceAttr().Get() == 300
    pose = UsdGeom.XformCache().GetLocalToWorldTransform(camera).ExtractTranslation()
    assert list(pose) == [0, 150, 500]
    return {"receiver": "OpenUSD", "build": list(Usd.GetVersion()), "cameraM": [v / 100 for v in pose], "focusM": 3, "disposition": "camera-readback"}


def check_mvr(root):
    path = root / "stage/rig.mvr"
    with pymvr.GeneralSceneDescription(str(path)) as parsed:
        assert len(parsed.scene.layers) == 1
    with ZipFile(path) as rig:
        safe_entries(rig)
        fixture, = ElementTree.fromstring(rig.read("GeneralSceneDescription.xml")).findall(".//Fixture")
        assert fixture.get("name") == "Gallery key"
        assert fixture.findtext("GDTFMode") == "Dimmer"
        assert fixture.findtext("./Addresses/Address") == "1"
        definition = pygdtf.FixtureType(io.BytesIO(rig.read(fixture.findtext("GDTFSpec"))))
        assert [mode.name for mode in definition.dmx_modes] == ["Dimmer"]
    return {"receiver": "pymvr + pygdtf", "build": [metadata.version("pymvr"), metadata.version("pygdtf")],
            "fixture": fixture.get("uuid"), "mode": "Dimmer", "address": 1, "disposition": "structure-and-patch-readback"}


def check_ifc(root):
    model = ifcopenshell.open(str(root / "bim/scene.ifc"))
    assert model.schema == "IFC4"
    wall, = [element for element in model.by_type("IfcBuildingElement") if element.Name == "Display frame"]
    geometry = ifcopenshell.geom.create_shape(ifcopenshell.geom.settings(), wall).geometry
    volume = ifcopenshell.util.shape.get_volume(geometry)
    assert len(geometry.faces) > 0
    with (root / "bim/opening-schedule.csv").open(newline="") as stream:
        records = list(csv.reader(stream))
    aperture, = [line for line in records if "Display aperture" in line]
    assert any(value in {"2.2", "2.200"} for value in aperture)
    real_openings = len(model.by_type("IfcRelVoidsElement"))
    # The current baseline warns that open architectural geometry is a proxy.
    # Return an explicit hold when the measured solid still includes the void.
    exact = real_openings == 1 and abs(volume - .270) <= 1e-8
    return {"receiver": "IfcOpenShell", "build": ifcopenshell.version, "wallType": wall.is_a(),
            "wallFaces": len(geometry.faces) // 3, "wallM3": volume, "voidRelationships": real_openings,
            "scheduleMetres": 2.2, "disposition": "exact-wall" if exact else "hold-opening-geometry"}


STOPS = ["visit-arrival", "visit-gallery-first", "visit-dwell", "visit-gallery-return"]
ZONES = dict(zip(STOPS, ["zone-0", "zone-1", "zone-2", "zone-1"], strict=True))


def read_exact(paths, stops=STOPS):
    out, routes = {}, []
    with TemporaryDirectory() as tmp:
        for kind, path in zip(("engine", "previs", "stage", "bim"), paths, strict=True):
            root = Path(tmp) / kind
            with ZipFile(path) as archive:
                entries = safe_entries(archive)
                archive.extractall(root, members=entries)
            route = json.loads((root / "experience/plan.json").read_text())["routes"][0]
            assert route["stopIds"] == stops
            assert route["zoneIds"] == [ZONES[stop] for stop in stops]
            routes.append(route)
            record = {"archiveSha256": sha256(Path(path).read_bytes()).hexdigest()}
            if kind == "previs":
                record.update(check_usd(root))
            elif kind == "stage":
                record.update(check_mvr(root))
            elif kind == "bim":
                record.update(check_ifc(root))
            else:
                record.update({"glbSha256": sha256((root / "engine/scene.glb").read_bytes()).hexdigest(),
                               "disposition": "run-engine-receiver"})
            out[kind] = record
    assert routes.count(routes[0]) == 4
    return out


def add_godot(result, path):
    record = json.loads(Path(path).read_text())
    visual = record["files"]["res://engine/scene.glb"]
    collision = record["files"]["res://engine/collision.glb"]
    assert visual["loaded"] and collision["loaded"]
    aperture, = [node for node in visual["nodes"] if node.get("extras", {}).get("id") == "opening"]
    frame, = [node for node in collision["nodes"] if node.get("extras", {}).get("objectId") == "display-frame"]
    vertices, = [node["points"] for node in collision["nodes"] if node["path"] == frame["path"] + "/CollisionShape3D"]
    extent = [max(vertex[i] for vertex in vertices) - min(vertex[i] for vertex in vertices) for i in range(3)]
    assert abs(aperture["basisX"][0] - 2.2) < 1e-5
    assert all(abs(x - y) < 1e-5 for x, y in zip(extent, [3, 2, .1], strict=True))
    result["engine"].update(receiver="Godot", build=record["godot"], visualMeshes=visual["meshes"],
                            collisionShapes=collision["shapes"], apertureNodeWidthM=aperture["basisX"][0],
                            frameCollisionExtentsM=extent, disposition="hold-frame-collision")


def add_blenderdmx(result, path):
    record = json.loads(Path(path).read_text())
    fixture, = record["fixtures"]
    assert fixture["uuid"] == result["stage"]["fixture"]
    assert fixture["mode"] == "Dimmer" and fixture["channels"] == ["Dimmer"]
    assert fixture["breaks"] == [{"break": 1, "universe": 1, "address": 1}]
    position = [row[3] for row in fixture["rootMatrixWorld"][:3]]
    focus = fixture["targetWorld"]
    for actual, expected in [(position, [0, -3, 3]), (focus, [0, -3, 1])]:
        assert all(abs(x - y) <= .001 for x, y in zip(actual, expected, strict=True))
    result["stage"].update(softwareImport={"receiver": record["tool"], "version": record["toolVersion"],
                            "blender": record["blender"], "build": record["blenderBuildHash"],
                            "positionZUpM": position, "focusZUpM": focus, "breaks": fixture["breaks"],
                            "provenancePreserved": record["provenanceFound"]},
                           disposition="flat-position-aim-patch-readback")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archives", nargs=4, help="engine, previs, stage and BIM ZIPs in order")
    parser.add_argument("--godot", help="optional readback from godot_readback.gd for the extracted engine GLBs")
    parser.add_argument("--blenderdmx", help="optional readback from blenderdmx_modes.py for the extracted MVR")
    parser.add_argument("--stops", nargs=4, choices=STOPS, default=STOPS, help="expected visit order, when the revision reorders the route")
    args = parser.parse_args()
    result = read_exact(args.archives, args.stops)
    if args.godot:
        add_godot(result, args.godot)
    if args.blenderdmx:
        add_blenderdmx(result, args.blenderdmx)
    print(json.dumps(result, indent=2))
