"""Independent stdlib readback of five offline prototypes, not application compatibility.

Two comparisons run and both must pass:
1. `verify`: authored totals and row counts per fixture (unchanged).
2. `verify_source` (#496): the same outputs against the authored journey and
   source scene in tests/fixtures/experience/<name>.json. Ordered waypoints,
   route distance, corridor width and its below-target flag are worked out
   again here, and every equipment row is joined to the installation and
   material schedules and to the scene object it names. Route names and the
   per-object conflict list of each journey (clearance, corridor and centreline
   flags, provenance) are compared too, and the material-hierarchy fixture is
   compared with its source objects, written out again in `assembly_source`.
"""
import csv
import hashlib
import json
import math
from pathlib import Path
import shutil
import sys
import tempfile
import traceback

# Where the readback is, so a failure names a fixture and file, not just a line.
WHERE = {"fixture": None, "file": None}

# Authored analytical oracles, not measured from the generated files.
EXPECTED = {
    "museum": ([18], 16, 240),
    "immersive-installation": ([18, 18], 112, 400),
    "exhibition": ([8], 20, 130),
    "festival": ([36, 36], 200, 1200),
    "experiential-retail": ([14.5], 18, 120),
}


def invalid_constant(value):
    raise ValueError("Nonfinite JSON number")


def read_json(path):
    return json.loads(path.read_text(), parse_constant=invalid_constant)


SOURCE = Path(__file__).resolve().parent.parent / "tests" / "fixtures" / "experience"
EQUIPMENT_FIELDS = ["ID", "Object ID", "Item", "Zone", "Width (m)", "Depth (m)", "Height (m)", "Material", "Rated W (indicative)", "Power source", "Provenance", "Notes"]
MATERIAL_FIELDS = ["Equipment ID", "Object ID", "Item", "Equipment kind", "Material key", "Material name", "Assignment", "Provenance"]
AV_KINDS = {"projection", "led-screen", "audio", "av"}
NOT_OBSTACLES = {"world", "lights", "cameras", "people"}
TOLERANCE_M = 1e-9
# With --report, the values verify_source works out for each route, for the
# SCENO-INT-11 receipt builder (#591). Only the main run records; the self-test does not.
ROUTE_REPORT = None


class Mismatch(AssertionError):
    """An output disagrees with the authored source. Carries a fixed reason only, never a value."""

    def __init__(self, reason):
        super().__init__(reason)
        self.reason = reason


def expect(ok, reason):
    if not ok:
        raise Mismatch(reason)


def read_rows(path, fields):
    with path.open(newline="") as stream:
        reader = csv.DictReader(stream, strict=True)
        expect(reader.fieldnames == fields, "schedule columns changed")
        rows = list(reader)
    expect(all(None not in row and None not in row.values() for row in rows), "schedule row has the wrong number of cells")
    return rows


def number(text):
    """A finite schedule number, or None for an empty or unreadable cell."""
    try:
        value = float(text)
    except (TypeError, ValueError):
        return None
    return value if math.isfinite(value) else None


def close(reported, expected):
    if expected is None:
        return reported is None
    return isinstance(reported, (int, float)) and not isinstance(reported, bool) and abs(reported - expected) <= TOLERANCE_M


def _point_to_segment(p, a, b):
    ax, az, bx, bz = a["x"], a["z"], b["x"], b["z"]
    dx, dz = bx - ax, bz - az
    length2 = dx * dx + dz * dz
    t = 0 if not length2 else max(0, min(1, ((p["x"] - ax) * dx + (p["z"] - az) * dz) / length2))
    return math.hypot(p["x"] - ax - t * dx, p["z"] - az - t * dz)


def _segments_meet(a, b, c, d):
    def side(p, q, r):
        return (q["x"] - p["x"]) * (r["z"] - p["z"]) - (q["z"] - p["z"]) * (r["x"] - p["x"])
    s1, s2, s3, s4 = side(a, b, c), side(a, b, d), side(c, d, a), side(c, d, b)
    if s1 * s2 < 0 and s3 * s4 < 0:
        return True
    return min(_point_to_segment(c, a, b), _point_to_segment(d, a, b), _point_to_segment(a, c, d), _point_to_segment(b, c, d)) <= TOLERANCE_M


def _inside_box(p, o):
    """Whether a plan point is in or on the object's yaw-turned plan rectangle."""
    yaw = math.radians(o["rotation"]["y"])
    dx, dz = p["x"] - o["position"]["x"], p["z"] - o["position"]["z"]
    along = dx * math.cos(yaw) - dz * math.sin(yaw)
    across = dx * math.sin(yaw) + dz * math.cos(yaw)
    return abs(along) <= o["size"]["width"] / 2 + TOLERANCE_M and abs(across) <= o["size"]["depth"] / 2 + TOLERANCE_M


def _plan_corners(o):
    yaw = math.radians(o["rotation"]["y"])
    w, d = o["size"]["width"] / 2, o["size"]["depth"] / 2
    return [{"x": o["position"]["x"] + x * math.cos(yaw) + z * math.sin(yaw), "z": o["position"]["z"] - x * math.sin(yaw) + z * math.cos(yaw)}
            for x, z in ((-w, -d), (w, -d), (w, d), (-w, d))]


def source_clearance(points, objects):
    """Smallest plan distance from the authored centreline to any scene object; None with no objects.

    Supports what the authored fixtures use: visible boxes turned about the
    vertical only. Anything else is refused instead of guessed.
    """
    obstacles = [o for o in objects if o["group"] not in NOT_OBSTACLES and o["kind"] not in ("volume", "opening")]
    expect(all(o["kind"] == "box" and o["visible"] is True and o["rotation"]["x"] == 0 and o["rotation"]["z"] == 0 for o in obstacles),
           "source scene is outside the geometry this checker recomputes")
    if not obstacles:
        return None
    best = math.inf
    for a, b in zip(points, points[1:]):
        for o in obstacles:
            if _inside_box(a, o) or _inside_box(b, o):
                return 0
            corners = _plan_corners(o)
            for c, d in zip(corners, corners[1:] + corners[:1]):
                if _segments_meet(a, b, c, d):
                    return 0
                best = min(best, _point_to_segment(a, c, d), _point_to_segment(b, c, d), _point_to_segment(c, a, b), _point_to_segment(d, a, b))
    return best if math.isfinite(best) else None


def source_conflicts(points, target_width, objects):
    """The objects within half the target width of the authored centreline, in scene order, worked out here."""
    out = []
    for o in objects:
        if o["group"] in NOT_OBSTACLES or o["kind"] in ("volume", "opening"):
            continue
        clearance = source_clearance(points, [o])
        if clearance <= target_width / 2 + TOLERANCE_M:
            out.append({"objectId": o["id"], "clearanceM": clearance, "corridorIntersects": clearance < target_width / 2 - TOLERANCE_M,
                        "centrelineIntersects": clearance <= TOLERANCE_M, "approximation": "yaw box", "provenance": o["provenance"]})
    return out


def same_conflicts(reported, expected):
    if not isinstance(reported, list) or len(reported) != len(expected):
        return False
    for got, want in zip(reported, expected):
        if not isinstance(got, dict) or set(got) != set(want) or not close(got["clearanceM"], want["clearanceM"]):
            return False
        for key in ("objectId", "approximation", "provenance"):
            if got[key] != want[key]:
                return False
        for key in ("corridorIntersects", "centrelineIntersects"):
            if got[key] is not want[key]:
                return False
    return True


def assembly_source(source):
    """The material-hierarchy fixture's plan and objects, written out again from tests/fixtures/experience/material-assembly.ts.

    Four graphics items on copies of the first object of experiential.json: three
    visual-only parts named after their ids and one authored child that keeps
    the root's name and provenance. `material` is the key each should resolve to.
    """
    base = read_json(source / "experiential.json")
    root, first = base["scene"]["objects"][0], base["plan"]["equipment"][0]
    authored = [("panel", "panel", "visual only", "panel-finish"), ("inherited-panel", "inherited-panel", "visual only", "panel-finish"),
                ("root-inherited", "root-inherited", "visual only", "root-wood"), ("authored-child", root["name"], root["provenance"], None)]
    objects = {key: {"id": key, "name": name, "kind": root["kind"], "size": root["size"], "provenance": provenance, "material": material}
               for key, name, provenance, material in authored}
    equipment = {f"item-{index}": {"id": f"item-{index}", "objectId": key, "zoneId": None, "kind": first["kind"], "ratedWatts": first["ratedWatts"],
                                   "powerSource": first["powerSource"], "notes": first["notes"]}
                 for index, (key, _name, _provenance, _material) in enumerate(authored)}
    return equipment, objects


def compare_with_scene(schedules, by_id, material_by_id, equipment, objects):
    """Every schedule row against the authored equipment item and the scene object it names."""
    WHERE.update(file="installation-components.csv")
    expect(list(by_id) == list(equipment), "installation schedule does not list the authored equipment")
    for filename, rows in schedules.items():
        WHERE.update(file=filename)
        for row in rows:
            item = equipment[row["ID"]]
            expect(row["Object ID"] == item["objectId"] and item["objectId"] in objects, "equipment object id differs from the authored plan")
            scene_object = objects[item["objectId"]]
            expect(scene_object["kind"] == "box", "source scene is outside the geometry this checker recomputes")
            expect([number(row[c]) for c in ("Width (m)", "Depth (m)", "Height (m)")] == [scene_object["size"][k] for k in ("width", "depth", "height")],
                   "equipment size differs from the source scene")
            expect(row["Provenance"] == scene_object["provenance"], "exact or visual proxy label differs from the source scene")
            expect((row["Item"], row["Zone"], row["Material"], row["Power source"], row["Notes"]) ==
                   (scene_object["name"], item["zoneId"] or "", scene_object["material"] or "", item["powerSource"], item["notes"])
                   and (row["Rated W (indicative)"] == "" if item["ratedWatts"] is None else number(row["Rated W (indicative)"]) == item["ratedWatts"]),
                   "equipment row differs from the authored plan and scene")
    WHERE.update(file="material-assignments.csv")
    for key, material in material_by_id.items():
        scene_object = objects[equipment[key]["objectId"]]
        expect((material["Object ID"], material["Item"], material["Equipment kind"], material["Material key"], material["Provenance"]) ==
               (scene_object["id"], scene_object["name"], equipment[key]["kind"], scene_object["material"] or "", scene_object["provenance"]),
               "material row differs from the authored plan and scene")


def join_schedules(directory):
    """Every equipment row must be the installation row with that ID and agree with the material row."""
    WHERE.update(file="installation-components.csv")
    installation = read_rows(directory / "installation-components.csv", EQUIPMENT_FIELDS)
    by_id = {row["ID"]: row for row in installation}
    expect(len(by_id) == len(installation), "equipment id repeated in the installation schedule")
    WHERE.update(file="material-assignments.csv")
    materials = read_rows(directory / "material-assignments.csv", MATERIAL_FIELDS)
    material_by_id = {row["Equipment ID"]: row for row in materials}
    expect(len(material_by_id) == len(materials), "equipment id repeated in the material schedule")
    expect([row["Equipment ID"] for row in materials] == [row["ID"] for row in installation], "material schedule does not list the installation equipment")
    schedules = {}
    for filename, wanted in (("installation-components.csv", None), ("av-equipment.csv", AV_KINDS), ("graphics.csv", {"graphics"})):
        WHERE.update(file=filename)
        rows = installation if wanted is None else read_rows(directory / filename, EQUIPMENT_FIELDS)
        expect(len({row["ID"] for row in rows}) == len(rows), "equipment id repeated in a schedule")
        for row in rows:
            expect(row["ID"] in by_id and row["ID"] in material_by_id, "equipment id is not in the installation and material schedules")
            material = material_by_id[row["ID"]]
            expect(wanted is None or material["Equipment kind"] in wanted, "equipment row is in the wrong schedule")
            expect(row["Object ID"] == by_id[row["ID"]]["Object ID"] == material["Object ID"], "equipment object id differs between schedules")
        schedules[filename] = rows
        if wanted is not None:
            expect([row["ID"] for row in rows] == [row["ID"] for row in installation if material_by_id[row["ID"]]["Equipment kind"] in wanted],
                   "schedule does not list every equipment item of its kind")
    return schedules, by_id, material_by_id


def compare_schedules(schedules, by_id, material_by_id):
    """Run after the source comparison, so a disagreement with the scene is named as such first."""
    for filename, rows in schedules.items():
        WHERE.update(file=filename)
        for row in rows:
            material = material_by_id[row["ID"]]
            expect(row == by_id[row["ID"]], "equipment row differs from the installation schedule")
            expect((row["Item"], row["Material"], row["Provenance"]) == (material["Item"], material["Material key"], material["Provenance"]),
                   "equipment row differs from the material schedule")


def verify_source(root, source=SOURCE):
    """#496: outputs against the authored journey and scene, by code that shares nothing with the writer."""
    routes = joined = 0
    for name in EXPECTED:
        directory = root / ("authored-" + name)
        WHERE.update(fixture="authored-" + name, file="exhibition-layout.json")
        authored = read_json(source / (name + ".json"))
        plan, objects = authored["plan"], {o["id"]: o for o in authored["scene"]["objects"]}
        layout = read_json(directory / "exhibition-layout.json")
        analysis = read_json(directory / "geometry-analysis.json")
        route_rows = read_rows(directory / "visitor-routes.csv", ["ID", "Name", "Distance (m)", "Centreline clearance (m)", "Centred corridor width (m)", "Target width (m)", "Assumed speed (m/s)", "Assumed travel (s)"])
        for listed, filename in ((layout["routes"], "exhibition-layout.json"), (analysis["journeys"]["routes"], "geometry-analysis.json"), (route_rows, "visitor-routes.csv")):
            WHERE.update(file=filename)
            expect([r["ID" if filename.endswith(".csv") else "id"] for r in listed] == [r["id"] for r in plan["routes"]], "routes are not the authored routes in order")
        for index, route in enumerate(plan["routes"]):
            routes += 1
            points = route["points"]
            chainage = [0]
            for a, b in zip(points, points[1:]):
                chainage.append(chainage[-1] + math.hypot(b["x"] - a["x"], b["z"] - a["z"]))
            clearance = source_clearance(points, authored["scene"]["objects"])
            width = None if clearance is None else 2 * clearance
            below = None if width is None else width < route["targetWidthM"]
            # Ordered waypoints: a reversed route keeps its length, so each point is compared in place.
            WHERE.update(file="exhibition-layout.json")
            out = layout["routes"][index]
            expect(out["points"] == points, "ordered waypoints differ from the authored journey")
            WHERE.update(file="geometry-analysis.json")
            journey = analysis["journeys"]["routes"][index]
            expect(len(journey["waypoints"]) == len(points), "ordered waypoints differ from the authored journey")
            for k, waypoint in enumerate(journey["waypoints"]):
                expect(waypoint["index"] == k and waypoint["position"] == points[k], "ordered waypoints differ from the authored journey")
                expect(close(waypoint["chainageM"], chainage[k]), "waypoint chainage differs from the authored journey")
            expect(close(journey["lengthM"], chainage[-1]), "route distance differs from the authored journey")
            expect(same_conflicts(journey["conflicts"], source_conflicts(points, route["targetWidthM"], authored["scene"]["objects"])),
                   "route conflicts differ from the source scene")
            WHERE.update(file="exhibition-layout.json")
            expect(out["name"] == route["name"], "route name differs from the authored journey")
            expect(close(out["lengthM"], chainage[-1]), "route distance differs from the authored journey")
            expect(out["targetWidthM"] == route["targetWidthM"], "target width differs from the authored journey")
            expect(close(out["clearanceM"], clearance) and close(out["centredCorridorWidthM"], width), "available width differs from the source scene")
            expect(out["underTarget"] is below, "below target flag does not follow the available width")
            if ROUTE_REPORT is not None:
                ROUTE_REPORT.append({"fixture": "authored-" + name, "source": name + ".json", "index": index, "routeId": route["id"],
                                     "points": len(points), "lengthM": chainage[-1], "clearanceM": clearance, "corridorWidthM": width,
                                     "targetWidthM": route["targetWidthM"], "underTarget": below,
                                     "sourceSha256": hashlib.sha256((source / (name + ".json")).read_bytes()).hexdigest(),
                                     "layoutSha256": hashlib.sha256((directory / "exhibition-layout.json").read_bytes()).hexdigest()})
            WHERE.update(file="visitor-routes.csv")
            row = route_rows[index]
            expect(row["Name"] == route["name"], "route name differs from the authored journey")
            expect(close(number(row["Distance (m)"]), chainage[-1]), "route distance differs from the authored journey")
            expect(number(row["Target width (m)"]) == route["targetWidthM"], "target width differs from the authored journey")
            expect(close(number(row["Centreline clearance (m)"]), clearance) and close(number(row["Centred corridor width (m)"]), width),
                   "available width differs from the source scene")
        schedules, by_id, material_by_id = join_schedules(directory)
        joined += sum(len(rows) for rows in schedules.values())
        compare_with_scene(schedules, by_id, material_by_id, {e["id"]: e for e in plan["equipment"]}, objects)
        compare_schedules(schedules, by_id, material_by_id)
    # The material hierarchy is authored in TypeScript; its plan and objects are written out again in assembly_source.
    WHERE.update(fixture="authored-material-assembly")
    assembly = join_schedules(root / "authored-material-assembly")
    joined += sum(len(rows) for rows in assembly[0].values())
    compare_schedules(*assembly)  # first, as before: a schedule that disagrees with the others is named as that
    compare_with_scene(*assembly, *assembly_source(source))
    WHERE.update(fixture=None, file=None)
    return {"routesCompared": routes, "equipmentRowsJoined": joined}


def verify_all(root, source=SOURCE):
    result = verify(root)
    result.update(verify_source(root, source))
    return result


def verify(root):
    for name, (lengths, allocated, venue) in EXPECTED.items():
        directory = root / ("authored-" + name)
        WHERE.update(fixture="authored-" + name, file="geometry-analysis.json")
        data = read_json(directory / "geometry-analysis.json")
        assert data["version"] == 1 and data["units"] == "m"
        assert [r["lengthM"] for r in data["journeys"]["routes"]] == lengths
        utilization = data["exhibition"]["utilization"]
        assert utilization["allocatedAreaM2"] == allocated
        assert utilization["venueAreaM2"] == venue
        assert math.isclose(utilization["fraction"], allocated / venue, abs_tol=1e-12)
        assert data["av"]["surface"]["areaM2"] == 9
        assert data["av"]["projection"]["distanceRangeM"] == {"min": 4.8, "max": 8}
        assert data["av"]["led"]["resolution"] == {"width": 1536, "height": 1024}
        assert data["av"]["led"]["inputEvidence"]["kind"] == "explicit-input"
        WHERE.update(file="exhibition-layout.json")
        layout = read_json(directory / "exhibition-layout.json")
        assert layout["units"] == "m" and len(layout["zones"]) == 3
        assert layout["indicativePower"]["knownRatedWatts"] == 0
        assert layout["indicativePower"]["unknownItems"] == 4
        for filename, count in [("graphics.csv", 1), ("av-equipment.csv", 2), ("installation-components.csv", 4), ("experience-zones.csv", 3), ("visitor-routes.csv", len(lengths)), ("material-assignments.csv", 4)]:
            WHERE.update(file=filename)
            with (directory / filename).open(newline="") as stream:
                rows = list(csv.DictReader(stream, strict=True))
            assert len(rows) == count and all(None not in row for row in rows)
            if filename in ["graphics.csv", "av-equipment.csv", "installation-components.csv"]:
                assert all(row["Rated W (indicative)"] == "" and row["Power source"] == "unknown" for row in rows)
            if filename == "visitor-routes.csv":
                assert [float(row["Distance (m)"]) for row in rows] == lengths
            if filename == "installation-components.csv":
                assert {row["Object ID"] for row in rows} == {"graphic", "screen", "speaker", "stand"}
                assert next(r for r in rows if r["Object ID"] == "screen")["Provenance"] == "visual only"
            if filename == "material-assignments.csv":
                assert {r["Object ID"] for r in rows} == {"graphic", "screen", "speaker", "stand"}
                assert all((r["Material key"], r["Material name"], r["Assignment"]) == ("plywood", "plywood", "explicit") for r in rows)
        WHERE.update(file="README.txt")
        assert "no fire" in (directory / "README.txt").read_text()
    # Separate authored hierarchy oracle, independent of the TypeScript resolver.
    directory = root / "authored-material-assembly"
    WHERE.update(fixture="authored-material-assembly", file="material-assignments.csv")
    with (directory / "material-assignments.csv").open(newline="") as stream:
        reader = csv.DictReader(stream, strict=True)
        assert reader.fieldnames == ["Equipment ID", "Object ID", "Item", "Equipment kind", "Material key", "Material name", "Assignment", "Provenance"]
        rows = list(reader)
    assert len(rows) == 4 and {r["Object ID"] for r in rows} == {"panel", "inherited-panel", "root-inherited", "authored-child"}
    expected = {
        "panel": ("panel-finish", 'Panel "A", satin\nowner label', "explicit", "visual only"),
        "inherited-panel": ("panel-finish", 'Panel "A", satin\nowner label', "inherited", "visual only"),
        "root-inherited": ("root-wood", "Root plywood", "inherited", "visual only"),
        "authored-child": ("", "", "unassigned", "exact"),
    }
    assert [r["Equipment ID"] for r in rows] == ["item-0", "item-1", "item-2", "item-3"]
    for row in rows:
        assert (row["Material key"], row["Material name"], row["Assignment"], row["Provenance"]) == expected[row["Object ID"]]
    assert rows[3]["Item"] == "Arrival graphic"
    WHERE.update(file="exhibition-layout.json")
    layout = read_json(directory / "exhibition-layout.json")
    assert layout["indicativePower"]["knownRatedWatts"] == 0 and layout["indicativePower"]["unknownItems"] == 4
    WHERE.update(fixture=None, file=None)
    assert len(list(root.glob("*/*"))) == 53
    return {"fixtures": 5, "materialFixtures": 1, "jsonFiles": 11, "csvFiles": 36, "readmeFiles": 6, "files": 53, "failures": 0}


def _edit_json(path, change):
    data = read_json(path)
    change(data)
    path.write_text(json.dumps(data))


def _edit_csv(path, change):
    with path.open(newline="") as stream:
        reader = csv.DictReader(stream); fields = reader.fieldnames; rows = list(reader)
    change(rows)
    with path.open("w", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=fields, quoting=csv.QUOTE_ALL); writer.writeheader(); writer.writerows(rows)


def _reverse_route(directory):
    _edit_json(directory / "exhibition-layout.json", lambda d: d["routes"][0]["points"].reverse())
    def waypoints(d):
        points = d["journeys"]["routes"][0]["waypoints"]
        for waypoint, position in zip(points, [w["position"] for w in reversed(points)]):
            waypoint["position"] = position
    _edit_json(directory / "geometry-analysis.json", waypoints)


# #496 (control, corruption of authored-museum, fixed reason). All were accepted before verify_source.
SOURCE_CONTROLS = [
    ("reversed-route", _reverse_route, "ordered waypoints differ from the authored journey"),
    ("inverted-width-flag", lambda d: _edit_json(d / "exhibition-layout.json", lambda j: j["routes"][0].update(underTarget=not j["routes"][0]["underTarget"])),
     "below target flag does not follow the available width"),
    ("layout-route-distance", lambda d: _edit_json(d / "exhibition-layout.json", lambda j: j["routes"][0].update(lengthM=19)),
     "route distance differs from the authored journey"),
    ("screen-size", lambda d: _edit_csv(d / "av-equipment.csv", lambda rows: rows[0].update({"Width (m)": "30"})),
     "equipment size differs from the source scene"),
    ("stale-equipment-id", lambda d: _edit_csv(d / "av-equipment.csv", lambda rows: rows[0].update({"ID": "e-screen-old"})),
     "equipment id is not in the installation and material schedules"),
    ("proxy-as-exact", lambda d: _edit_csv(d / "av-equipment.csv", lambda rows: rows[0].update({"Provenance": "exact"})),
     "exact or visual proxy label differs from the source scene"),
    # Review of #496: a second copy of the width evidence, a route name, and one wrong size written to every schedule.
    ("conflict-clearance", lambda d: _edit_json(d / "geometry-analysis.json", lambda j: [c.update(clearanceM=9, corridorIntersects=False) for c in j["journeys"]["routes"][0]["conflicts"]]),
     "route conflicts differ from the source scene"),
    ("route-name", lambda d: _edit_json(d / "exhibition-layout.json", lambda j: j["routes"][0].update(name="Another route")),
     "route name differs from the authored journey"),
    ("assembly-size-everywhere", lambda d: [_edit_csv(d.parent / "authored-material-assembly" / f, lambda rows: rows[0].update({"Width (m)": "30"})) for f in ("graphics.csv", "installation-components.csv")],
     "equipment size differs from the source scene"),
]


def self_test(root, source=SOURCE):
    for change, corrupt, reason in SOURCE_CONTROLS:
        with tempfile.TemporaryDirectory(prefix="experience-negative-") as temp:
            copy = Path(temp) / "results"
            shutil.copytree(root, copy)
            corrupt(copy / "authored-museum")
            try:
                verify_all(copy, source)
            except Mismatch as error:
                if error.reason == reason:
                    continue
                raise AssertionError("Negative control failed for another reason: " + change)
            except (AssertionError, ValueError, KeyError, FileNotFoundError, csv.Error):
                raise AssertionError("Negative control failed for another reason: " + change)
            raise AssertionError("Negative control was accepted: " + change)
    # Ensure plausible but wrong geometry, units and invented known power fail.
    for change in ["area", "units", "power", "missing", "material-inheritance", "material-provenance"]:
        with tempfile.TemporaryDirectory(prefix="experience-negative-") as temp:
            copy = Path(temp) / "results"
            shutil.copytree(root, copy)
            directory = copy / "authored-museum"
            if change in ["area", "units"]:
                target = directory / "geometry-analysis.json"
                data = read_json(target)
                if change == "area":
                    data["exhibition"]["utilization"]["allocatedAreaM2"] += 1
                else:
                    data["units"] = "ft"
                target.write_text(json.dumps(data))
            elif change == "power":
                target = directory / "graphics.csv"
                target.write_text(target.read_text().replace('"unknown"', '"manufacturer"'))
            elif change.startswith("material-"):
                target = copy / "authored-material-assembly" / "material-assignments.csv"
                with target.open(newline="") as stream:
                    reader = csv.DictReader(stream); fields = reader.fieldnames; rows = list(reader)
                if change == "material-inheritance":rows[1]["Material key"] = "root-wood"
                else:rows[1]["Provenance"] = "exact"
                with target.open("w", newline="") as stream:
                    writer = csv.DictWriter(stream, fieldnames=fields); writer.writeheader(); writer.writerows(rows)
            else:
                (directory / "graphics.csv").unlink()
            try:
                verify_all(copy, source)
            except (AssertionError, ValueError, FileNotFoundError):
                continue
            raise AssertionError("Negative control was accepted: " + change)
    return 6 + len(SOURCE_CONTROLS)


CHECK_FUNCTIONS = {"verify", "verify_source", "join_schedules", "compare_schedules", "compare_with_scene", "assembly_source", "source_clearance",
                   "source_conflicts", "read_rows"}


def failure(error):
    """Fixture, file and checker line of a failed readback: ids and a line number only, no values."""
    frames = [f for f in traceback.extract_tb(error.__traceback__) if f.name in CHECK_FUNCTIONS]
    out = {"status": "failed", "fixture": WHERE["fixture"], "file": WHERE["file"],
           "checkLine": frames[-1].lineno if frames else None, "error": type(error).__name__}
    if isinstance(error, Mismatch):
        out["reason"] = error.reason
    return out


def main(argv):
    """Exit codes: 0 pass, 2 a readback or source comparison failed, 4 a negative control was not rejected as expected."""
    root = Path(argv[0])
    source = Path(argv[argv.index("--source") + 1]) if "--source" in argv else SOURCE
    report = Path(argv[argv.index("--report") + 1]) if "--report" in argv else None
    global ROUTE_REPORT
    ROUTE_REPORT = [] if report else None
    try:
        result = verify_all(root, source)
    except (AssertionError, ValueError, KeyError, IndexError, TypeError, FileNotFoundError, csv.Error) as error:
        print(json.dumps(failure(error)))
        return 2
    if report:
        checker = hashlib.sha256(Path(__file__).read_bytes()).hexdigest()
        report.write_text(json.dumps({"schema": "scenographist.experience-routes/1", "checkerSha256": checker,
                                      "toleranceM": TOLERANCE_M, "routes": ROUTE_REPORT}, indent=2) + "\n")
    ROUTE_REPORT = None
    if "--self-test" in argv[1:]:
        try:
            result["rejectedNegativeControls"] = self_test(root, source)
        except AssertionError as error:
            print(json.dumps({"status": "control-accepted", "control": str(error).rpartition(": ")[2]}))
            return 4
    result["status"] = "passed"
    print(json.dumps(result))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
