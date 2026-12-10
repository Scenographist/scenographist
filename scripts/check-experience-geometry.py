"""Independent stdlib readback of five offline prototypes, not application compatibility."""
import csv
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


def self_test(root):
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
                verify(copy)
            except (AssertionError, ValueError, FileNotFoundError):
                continue
            raise AssertionError("Negative control was accepted: " + change)
    return 6


def failure(error):
    """Fixture, file and checker line of a failed readback: ids and a line number only, no values."""
    frames = [f for f in traceback.extract_tb(error.__traceback__) if f.name == "verify"]
    return {"status": "failed", "fixture": WHERE["fixture"], "file": WHERE["file"],
            "checkLine": frames[-1].lineno if frames else None, "error": type(error).__name__}


if __name__ == "__main__":
    # Exit codes: 0 pass, 2 a readback failed (the JSON line names fixture, file and check line),
    # 4 a negative control was accepted.
    root = Path(sys.argv[1])
    try:
        result = verify(root)
    except (AssertionError, ValueError, KeyError, FileNotFoundError, csv.Error) as error:
        print(json.dumps(failure(error)))
        sys.exit(2)
    if "--self-test" in sys.argv[2:]:
        try:
            result["rejectedNegativeControls"] = self_test(root)
        except AssertionError as error:
            print(json.dumps({"status": "control-accepted", "control": str(error).rpartition(": ")[2]}))
            sys.exit(4)
    result["status"] = "passed"
    print(json.dumps(result))
