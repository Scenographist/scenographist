"""MVR fixture-identity probe (#144/#148): writer archive against BlenderDMX.

  python mvr_identity.py <dir> <out.json>

<dir> holds what run_gdtf_modes.sh writes: identity-{base,edited,replaced}
[-flat].mvr from mvr-identity-fixture.ts, each with a fresh BlenderDMX readback
<name>.json (blenderdmx_modes.py), and reimport-{edited,replaced}[-flat].json
(blenderdmx_reimport.py: the base rig, then the edited or replaced rig into the
same show). Checks, nested and flat:

  writer    rename and reorder keep every fixture UUID; replacement gives the
            replaced fixture a new UUID with the same name, id and patch;
  receiver  a fresh import keeps each fixture's UUID, name, fixture id, mode and
            patch; re-importing the edited rig updates the renamed fixture in
            place; re-importing the replaced rig keeps the old fixture and adds
            the new one, so two fixtures share the patch (recorded behaviour).

It also records the Blender object names, which BlenderDMX numbers in import
order. Exit 1 if any check fails.
"""
import json
import sys
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path


def archive(mvr: Path) -> dict[str, dict]:
    root = ET.fromstring(zipfile.ZipFile(mvr).read("GeneralSceneDescription.xml"))
    out = {}
    for f in root.iter("Fixture"):
        a = int(f.findtext("Addresses/Address"))
        out[f.get("uuid").upper()] = {"name": f.get("name"), "fixtureId": f.findtext("FixtureID"),
                                      "mode": f.findtext("GDTFMode"), "patch": f"{(a - 1) // 512 + 1}.{(a - 1) % 512 + 1}"}
    return out


def received(rb: Path) -> dict[str, dict]:
    return {f["uuid"].upper(): {"name": f["userFixtureName"], "fixtureId": f["fixtureId"], "mode": f["mode"],
                                "patch": f"{f['breaks'][0]['universe']}.{f['breaks'][0]['address']}", "object": f["name"]}
            for f in json.loads(rb.read_text())["fixtures"]}


def main() -> int:
    d, out = Path(sys.argv[1]), Path(sys.argv[2])
    fails, result = [], {"forms": {}}
    for form in ("", "-flat"):
        label = "flat" if form else "nested"
        w = {k: archive(d / f"identity-{k}{form}.mvr") for k in ("base", "edited", "replaced")}
        r = {k: received(d / f"identity-{k}{form}.json") for k in ("base", "edited", "replaced")}
        rows = {}
        # Writer.
        rows["writer: rename and reorder keep UUIDs"] = set(w["edited"]) == set(w["base"])
        renamed = [u for u in w["base"] if w["edited"][u]["name"] != w["base"][u]["name"]]
        rows["writer: exactly one fixture renamed"] = len(renamed) == 1
        gone, new = set(w["base"]) - set(w["replaced"]), set(w["replaced"]) - set(w["base"])
        rows["writer: replacement gives one new UUID"] = len(gone) == 1 and len(new) == 1
        if len(gone) == 1 and len(new) == 1:
            g, n = w["base"][next(iter(gone))], w["replaced"][next(iter(new))]
            rows["writer: replacement keeps name, id, mode and patch"] = {k: g[k] for k in g} == {k: n[k] for k in n}
        # Receiver, fresh import.
        for k in ("base", "edited", "replaced"):
            rows[f"receiver: {k} fresh import matches the archive"] = set(r[k]) == set(w[k]) and all(
                {f: r[k][u][f] for f in ("name", "fixtureId", "mode", "patch")} == w[k][u] for u in w[k])
        # Receiver, re-import into the same show.
        re_ed = json.loads((d / f"reimport-edited{form}.json").read_text())
        re_rp = json.loads((d / f"reimport-replaced{form}.json").read_text())
        after = {f["uuid"]: f for f in re_ed["second"]}
        before = {f["uuid"]: f for f in re_ed["first"]}
        rows["receiver: re-import of the edited rig updates in place"] = set(after) == set(before) and all(
            after[u]["userFixtureName"] == w["edited"][u]["name"] and after[u]["name"] == before[u]["name"] for u in after)
        second = {f["uuid"]: f for f in re_rp["second"]}
        dup = sorted(p for p in {x for f in re_rp["second"] for x in f["patch"]}
                     if sum(p in f["patch"] for f in re_rp["second"]) > 1)
        rows["receiver: re-import of the replaced rig keeps the old fixture and adds the new"] = (
            set(second) == set(w["base"]) | set(w["replaced"]) and len(second) == len(w["base"]) + 1)
        for name, ok in rows.items():
            if not ok:
                fails.append(f"{label}: {name}")
        result["forms"][label] = {
            "rows": rows,
            "renamed": [{"uuid": u, "from": w["base"][u]["name"], "to": w["edited"][u]["name"]} for u in renamed],
            "replaced": {"old": sorted(gone), "new": sorted(new)},
            "blenderObjectNames": {k: {u: r[k][u]["object"] for u in sorted(r[k])} for k in ("base", "edited")},
            "reimportReplacedSharedPatch": dup,
        }
    result["ok"] = not fails
    out.write_text(json.dumps(result, indent=1))
    for form, v in result["forms"].items():
        for name, ok in v["rows"].items():
            print(f"{'ok  ' if ok else 'FAIL'} {form}: {name}")
        print(f"     {form}: re-import of the replaced rig leaves patch shared at {v['reimportReplacedSharedPatch']}")
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main())
