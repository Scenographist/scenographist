"""Compare independently measured BlenderDMX pose/aim and MVR/GDTF patch."""
import hashlib
import json
import math
import sys
from io import BytesIO
from pathlib import Path
from zipfile import ZipFile
from xml.etree import ElementTree as ET

import numpy as np

z_up = np.array(((1, 0, 0), (0, 0, -1), (0, 1, 0)))


def xyz(p):
    return np.array([p[k] for k in "xyz"])


def authored_rotation(value):
    x, y, z = [math.radians(float(value[k])) for k in "xyz"]
    cx, sx, cy, sy, cz, sz = math.cos(x), math.sin(x), math.cos(y), math.sin(y), math.cos(z), math.sin(z)
    return z_up @ np.array(((cz, -sz, 0), (sz, cz, 0), (0, 0, 1))) @ np.array(
        ((cy, 0, sy), (0, 1, 0), (-sy, 0, cy))) @ np.array(((1, 0, 0), (0, cx, -sx), (0, sx, cx))) @ z_up.T


def checked_position(actual, expected):
    return float(np.linalg.norm(np.array(actual) - expected)) <= 0.001


def qualify(root):
    evidence = []
    for file in sorted(root.glob("*-source.json")):
        venue = file.name.removesuffix("-source.json")
        inputs = [o for o in json.loads(file.read_text())["objects"] if o["kind"] == "fixture" and o["visible"]]
        by_channel = {f["params"]["channel"]: f for f in inputs}
        for mode in ("flat", "nested"):
            name = f"{venue}-{mode}"
            data = json.loads((root / f"{name}-receiver.json").read_text())
            packet = root / f"{name}.mvr"
            with ZipFile(packet) as archive:
                xml = ET.fromstring(archive.read("GeneralSceneDescription.xml"))
                records = {int(f.findtext("FixtureIDNumeric")): f for f in xml.findall(".//Fixture")}
                assert len(records) == len(by_channel) == len(data["fixtures"])
                output = []
                for measured in data["fixtures"]:
                    channel = int(measured["fixtureIdNumeric"])
                    source = by_channel[channel]
                    p = source["params"]
                    fixture = records[channel]
                    assert measured["uuid"].lower() == fixture.attrib["uuid"].lower()
                    assert measured["mode"] == p["mode"] == fixture.findtext("GDTFMode")
                    breaks = {e["break"]: (e["universe"], e["address"]) for e in measured["breaks"]}
                    expected_breaks = {1: (p["universe"], p["address"])}
                    assert data["unitScale"] == 1
                    custom = p.get("authoredDmx")
                    if custom:
                        expected_breaks.update((b["break"], (b["universe"], b["address"])) for b in custom["additionalBreaks"])
                    assert breaks == expected_breaks
                    profile = archive.read(fixture.findtext("GDTFSpec"))
                    with ZipFile(BytesIO(profile)) as gdtf:
                        desc = ET.fromstring(gdtf.read("description.xml"))
                    channels = next(n for n in desc.findall(".//DMXMode") if n.get("Name") == p["mode"]).findall(".//DMXChannel")
                    if custom:
                        assert [(int(n.get("DMXBreak")), [int(v) for v in n.get("Offset").split(",")]) for n in channels] == [
                            (c["break"], c["offsets"]) for c in custom["channels"]]
                    actual = np.array(measured["rootMatrixWorld"])
                    expected = z_up @ xyz(source["position"])
                    focus = z_up @ xyz(p["focus"])
                    target = measured["targetWorld"]
                    position = actual[:3, 3]
                    error = float(np.linalg.norm(position - expected))
                    mounting = float(np.max(np.abs(actual[:3, :3] - authored_rotation(source["rotation"]))))
                    direction = focus - expected
                    beam = measured.get("aim")
                    delta = None
                    if beam and np.linalg.norm(direction) > 0:
                        observed_beam = -np.array(beam["matrixWorld"])[:3, 2]
                        delta = float(math.degrees(math.acos(min(1, max(-1, np.dot(observed_beam, direction) /
                                                        (np.linalg.norm(observed_beam) * np.linalg.norm(direction)))))))
                    if mode == "flat":
                        assert checked_position(position, expected), f"{name}:{source['id']}: position exceeds 1 mm"
                        assert not checked_position(position + np.array((.01, 0, 0)), expected), "missed deliberate 10 mm shift"
                    output.append({"id": source["id"], "mode": p["mode"], "position_error_mm": error * 1000,
                                   "mount_matrix_max_error": mounting, "aim_error_deg": delta,
                                   "focus_position_within_1mm": target is not None and checked_position(target, focus),
                                   "breaks": breaks, "definition_sha256": hashlib.sha256(profile).hexdigest(),
                                   "source_provenance": source["provenance"]})
            evidence.append({"venue": venue, "hierarchy": mode, "reader": data["tool"], "version": data["toolVersion"],
                             "blender": data["blender"], "packet_sha256": hashlib.sha256(packet.read_bytes()).hexdigest(),
                             "fixtures": output})
    assert len(evidence) == 10 and sum(len(r["fixtures"]) for r in evidence if r["hierarchy"] == "flat") == 15
    return {"cases": evidence, "positionToleranceMm": 1, "positionNegativeControlMm": 10, "liveOutput": "disabled"}


if __name__ == "__main__":
    print(json.dumps(qualify(Path(sys.argv[1])), indent=2))
