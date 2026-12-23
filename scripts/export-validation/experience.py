"""Independent CPython csv readback of the #140/#47 installer schedules.

The expected values come from the stored scene (experience/scene.json), never
from the writer's header constants or its own parseCsv.
"""
import csv
from io import StringIO
import re
from core import load, require, near

FILES = ("graphics-schedule.csv", "power-av-schedule.csv", "visitor-route.csv")
UNIT = re.compile(r"\((m|m2|s|deg|W)\)$")
SOURCE = 'take 2 "Install, "pass" 2", scene revision {revision}'


def guarded(text):
    # Spreadsheet formula guard: free text starting with = + - @ gets one leading apostrophe.
    return "'" + text if re.match(r"\s*[=+@-]", text) else text


def table(name, text):
    require(text.endswith("\r\n"), f"{name}: last record is not CRLF-terminated")
    try:
        rows = list(csv.reader(StringIO(text, newline=""), strict=True))
    except csv.Error as error:
        raise ValueError(f"{name}: {error}") from error
    require(len(rows) > 1, f"{name}: no data rows")
    header = rows[0]
    require(len(set(header)) == len(header), f"{name}: duplicate header")
    for i, row in enumerate(rows[1:], 2):
        require(len(row) == len(header), f"{name}: record {i} has {len(row)} fields, header has {len(header)}")
    # A column whose cells are all numbers must name its unit; only the stop ordinal is unitless.
    for c, h in enumerate(header):
        values = [r[c] for r in rows[1:] if r[c] != ""]
        if values and h != "Stop" and all(re.fullmatch(r"-?\d+(\.\d+)?(e-?\d+)?", v) for v in values):
            require(UNIT.search(h), f"{name}: numeric column {h!r} has no unit")
    return header, [dict(zip(header, r)) for r in rows[1:]]


def experience_csv_checks(root, overrides=None):
    base = root / "experience"
    scene = load(base / "scene.json")
    plan = scene["settings"]["lens-experience"]
    objects = {o["id"]: o for o in scene["objects"]}
    source = SOURCE.format(revision=scene["revision"])
    texts = {}
    for name in FILES:
        with (base / name).open(newline="", encoding="utf-8") as stream:
            texts[name] = (overrides or {}).get(name, stream.read())
    out = {}

    header, rows = table("graphics", texts["graphics-schedule.csv"])
    require(header[-1] == "Bottom (m)", "graphics: Bottom (m) is not the last column")
    graphics = [e for e in plan["equipment"] if e["kind"] == "graphics"]
    require([r["Surface ID"] for r in rows] == [e["id"] for e in graphics], "graphics: rows are not the saved graphics, in order")
    for row, e in zip(rows, graphics):
        o = objects[e["objectId"]]
        near([float(row[k]) for k in ("Width (m)", "Height (m)", "Depth (m)")], [o["size"]["width"], o["size"]["height"], o["size"]["depth"]])
        near([float(row[k]) for k in ("X (m)", "Y (m)", "Z (m)")], [o["position"]["x"], o["position"]["y"], o["position"]["z"]])
        near([float(row["Bottom (m)"])], [o["position"]["y"] - o["size"]["height"] / 2])
        near([float(row["Bottom (m)"])], [float(row["Y (m)"]) - float(row["Height (m)"]) / 2])
        require(row["Notes"] == guarded(e["notes"] or ""), f"graphics: notes for {e['id']} changed")
        require(row["Source"] == source, f"graphics: source {row['Source']!r}")
    out["graphicsRows"] = len(rows)

    header, rows = table("power-av", texts["power-av-schedule.csv"])
    require(header[-1] == "Bottom (m)", "power-av: Bottom (m) is not the last column")
    devices = [e for e in plan["equipment"] if e["kind"] != "graphics" or e["ratedWatts"] is not None or e["powerSource"] != "unknown"]
    require([r["Device ID"] for r in rows] == [e["id"] for e in devices], "power-av: rows are not the relevant saved devices, in order")
    for row, e in zip(rows, devices):
        o = objects[e["objectId"]]
        require(row["Location evidence"] == "assumed", f"power-av: {e['id']} location is {row['Location evidence']!r}")
        if e["ratedWatts"] is None:
            require(row["Rated power (W)"] == "" and row["Power evidence"] == "missing", f"power-av: {e['id']} missing rating reads {row['Rated power (W)']!r}/{row['Power evidence']!r}")
        else:
            near([float(row["Rated power (W)"])], [e["ratedWatts"]])
            require(row["Power evidence"] == "assumed", f"power-av: {e['id']} rating promoted to {row['Power evidence']!r}")
        near([float(row["Bottom (m)"])], [o["position"]["y"] - o["size"]["height"] / 2])
        require(row["Notes"] == guarded(e["notes"] or ""), f"power-av: notes for {e['id']} changed")
        require(row["Source"] == source, f"power-av: source {row['Source']!r}")
    out["powerAvRows"] = len(rows)
    out["missingRatings"] = sum(r["Power evidence"] == "missing" for r in rows)

    header, rows = table("route", texts["visitor-route.csv"])
    expected = [(r["id"], i + 1, s, z) for r in plan["routes"] for i, (s, z) in enumerate(zip(r["stopIds"], r["zoneIds"]))]
    got = [(r["Route ID"], int(r["Stop"]), r["Stop ID"], r["Zone ID"]) for r in rows]
    require(got == expected, "route: stops are not the saved stopIds/zoneIds, numbered from 1")
    seen = set()
    for row in rows:
        require(row["Revisit"] == ("yes" if (row["Route ID"], row["Zone ID"]) in seen else "no"), f"route: revisit flag for {row['Stop ID']}")
        seen.add((row["Route ID"], row["Zone ID"]))
        require(row["Source"] == source, f"route: source {row['Source']!r}")
    out["routeStops"] = len(rows)
    return out
