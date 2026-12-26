"""Opens every export written by scripts/export-fixtures.ts with an
independent, third-party parser and checks what it finds against the sample
scene. Run by the "export-parsers" CI job:

    python scripts/validate_exports.py <out dir>

Parsers (pinned in scripts/export-validate-requirements.txt):
  MVR   pymvr (scene) and pygdtf (each fixture type inside it)
  DXF   ezdxf (read plus audit)
  IFC   ifcopenshell (schema, products and their geometry)
  USD   usd-core (stage composition, units, bounds)
  GLB   pygltflib (container, accessors and node count)

The expected values are written out here by hand from the sample scene, in
each format's own axes and units, rather than computed with the writers'
code, so a convention error in a writer cannot cancel itself out.
"""

from __future__ import annotations

import json
from hashlib import sha256
from importlib.metadata import version
import math
import sys
import zipfile
from verify_ifc_geometry import verify as verify_ifc_geometry
from verify_ifc_voids import verify as verify_ifc_voids
from io import BytesIO
from pathlib import Path
import xml.etree.ElementTree as ET

failures: list[str] = []


def check(ok: bool, message: str) -> None:
    print(("ok   " if ok else "FAIL ") + message)
    if not ok:
        failures.append(message)


def close(a, b, tol=1e-3) -> bool:
    return all(abs(x - y) <= tol for x, y in zip(a, b, strict=True))


# Scene y-up metres -> MVR / IFC z-up: (x, -z, y).
BAR_YAW = math.radians(15)
def on_bar(offset: float) -> tuple[float, float, float]:
    """Scene position of a fixture on LX1 (10 m, centre (0, 7, -2), yaw 15°)."""
    along = offset - 5
    return (along * math.cos(BAR_YAW), 7.0, -2 - along * math.sin(BAR_YAW))


def z_up(p, scale=1.0):
    return (p[0] * scale, -p[2] * scale, p[1] * scale)


FOCUS = (1.0, 0.0, 1.0)  # scene metres
FIXTURES = {
    "Profile 1": {"offset": 2, "address": 1, "gdtf": "Scenographist@Generic_Profile_26deg.gdtf", "mode": "1ch", "aimed": True},
    "Mover 2": {"offset": 6, "address": 11, "gdtf": "Scenographist@Generic_Moving_Head_26deg.gdtf", "mode": "Basic", "aimed": False},
}
# Name -> (scene centre, size width/height/depth in metres, scene yaw in degrees).
BOXES = {
    "Deck": ((0, 0.2, 0), (8, 0.4, 4), 0),
    "Flat": ((-3, 1.9, -1.5), (3, 3, 0.1), 30),
    "Chair": ((2, 0.85, 1), (0.5, 0.9, 0.5), 0),
}


def footprint(centre, size, yaw_deg):
    """Axis-aligned extents (min, max) in scene metres of a box yawed about +Y."""
    w, h, d = size
    t = math.radians(yaw_deg)
    # Three.js / USD rotation about +Y: x' = x cos + z sin, z' = -x sin + z cos.
    half_x = abs(w / 2 * math.cos(t)) + abs(d / 2 * math.sin(t))
    half_z = abs(w / 2 * math.sin(t)) + abs(d / 2 * math.cos(t))
    cx, cy, cz = centre
    return (cx - half_x, cy - h / 2, cz - half_z), (cx + half_x, cy + h / 2, cz + half_z)


def validate_mvr(path: Path) -> None:
    import pymvr
    import pygdtf

    scene = pymvr.GeneralSceneDescription(str(path))
    check((int(scene.version_major), int(scene.version_minor)) >= (1, 5), f"MVR version {scene.version_major}.{scene.version_minor}")
    fixtures = [f for layer in scene.scene.layers for f in layer.child_list.fixtures]
    focus_points = {p.uuid: p for layer in scene.scene.layers for p in layer.child_list.focus_points}
    check(sorted(f.name for f in fixtures) == sorted(FIXTURES), f"MVR fixtures {[f.name for f in fixtures]}")
    archive = zipfile.ZipFile(path)
    xml = ET.fromstring(archive.read('GeneralSceneDescription.xml'))
    for f in fixtures:
        want = FIXTURES.get(f.name)
        if not want:
            continue
        m = f.matrix.matrix
        u, v, w, o = (m[i][:3] for i in range(4))
        expected = z_up(on_bar(want["offset"]), 1000)
        check(close(o, expected, 1), f"MVR {f.name} at {o}, expected {tuple(round(c, 1) for c in expected)} mm")
        dots = [sum(a * b for a, b in zip(x, y)) for x, y in ((u, u), (v, v), (w, w), (u, v), (u, w), (v, w))]
        check(close(dots, (1, 1, 1, 0, 0, 0), 1e-4), f"MVR {f.name} rotation is orthonormal")
        det = (u[0] * (v[1] * w[2] - v[2] * w[1]) - u[1] * (v[0] * w[2] - v[2] * w[0]) + u[2] * (v[0] * w[1] - v[1] * w[0]))
        check(abs(det - 1) < 1e-4, f"MVR {f.name} rotation is right-handed")
        check(f.focus in focus_points, f"MVR {f.name} focus point resolves")
        if f.focus in focus_points:
            fp = focus_points[f.focus].matrix.matrix[3][:3]
            check(close(fp, z_up(FOCUS, 1000), 1), f"MVR {f.name} focus at {fp}")
        # Source fixture rotations are explicitly zero, independent of bar yaw.
        # #62 preserves mounting transforms; focus is a separate Beam Alignment.
        check(close(u, (1, 0, 0), 1e-8) and close(v, (0, 1, 0), 1e-8) and close(w, (0, 0, 1), 1e-8), f"MVR {f.name} preserves authored mounting rotation")
        fixture_xml = next(node for node in xml.findall('.//Fixture') if node.get('uuid') == str(f.uuid))
        alignment = fixture_xml.find('./Alignments/Alignment')
        check(alignment is not None and alignment.get('geometry') == 'Beam', f"MVR {f.name} has a Beam alignment")
        if alignment is not None:
            direction = [float(value) for value in alignment.get('direction').split(',')]
            beam = [sum(m[j][i] * direction[j] for j in range(3)) for i in range(3)]
            to = [a - b for a, b in zip(z_up(FOCUS, 1000), o)]
            n = math.sqrt(sum(c * c for c in to))
            check(close(beam, [c / n for c in to], 1e-8), f"MVR {f.name} aligned beam points at its focus")
        addresses = f.addresses.addresses
        check(len(addresses) == 1 and (addresses[0].universe, addresses[0].address) == (1, want["address"]),
              f"MVR {f.name} patched at {[(a.universe, a.address) for a in addresses]}")
        check(f.gdtf_spec == want["gdtf"] and f.gdtf_spec in archive.namelist(), f"MVR {f.name} GDTF {f.gdtf_spec} is in the archive")
        if f.gdtf_spec in archive.namelist():
            gdtf = pygdtf.FixtureType(BytesIO(archive.read(f.gdtf_spec)))
            modes = [mode.name for mode in gdtf.dmx_modes]
            check(f.gdtf_mode in modes, f"GDTF {f.gdtf_spec} has mode {f.gdtf_mode} ({modes})")


def validate_dxf(path: Path) -> None:
    import ezdxf

    doc = ezdxf.readfile(str(path))
    audit = doc.audit()
    check(not audit.errors, f"DXF audit: {len(audit.errors)} errors, {len(audit.fixes)} fixes")
    faces = [e for e in doc.modelspace() if e.dxftype() == "3DFACE"]
    check(len(faces) > 0 and len(faces) % 6 == 0, f"DXF has {len(faces)} faces, six per box")
    layers = {e.dxf.layer for e in faces}
    check(layers == {"EXACT", "VISUAL_ONLY"}, f"DXF provenance layers {sorted(layers)}")
    # The deck's top face: 8 m x 4 m at 0.4 m, in plan (x, -z).
    points = [tuple(e[i]) for e in faces for i in range(4)]
    lo, hi = footprint(*BOXES["Deck"])
    deck_top = {(round(x, 3), round(y, 3)) for x, y, z in points if abs(z - hi[1]) < 1e-6}
    corners = {(round(lo[0], 3), round(-hi[2], 3)), (round(hi[0], 3), round(-lo[2], 3))}
    check(corners <= deck_top, f"DXF deck top corners {sorted(corners)} at {hi[1]} m")


def validate_ifc(path: Path, evidence=None) -> None:
    import ifcopenshell
    import ifcopenshell.geom

    model = ifcopenshell.open(str(path))
    check(model.schema == "IFC4", f"IFC schema {model.schema}")
    units = [u for u in model.by_type("IfcSIUnit") if u.UnitType == "LENGTHUNIT"]
    check(len(units) == 1 and units[0].Name == "METRE" and units[0].Prefix is None, "IFC length unit is the metre")
    proxies = {p.Name: p for p in model.by_type("IfcBuildingElementProxy")}
    for name in ("Deck", "Flat", "Chair (visual only)", "LX1", "Profile 1", "Mover 2"):
        check(name in proxies, f"IFC has {name}")
    check(len(model.by_type("IfcSite")) == 1 and len(model.by_type("IfcBuildingStorey")) == 1, "IFC spatial structure")
    if evidence is not None:
        evidence.update({
            "format.schema": [4, 4 if model.schema == "IFC4" else 0],
            "units.metres": [1, int(len(units) == 1 and units[0].Name == "METRE" and units[0].Prefix is None)],
            "hierarchy.sites": [1, len(model.by_type("IfcSite"))],
            "hierarchy.storeys": [1, len(model.by_type("IfcBuildingStorey"))],
            "geometry.expected-proxies": [6, sum(name in proxies for name in
                ("Deck", "Flat", "Chair (visual only)", "LX1", "Profile 1", "Mover 2"))],
        })
    settings = ifcopenshell.geom.settings()
    settings.set("use-world-coords", True)

    def extents(product):
        verts = product and ifcopenshell.geom.create_shape(settings, product).geometry.verts
        xs, ys, zs = verts[0::3], verts[1::3], verts[2::3]
        return (min(xs), min(ys), min(zs)), (max(xs), max(ys), max(zs))

    for name, label in (("Deck", "Deck"), ("Flat", "Flat"), ("Chair", "Chair (visual only)")):
        if label not in proxies:
            continue
        lo, hi = footprint(*BOXES[name])
        want_lo, want_hi = (lo[0], -hi[2], lo[1]), (hi[0], -lo[2], hi[1])
        got_lo, got_hi = extents(proxies[label])
        check(close(got_lo, want_lo) and close(got_hi, want_hi), f"IFC {name} extents {got_lo}..{got_hi}")
        if evidence is not None:
            for side, expected, actual in (("min", want_lo, got_lo), ("max", want_hi, got_hi)):
                for axis, want, got in zip("xyz", expected, actual):
                    evidence[f"bounds.{name.lower()}.{side}-{axis}"] = [want, got]
    for name, want in FIXTURES.items():
        if name in proxies:
            got_lo, got_hi = extents(proxies[name])
            centre = [(a + b) / 2 for a, b in zip(got_lo, got_hi)]
            check(close(centre, z_up(on_bar(want["offset"]))), f"IFC {name} centre {centre}")


def validate_usd(root: Path, layers: list[str]) -> None:
    from pxr import Sdf, Usd, UsdGeom

    stage = Usd.Stage.Open(str(root / "root.usda"))
    sublayers = list(stage.GetRootLayer().subLayerPaths)
    check([Path(p).name for p in sublayers] == layers[1:], f"USD sublayers {sublayers}")
    for p in sublayers:
        check(Sdf.Layer.FindOrOpenRelativeToLayer(stage.GetRootLayer(), p) is not None, f"USD sublayer {p} resolves")
    check(UsdGeom.GetStageMetersPerUnit(stage) == 0.01 and UsdGeom.GetStageUpAxis(stage) == "Y", "USD centimetres, Y up")
    default = stage.GetDefaultPrim()
    check(default.IsValid() and default.GetPath() == "/Scene", "USD default prim is /Scene")
    # Everything should be under the default prim, or a reference to the file drops it.
    outside = [str(p.GetPath()) for p in stage.GetPseudoRoot().GetChildren() if p.GetPath() != "/Scene"]
    check(not outside, f"USD has nothing outside the default prim {outside}")
    cameras = [p for p in stage.Traverse() if p.IsA(UsdGeom.Camera)]
    check([p.GetName() for p in cameras] == ["Camera_A"], f"USD cameras {[str(p.GetPath()) for p in cameras]}")
    if cameras:
        cam = UsdGeom.Camera(cameras[0]).GetCamera()
        # Super 35 at 2.39:1: 24.89 mm wide, so the gate is 24.89 / 2.39 mm high.
        check(abs(cam.focalLength - 35) < 1e-4 and abs(cam.horizontalAperture - 24.89) < 1e-3
              and abs(cam.verticalAperture - 24.89 / 2.39) < 1e-3, "USD camera lens and gate")
        check(abs(cam.focusDistance - 600) < 1e-3, "USD camera focus 6 m in centimetres")
    lights = [p for p in stage.Traverse() if p.GetTypeName() == "SphereLight"]
    check(len(lights) == len(FIXTURES), f"USD lights {[str(p.GetPath()) for p in lights]}")
    cache = UsdGeom.BBoxCache(Usd.TimeCode.Default(), ["default", "render"])
    for name, key in (("deck", "Deck"), ("flat", "Flat"), ("chair", "Chair")):
        prim = stage.GetPrimAtPath(f"/Scene/Layout/{name}")
        check(prim.IsValid(), f"USD layout has {name}")
        if prim.IsValid():
            box = cache.ComputeWorldBound(prim).ComputeAlignedRange()
            lo, hi = footprint(*BOXES[key])
            check(close(box.GetMin(), [c * 100 for c in lo], 0.01) and close(box.GetMax(), [c * 100 for c in hi], 0.01),
                  f"USD {name} bounds {box.GetMin()}..{box.GetMax()}")


def validate_glb(path: Path, expected: dict) -> None:
    import pygltflib

    data = path.read_bytes()
    check(data[:4] == b"glTF" and int.from_bytes(data[4:8], "little") == 2, "GLB header, version 2")
    check(int.from_bytes(data[8:12], "little") == len(data), "GLB length matches the file")
    gltf = pygltflib.GLTF2().load_from_bytes(data)
    blob = gltf.binary_blob() or b""
    for i, view in enumerate(gltf.bufferViews):
        check((view.byteOffset or 0) + view.byteLength <= len(blob), f"GLB bufferView {i} inside the buffer")
    for i, acc in enumerate(gltf.accessors):
        if acc.type == "VEC3" and acc.min and acc.max:
            check(all(a <= b for a, b in zip(acc.min, acc.max)), f"GLB accessor {i} min <= max")
    names = [n.name for n in gltf.nodes]
    missing = [b["name"] for b in expected["boxes"] if b["name"] not in names]
    check(not missing, f"GLB nodes for every drawn object (missing {missing})")


def main() -> int:
    if len(sys.argv) != 2:
        print(__doc__)
        return 2
    out = Path(sys.argv[1])
    expected_bytes = (out / "expected.json").read_bytes()
    expected = json.loads(expected_bytes)
    ifc = out / "scene.ifc"
    ifc_digest = None
    ifc_evidence = {}

    def read_ifc():
        nonlocal ifc_digest
        ifc_digest = sha256(ifc.read_bytes()).hexdigest()
        validate_ifc(ifc, ifc_evidence)

    for label, run in (
        ("MVR", lambda: validate_mvr(out / "rig.mvr")),
        ("DXF", lambda: validate_dxf(out / "scene.dxf")),
        ("IFC", read_ifc),
        ("IFC parametric geometry", lambda: verify_ifc_geometry(out / "ifc-parametric")),
        ("IFC wall voids", lambda: verify_ifc_voids(out / "ifc-voids")),
        ("USD", lambda: validate_usd(out / "usd", expected["usdLayers"])),
        ("GLB", lambda: validate_glb(out / "layout.glb", expected)),
    ):
        print(f"== {label}")
        try:
            run()
        except Exception as error:  # A parser that refuses the file is a failure, not a crash.
            check(False, f"{label} parser raised {type(error).__name__}: {error}")
    if not failures:
        check(sha256(ifc.read_bytes()).hexdigest() == ifc_digest, "IFC bytes stable during readback")
        if not failures:
            (out / "ifc-readback.json").write_text(json.dumps({
                "schema": "scenographist.ifc-readback/v1", "sourceSha256": sha256(expected_bytes).hexdigest(),
                "asset": "scene.ifc", "sha256": ifc_digest, "parser": "ifcopenshell",
                "version": version("ifcopenshell"), "measurements": ifc_evidence, "dependencies": {},
            }, indent=2, allow_nan=False) + "\n", encoding="utf-8")
    print(f"\n{len(failures)} failure(s)")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
