"""GDTF multi-mode probe (#144/#148): archive, parser and receiver rows.

  python gdtf_modes.py probes <writer.mvr> <out dir>
      Writes two HAND-EDITED copies of the writer's archive. They are receiver
      probes, not writer output:
        probe-footprint.mvr  "Show 3ch" carries Pan, Tilt (2 channels) instead
                             of Dimmer, Pan, Tilt, so the two modes of one
                             profile differ in order and footprint;
        probe-unknown.mvr    moving head 2 names "Absent 3ch", a mode its
                             profile does not have.
  python gdtf_modes.py check <dir> <out.json>
      For each <name>.mvr in <dir> with a receiver readback <name>.json
      (blenderdmx_modes.py), compares the archive (MVR XML and the GDTF's
      DMXMode, read with ElementTree), the parser (pygdtf) and the receiver.
      multimode-flat and the probes have the fixed expectations in EXPECT.
      Every other archive (multimode-nested, <rig>-appdefault[-flat]) must
      return the mode it declares, the type's single layout (LAYOUT) and its
      own patch. Exit 1 if an expectation does not hold.
"""
import io
import json
import re
import sys
import xml.etree.ElementTree as ET
import zipfile
from importlib import metadata
from pathlib import Path

import pygdtf

MH = "Scenographist@Generic_Moving_Head_18deg.gdtf"


def rewrite(src: Path, dst: Path, kind: str) -> None:
    zin = zipfile.ZipFile(src)
    with zipfile.ZipFile(dst, "w", zipfile.ZIP_DEFLATED) as zout:
        for info in zin.infolist():
            data = zin.read(info.filename)
            if kind == "footprint" and info.filename == MH:
                gdtf = zipfile.ZipFile(io.BytesIO(data))
                xml = gdtf.read("description.xml").decode()
                m = re.search(r'(<DMXMode Name="Show 3ch".*?<DMXChannels>)(.*?)(</DMXChannels>)', xml, re.S)
                ch = re.findall(r"<DMXChannel .*?</DMXChannel>", m.group(2), re.S)
                assert len(ch) == 3, "expected Dimmer, Pan, Tilt"
                pan = ch[1].replace('Offset="2"', 'Offset="1"')
                tilt = ch[2].replace('Offset="3"', 'Offset="2"')
                xml = xml[: m.start(2)] + "\n        " + pan + "\n        " + tilt + "\n      " + xml[m.end(2) :]
                buf = io.BytesIO()
                with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
                    z.writestr("description.xml", xml)
                data = buf.getvalue()
            if kind == "unknown" and info.filename == "GeneralSceneDescription.xml":
                text = data.decode()
                assert text.count("<GDTFMode>Show 3ch<") == 1
                data = text.replace("<GDTFMode>Show 3ch<", "<GDTFMode>Absent 3ch<").encode()
            zout.writestr(info.filename, data)


def patch(absolute: int) -> str:
    return f"{(absolute - 1) // 512 + 1}.{(absolute - 1) % 512 + 1}"


def archive_rows(mvr: Path) -> list[dict]:
    z = zipfile.ZipFile(mvr)
    root = ET.fromstring(z.read("GeneralSceneDescription.xml"))
    rows = []
    for f in root.iter("Fixture"):
        spec, mode = f.findtext("GDTFSpec"), f.findtext("GDTFMode")
        gdtf_bytes = z.read(spec)
        desc = ET.fromstring(zipfile.ZipFile(io.BytesIO(gdtf_bytes)).read("description.xml"))
        modes = {
            m.get("Name"): [c.find("LogicalChannel").get("Attribute") for c in m.findall("./DMXChannels/DMXChannel")]
            for m in desc.iter("DMXMode")
        }
        parsed = pygdtf.FixtureType(io.BytesIO(gdtf_bytes))
        parser_modes = {m.name: [c.logical_channels[0].attribute.str_link for c in m.dmx_channels] for m in parsed.dmx_modes}
        rows.append({
            "uuid": f.get("uuid").upper(),
            "name": f.get("name"),
            "profile": spec,
            "mode": mode,
            "profileModes": list(modes),
            "archiveChannels": modes.get(mode),
            "parserChannels": parser_modes.get(mode),
            "patch": patch(int(f.findtext("Addresses/Address"))),
        })
    return rows


# The writer's single layout per type (modeChannels in shared/export/mvr.ts).
LAYOUT = {"Generic_Moving_Head": ["Dimmer", "Pan", "Tilt"]}


def layout(profile: str) -> list[str]:
    return next((v for k, v in LAYOUT.items() if k in profile), ["Dimmer"])


# What each archive must show. None: the mode is not in the profile.
EXPECT = {
    "multimode-flat": {
        "concert moving head 1": ("Generic 3ch", ["Dimmer", "Pan", "Tilt"], "1.1"),
        "concert moving head 2": ("Show 3ch", ["Dimmer", "Pan", "Tilt"], "1.510"),
        "concert wash 3": ("Generic 1ch", ["Dimmer"], "2.1"),
        "concert wash 4": ("Studio 1ch", ["Dimmer"], "2.512"),
    },
    "probe-footprint": {
        "concert moving head 1": ("Generic 3ch", ["Dimmer", "Pan", "Tilt"], "1.1"),
        "concert moving head 2": ("Show 3ch", ["Pan", "Tilt"], "1.510"),
        "concert wash 3": ("Generic 1ch", ["Dimmer"], "2.1"),
        "concert wash 4": ("Studio 1ch", ["Dimmer"], "2.512"),
    },
    # The receiver substitutes the profile's first mode for an unknown one.
    "probe-unknown": {
        "concert moving head 1": ("Generic 3ch", ["Dimmer", "Pan", "Tilt"], "1.1"),
        "concert moving head 2": ("Generic 3ch", ["Dimmer", "Pan", "Tilt"], "1.510"),
        "concert wash 3": ("Generic 1ch", ["Dimmer"], "2.1"),
        "concert wash 4": ("Studio 1ch", ["Dimmer"], "2.512"),
    },
}


EXPECT["multimode-nested"] = EXPECT["multimode-flat"]
APP_DEFAULT = {"profile": "1ch", "fresnel": "1ch", "wash": "1ch", "moving head": "3ch"}


def app_default_expect(name: str) -> dict:
    """<rig>-appdefault[-flat]: the Stage default mode, the type's layout, the rig's patch."""
    rig_id = name.removesuffix("-flat").removesuffix("-appdefault")
    rigs = json.loads((Path(__file__).resolve().parents[2] / "tests/fixtures/mvr/rigs.json").read_text())
    rig = next(r for r in rigs if r["id"] == rig_id)
    out = {}
    for o in rig["scene"]["objects"]:
        if o["kind"] == "fixture":
            p = o["params"]
            channels = LAYOUT["Generic_Moving_Head"] if p["type"] == "moving head" else ["Dimmer"]
            out[o["name"]] = (APP_DEFAULT[p["type"]], channels, f"{p['universe']}.{p['address']}")
    return out


def check(d: Path, out: Path) -> int:
    result, fails = {"parser": f"pygdtf {metadata.version('pygdtf')}", "archives": {}}, []
    names = list(EXPECT) + sorted(p.stem for p in d.glob("*.mvr") if p.stem not in EXPECT)
    for name in names:
        mvr, rb = d / f"{name}.mvr", d / f"{name}.json"
        received = json.loads(rb.read_text())
        result.setdefault("receiver", {k: received.get(k) for k in ("tool", "toolVersion", "blender", "blenderBuildHash", "importer")})
        by_uuid = {f["uuid"].upper(): f for f in received["fixtures"]}
        expect = EXPECT.get(name) or app_default_expect(name)
        rows = []
        for a in archive_rows(mvr):
            r = by_uuid.get(a["uuid"], {})
            b = r.get("breaks") or [{}]
            got = {
                "mode": r.get("mode"),
                "profile": r.get("profile"),
                "channels": r.get("channels"),
                "patch": f"{b[0].get('universe')}.{b[0].get('address')}",
                "footprint": r.get("footprint"),
            }
            mode, channels, at = expect[a["name"]]
            absent = name == "probe-unknown" and a["name"] == "concert moving head 2"
            # Writer archives carry the type's single layout, and every fixture's mode is in its profile.
            ok_layout = name.startswith("probe-") or a["archiveChannels"] == layout(a["profile"])
            ok = (got["mode"], got["channels"], got["patch"], got["profile"]) == (mode, channels, at, a["profile"]) \
                and got["footprint"] == len(channels) and a["patch"] == at and (a["mode"] in a["profileModes"]) != absent and ok_layout
            if not absent:
                ok = ok and a["archiveChannels"] == channels and a["parserChannels"] == channels
            else:
                ok = ok and a["archiveChannels"] is None and a["parserChannels"] is None
            if not ok:
                fails.append(f"{name}: {a['name']}: archive {a} receiver {got}")
            rows.append({**{k: a[k] for k in ("name", "profile", "mode", "profileModes", "archiveChannels", "parserChannels", "patch")},
                         "receiver": got, "ok": ok})
        result["archives"][name] = rows
    result["ok"] = not fails
    out.write_text(json.dumps(result, indent=1))
    for f in fails:
        print("FAIL", f)
    for name, rows in result["archives"].items():
        for r in rows:
            g = r["receiver"]
            print(f"{'ok  ' if r['ok'] else 'FAIL'} {name}: {r['name']}: file {r['mode']} {r['archiveChannels']} {r['patch']}"
                  f" -> received {g['mode']} {g['channels']} {g['patch']} ({g['footprint']} ch)")
    return 1 if fails else 0


if __name__ == "__main__":
    cmd, *args = sys.argv[1:]
    if cmd == "probes":
        src, out = Path(args[0]), Path(args[1])
        for kind in ("footprint", "unknown"):
            rewrite(src, out / f"probe-{kind}.mvr", kind)
        sys.exit(0)
    sys.exit(check(Path(args[0]), Path(args[1])))
