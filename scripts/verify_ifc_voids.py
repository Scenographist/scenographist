"""Wall voids in the default BIM file, read by IfcOpenShell (#566).

    python scripts/verify_ifc_voids.py <directory>

Expected solids come from scene.json and the hand-written expected.json, never
from the exporter: a wall's volume is its box less each listed opening's box.
Each opening is also probed by where its own faces stand in the scene.
"""
import json
import math
import sys
from pathlib import Path

VOLUME = 1e-6  # m3
PLACE = 1e-6  # m


def turned(o, x, y, z):
    """A point in an object's own frame, in IFC axes (x, -z, y). Yaw only."""
    a = math.radians(o["rotation"]["y"])
    p = o["position"]
    return (p["x"] + x * math.cos(a) + z * math.sin(a), -(p["z"] - x * math.sin(a) + z * math.cos(a)), p["y"] + y)


def corners(o):
    s = o["size"]
    return [turned(o, x * s["width"] / 2, y * s["height"] / 2, z * s["depth"] / 2) for x in (-1, 1) for y in (-1, 1) for z in (-1, 1)]


def solid(product):
    import ifcopenshell.geom
    settings = ifcopenshell.geom.settings()
    settings.set(settings.USE_WORLD_COORDS, True)
    geometry = ifcopenshell.geom.create_shape(settings, product).geometry
    v, f = geometry.verts, geometry.faces
    points = [v[i:i + 3] for i in range(0, len(v), 3)]
    if not f:
        raise AssertionError(f"{product.Tag}: the reader returned no faces")
    six = 0.0
    for i in range(0, len(f), 3):
        a, b, c = points[f[i]], points[f[i + 1]], points[f[i + 2]]
        six += a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0])
    return abs(six) / 6, points


def verify_model(path, scene, want):
    import ifcopenshell
    import ifcopenshell.validate
    model = ifcopenshell.open(str(path))
    log = ifcopenshell.validate.json_logger()
    ifcopenshell.validate.validate(model, log, express_rules=True)
    assert not log.statements, f"schema errors: {log.statements[:2]}"
    objects = {o["id"]: o for o in scene["objects"]}
    tags = lambda kind: {p.Tag for p in model.by_type(kind)}
    assert tags("IfcWall") == set(want["walls"]), f"walls {tags('IfcWall')}"
    assert tags("IfcOpeningElement") == set(want["voids"]), f"openings {tags('IfcOpeningElement')}"
    assert tags("IfcBuildingElementProxy") == set(want["proxies"]), f"proxies {tags('IfcBuildingElementProxy')}"
    voids = {r.RelatedOpeningElement.Tag: r.RelatingBuildingElement.Tag for r in model.by_type("IfcRelVoidsElement")}
    assert voids == want["voids"], f"voids {voids}"
    size = lambda o: o["size"]["width"] * o["size"]["depth"] * o["size"]["height"]
    record = {}
    for wall in model.by_type("IfcWall"):
        o = objects[wall.Tag]
        thick = min(o["size"]["width"], o["size"]["depth"])
        holes = [objects[k] for k, v in want["voids"].items() if v == wall.Tag]
        # The hole is as deep as the wall, however deep its opening was drawn.
        expected = size(o)
        for h in holes:
            across = [h["size"]["width"], h["size"]["depth"]]
            quarter = round((h["rotation"]["y"] - o["rotation"]["y"]) / 90) % 2
            face = across[(1 if o["size"]["width"] == thick else 0) ^ quarter]
            expected -= face * thick * h["size"]["height"]
        volume, points = solid(wall)
        assert abs(volume - expected) <= VOLUME, f"{wall.Tag}: {volume} m3, expected {expected}"
        for h in holes:
            # Each hole's sill and head height appear as edges of the cut wall.
            top = h["position"]["y"] + h["size"]["height"] / 2
            assert any(abs(p[2] - top) <= PLACE for p in points), f"{wall.Tag}: no edge at the head of {h['id']}"
        psets = {p.Name: p.NominalValue.wrappedValue for r in wall.IsDefinedBy if r.is_a("IfcRelDefinesByProperties") for p in r.RelatingPropertyDefinition.HasProperties}
        proxy = wall.Tag in want["labelledProxyWalls"]
        assert (psets["GeometryRepresentation"] == "bounding-box proxy") == proxy, f"{wall.Tag}: {psets['GeometryRepresentation']}"
        record[wall.Tag] = {"globalId": wall.GlobalId, "volume_m3": round(volume, 9), "expected_m3": round(expected, 9), "voids": sorted(h["id"] for h in holes)}
    for opening in model.by_type("IfcOpeningElement"):
        o = objects[opening.Tag]
        _, points = solid(opening)
        for corner in corners(o):
            assert any(math.dist(corner, p) <= PLACE for p in points), f"{opening.Tag}: no corner at {corner}"
    contained = {p.Tag for r in model.by_type("IfcRelContainedInSpatialStructure") for p in r.RelatedElements}
    assert not contained & set(want["voids"]), "an opening is also placed on the storey as a product"
    return record


def verify(directory):
    directory = Path(directory)
    scene = json.loads((directory / "scene.json").read_text())
    want = json.loads((directory / "expected.json").read_text())
    record = verify_model(directory / "voids.ifc", scene, want)
    # A file that lost a void, or moved one, must not pass.
    text = (directory / "voids.ifc").read_text()
    lines = text.split("\n")
    void = next(i for i, line in enumerate(lines) if "IFCRELVOIDSELEMENT(" in line)
    broken = {
        "a missing void relationship": "\n".join(lines[:void] + lines[void + 1:]),
        "an opening written as a proxy": text.replace("IFCOPENINGELEMENT(", "IFCBUILDINGELEMENTPROXY(", 1).replace(".OPENING.", ".NOTDEFINED.", 1),
        "a wall written as a proxy": text.replace("IFCWALL(", "IFCBUILDINGELEMENTPROXY(", 1),
        "a shifted opening": None,
    }
    moved = json.loads(json.dumps(scene))
    next(o for o in moved["objects"] if o["id"] == "z-door")["position"]["z"] += 0.01
    for name, body in broken.items():
        candidate = directory / "broken.ifc"
        candidate.write_text(body if body is not None else text)
        try:
            verify_model(candidate, moved if body is None else scene, want)
        except AssertionError:
            continue
        finally:
            candidate.unlink()
        raise AssertionError(f"the check accepted {name}")
    return {"walls": record, "rejected": sorted(broken)}


if __name__ == "__main__":
    print(json.dumps(verify(sys.argv[1]), indent=2))
