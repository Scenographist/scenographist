"""Independent IfcOpenShell solids, geographic control, IDS and BCF readback."""
import importlib.util
import json
import math
import sys
from pathlib import Path

import ezdxf
import ifcopenshell
import ifcopenshell.geom
import numpy as np
from ifcopenshell.util.geolocation import auto_enh2xyz, auto_xyz2enh
from ifctester import ids


def volume(product):
    settings = ifcopenshell.geom.settings()
    settings.set(settings.USE_WORLD_COORDS, True)
    shape = ifcopenshell.geom.create_shape(settings, product)
    vertices = np.array(shape.geometry.verts).reshape(-1, 3)
    faces = np.array(shape.geometry.faces).reshape(-1, 3)
    assert len(faces) > 0, "receiver returned zero faces"
    a, b, c = (vertices[faces[:, i]] for i in range(3))
    return abs(float((a * np.cross(b, c)).sum()) / 6), len(faces)


def read_model(path):
    model = ifcopenshell.open(path)
    assert model.schema == "IFC4"
    [wall] = model.by_type("IfcWall")
    [opening] = model.by_type("IfcOpeningElement")
    [void] = model.by_type("IfcRelVoidsElement")
    assert void.RelatingBuildingElement == wall and void.RelatedOpeningElement == opening
    value, faces = volume(wall)
    assert math.isclose(value, 6 * .3 * 3 - 1.2 * .3 * 2.2, abs_tol=1e-6), value
    aperture, n = volume(opening)
    assert math.isclose(aperture, 1.2 * .32 * 2.2, abs_tol=1e-6), aperture
    results = []
    controls = [
        ((0, 0, 0), (500000, 4500000, 110)),
        ((1, 0, 0), (500000.866198608865, 4500000.5001, 110)),
        ((0, -1, 0), (500000.5001, 4499999.133801391135, 110)),
        ((0, 0, 3), (500000, 4500000, 113.0006)),
    ]
    for local, known in controls:
        actual = auto_xyz2enh(model, *local)
        assert np.allclose(actual, known, rtol=0, atol=1e-6), (local, actual, known)
        assert np.allclose(auto_enh2xyz(model, *known), local, rtol=0, atol=1e-6)
        results.append({"local_ifc_m": local, "expected_site_m": known, "observed_site_m": actual})
    return model, wall.GlobalId, opening.GlobalId, {"wall_volume_m3": value, "wall_faces": faces, "opening_faces": n, "controls": results}


def run_ids(root, model, wrong):
    spec = ids.Specification(name="Qualified authored opening", identifier="opening-1", minOccurs=1, maxOccurs=1, ifcVersion=["IFC4"])
    spec.applicability = [ids.Entity(name="IFCOPENINGELEMENT"),
                          ids.Property("Pset_ScenographistProvenance", "ScenographistId", value="door-opening")]
    spec.requirements = [ids.Property("Pset_ScenographistProvenance", "GeometryRepresentation", value="authored parametric box")]
    requirements = ids.Ids(title="Synthetic opening qualification")
    requirements.specifications.append(spec)
    path = root / "opening.ids"
    requirements.to_xml(str(path))
    reloaded = ids.open(str(path), validate=True)
    reloaded.validate(model)
    assert len(reloaded.specifications[0].applicable_entities) == 1
    assert reloaded.specifications[0].status
    reloaded.validate(wrong)
    assert len(reloaded.specifications[0].applicable_entities) == 0
    assert not reloaded.specifications[0].status
    return {"ruleset_sha256": digest(path), "applicable": 1, "replacement_applicable": 0, "zero_match_is_pass": False}


def digest(path):
    import hashlib
    return hashlib.sha256(path.read_bytes()).hexdigest()


def check_dxf(doc):
    faces = list(doc.modelspace().query("3DFACE"))
    assert len(faces) == 12, f"expected 12 independently parsed box faces, got {len(faces)}"
    xs = [v.x for face in faces for v in (face.dxf.vtx0, face.dxf.vtx1, face.dxf.vtx2)]
    assert math.isclose(max(xs) - min(xs), 6, abs_tol=1e-7)
    return len(faces)


def check(root):
    a, wall, opening, shape = read_model(root / "A.ifc")
    b, wall_b, opening_b, _ = read_model(root / "B.ifc")
    c, wall_c, opening_c, _ = read_model(root / "C.ifc")
    assert wall == wall_b == wall_c and opening == opening_b and opening != opening_c
    document = ezdxf.readfile(root / "site.dxf")
    count = check_dxf(document)
    space = document.modelspace()
    space.delete_entity(next(iter(space.query("3DFACE"))))
    try:
        check_dxf(document)
    except AssertionError:
        pass
    else:
        raise AssertionError("DXF checker accepted a missing face")
    spec = importlib.util.spec_from_file_location("ifc_issue", Path(__file__).resolve().parents[2] / "script/ifc-issue.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    bcf = root / "opening.bcf"
    issue = module.write_issue(root / "A.ifc", opening, "Opening coordination", "fixture@example.invalid", bcf)
    a_status, b_status, c_status = [module.read_issue(bcf, issue["topic"], root / (name + ".ifc"))
                                    for name in "ABC"]
    assert [r["status"] for r in (a_status, b_status, c_status)] == [
        "exact_companion", "present_in_revised_companion", "unresolved_element"]
    return {"reader": f"IfcOpenShell {ifcopenshell.version}", "ifc": shape, "wallId": wall,
            "openingId": opening, "ids": run_ids(root, a, c), "bcf": [a_status, b_status, c_status],
            "dxf_faces": count, "dxf_missing_face": "rejected",
            "companionDigests": {f: digest(root / f) for f in ["A.ifc", "B.ifc", "C.ifc", "site.dxf", "openings.csv"]}}


if __name__ == "__main__":
    print(json.dumps(check(Path(sys.argv[1]).resolve()), indent=2))
