"""Measurements behind the BlenderDMX record (#144, #148): units, nested and
flat, and where the first pose discrepancy appears. Measurement only; it
changes no expectation of check_blenderdmx.py.

Usage:
  python measure_blenderdmx.py <mvr dir> <readback dir> <out.json>
      [--source <blender-dmx checkout>] [--expect <measurement record.json>]
      [--record <docs/receiving/...-blenderdmx.json>]

Inputs are what run_blenderdmx.sh writes. Expectations come from the scene
documents and the MVR contract, as in check_blenderdmx.py (whose helpers this
reuses). Three stages are compared for every fixture:

  scene   the Studio pose, mapped to Z up: C(x, y, z) = (x, -z, y)
  file    the MVR file's matrices composed parent by parent (the writer)
  return  BlenderDMX's root object world matrix after import (the receiver)

Units:
  * The receiver's settings: Blender's scene unit scale, and the importer's
    MVR_UNIT_SCALE constant (read from the pinned checkout with --source).
  * The observed scale: for every pair of fixtures on the same bar and under
    the same parent, the distance between them in the return over the
    distance between their two scene positions (metres). The bar offset
    difference is recorded beside it as the known along-bar length. A pair
    under one parent keeps its distance even if that parent's transform is
    dropped, so it measures units on nested files too; a pair split across
    parents would measure the dropped transform instead, and is skipped.

First discrepancy, per fixture and attribute (position, orientation):
  writer     the file, composed per the spec, does not match the scene
  receiver   the file matches the scene but the return does not. Then:
             "group transform not composed" when the return equals the
             fixture's local MVR matrix (the GroupObject matrices above it
             were not applied); "aim constraint" when BlenderDMX's Track To
             drives the body; otherwise "other".

With --record, each position and orientation error is checked against the
committed dated record's rows (to 1e-6). With --expect, the categories must
equal the committed measurement. Either difference exits 1, as does any
writer error.
"""

import datetime
import json
import math
import re
import sys
import zipfile
import xml.etree.ElementTree as ET
from itertools import combinations
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import check_blenderdmx as c  # noqa: E402

I4 = [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]]


def file_nodes(path):
    """Each fixture's local and composed matrix, and the chain of groups above it."""
    with zipfile.ZipFile(path) as z:
        root = ET.fromstring(z.read("GeneralSceneDescription.xml"))
    out = {}

    def walk(el, parent, chain):
        for ch in el:
            if ch.tag in ("Fixture", "GroupObject", "Truss", "SceneObject"):
                local = c.mvr_matrix(ch) if ch.find("Matrix") is not None else I4
                world = c.mat_mul(parent, local)
                if ch.tag == "Fixture":
                    out[ch.get("uuid").upper()] = {"local": local, "world": world, "groups": [g for g in chain]}
                cl = ch.find("ChildList")
                if cl is not None:
                    walk(cl, world, chain + [ch.get("name")])
            elif ch.tag in ("ChildList", "Layers", "Layer"):
                walk(ch, parent, chain)

    walk(root.find("Scene"), I4, [])
    return out


pos = lambda m: [m[i][3] for i in range(3)]
rot = lambda m: [r[:3] for r in m[:3]]


def importer_unit_scale(source):
    if source is None:
        return None
    text = (Path(source) / "mvr.py").read_text()
    m = re.search(r"^MVR_UNIT_SCALE\s*=\s*([0-9.eE+-]+)", text, re.M)
    return float(m.group(1)) if m else None


def measure_rig(rig, mvr_dir, rb_dir):
    scene = json.loads((mvr_dir / f"{rig}.scene.json").read_text())
    objects = {o["id"]: o for o in scene["objects"]}
    source, _ = c.read_mvr(mvr_dir / f"{rig}.mvr")
    nodes = file_nodes(mvr_dir / f"{rig}.mvr")
    rb = json.loads((rb_dir / f"{rig}.json").read_text())
    got = {f["uuid"].upper(): f for f in rb["fixtures"]}
    fixtures = []
    for uuid, node in sorted(nodes.items(), key=lambda kv: source[kv[0]]):
        o = objects[source[uuid]]
        spos, sR = c.expected_pose(o)
        f = got[uuid]
        ret = f["rootMatrixWorld"]
        aim = "TRACK_TO" in f["rootConstraints"]
        entry = {"object": o["id"], "groups": node["groups"], "aimConstraint": aim}
        for attr, scene_v, file_v, ret_v, local_v, measure, tol in (
            ("position", spos, pos(node["world"]), pos(ret), pos(node["local"]), c.dist, c.TOL_M),
            ("orientation", sR, rot(node["world"]), rot(ret), rot(node["local"]), c.angle_between, c.TOL_DEG),
        ):
            writer = measure(file_v, scene_v)
            receiver = measure(ret_v, file_v)
            as_local = measure(ret_v, local_v)
            if writer > (1e-6 if attr == "position" else 1e-4):
                first = "writer"
            elif receiver <= tol:
                first = "none"
            elif as_local <= tol and node["groups"]:
                first = "receiver: group transform not composed"
            elif aim and attr == "orientation":
                first = "receiver: aim constraint drives the body"
            else:
                first = "receiver: other"
            entry[attr] = {
                "sceneToFile": round(writer, 9),
                "fileToReturn": round(receiver, 6),
                "returnToLocalMatrix": round(as_local, 6),
                "firstDiscrepancy": first,
            }
        fixtures.append(entry)

    # Units from pairs on the same bar: scene distance from the bar's known offsets.
    pairs = []
    by_bar = {}
    for uuid in nodes:
        o = objects[source[uuid]]
        p = o["params"]
        if p.get("positionId") is not None and isinstance(p.get("offset"), (int, float)):
            by_bar.setdefault(p["positionId"], []).append((o, uuid))
    for bar, members in sorted(by_bar.items()):
        for (a, ua), (b, ub) in combinations(sorted(members, key=lambda m: m[0]["id"]), 2):
            known = abs(a["params"]["offset"] - b["params"]["offset"])
            if known < 0.1 or nodes[ua]["groups"] != nodes[ub]["groups"]:
                # A pair split across parents measures the dropped group transform, not units.
                continue
            scene_d = c.dist(c.expected_pose(a)[0], c.expected_pose(b)[0])
            file_d = c.dist(pos(nodes[ua]["world"]), pos(nodes[ub]["world"]))
            ret_d = c.dist(pos(got[ua]["rootMatrixWorld"]), pos(got[ub]["rootMatrixWorld"]))
            pairs.append({
                "bar": bar, "a": a["id"], "b": b["id"],
                "knownOffset_m": round(known, 6),
                "scene_m": round(scene_d, 6),
                "file_m": round(file_d, 6),
                "return_m": round(ret_d, 6),
                "returnOverScene": round(ret_d / scene_d, 6),
            })
    return fixtures, pairs, rb


def main():
    args = sys.argv[1:]
    opts = {}
    for flag in ("--source", "--expect", "--record"):
        if flag in args:
            i = args.index(flag)
            opts[flag] = args[i + 1]
            del args[i : i + 2]
    mvr_dir, rb_dir, out = Path(args[0]), Path(args[1]), Path(args[2])
    rigs = sorted(p.name[: -len(".scene.json")] for p in mvr_dir.glob("*.scene.json"))
    failures, rigs_out, all_pairs, unit_scales, tool = [], {}, [], set(), None
    for rig in rigs:
        fixtures, pairs, rb = measure_rig(rig, mvr_dir, rb_dir)
        rigs_out[rig] = fixtures
        all_pairs += [{"rig": rig, **p} for p in pairs]
        unit_scales.add(rb["unitScale"])
        tool = {k: rb[k] for k in ("tool", "toolVersion", "blender", "blenderBuildHash")}
        failures += [f"{rig}/{f['object']}: writer {a}" for f in fixtures for a in ("position", "orientation")
                     if f[a]["firstDiscrepancy"] == "writer"]
    ratios = [p["returnOverScene"] for p in all_pairs]
    summary = {}
    for rig, fixtures in rigs_out.items():
        form = "flat" if rig.endswith("-flat") else "nested"
        for f in fixtures:
            for a in ("position", "orientation"):
                k = f"{form}:{a}"
                summary.setdefault(k, {}).setdefault(f[a]["firstDiscrepancy"], 0)
                summary[k][f[a]["firstDiscrepancy"]] += 1
    record = {
        "date": datetime.date.today().isoformat(),
        "receiver": tool,
        "units": {
            "receiverSetting": {
                "blenderSceneUnitScale": sorted(unit_scales),
                "importerMvrUnitScale": importer_unit_scale(opts.get("--source")),
                "note": "MVR stores millimetres; the importer multiplies translations by MVR_UNIT_SCALE, and the scene's scale_length is the Blender unit to metre factor.",
            },
            "observed": {
                "pairs": len(all_pairs),
                "returnOverScene": {"min": min(ratios), "max": max(ratios)} if ratios else None,
                "nestedPairs": sum(1 for p in all_pairs if not p["rig"].endswith("-flat")),
                "flatPairs": sum(1 for p in all_pairs if p["rig"].endswith("-flat")),
            },
        },
        "summary": summary,
        "pairs": all_pairs,
        "rigs": rigs_out,
    }
    if ratios and (min(ratios) < 1 - 1e-6 or max(ratios) > 1 + 1e-6):
        failures.append(f"observed distance ratio {min(ratios)}..{max(ratios)} is not 1: units differ")
    if "--record" in opts:
        dated = json.loads(Path(opts["--record"]).read_text())
        for r in dated["rows"]:
            if r["attribute"] not in ("position", "mounting orientation") or r["object"] == "*":
                continue
            attr = "position" if r["attribute"] == "position" else "orientation"
            mine = next(f for f in rigs_out[r["rig"]] if f["object"] == r["object"])
            # The dated record measures return against scene; so does fileToReturn when the writer is exact.
            if abs(mine[attr]["fileToReturn"] - r["error"]) > 1e-5:
                failures.append(f"{r['rig']}/{r['object']} {attr}: {mine[attr]['fileToReturn']} here, {r['error']} in the dated record")
    if "--expect" in opts:
        before = json.loads(Path(opts["--expect"]).read_text())
        if before["summary"] != summary:
            failures.append(f"categories differ from the committed measurement: {before['summary']} -> {summary}")
    out.write_text(json.dumps(record, indent=1) + "\n")
    print("units: scene scale_length", sorted(unit_scales), "importer MVR_UNIT_SCALE", record["units"]["receiverSetting"]["importerMvrUnitScale"])
    if ratios:
        print(f"units: {len(ratios)} same-bar pairs, return / scene distance {min(ratios):.6f} .. {max(ratios):.6f}")
    for k in sorted(summary):
        print(f"{k:22s} {summary[k]}")
    for f in failures:
        print("FAIL", f)
    sys.exit(1 if failures else 0)


if __name__ == "__main__":
    main()
