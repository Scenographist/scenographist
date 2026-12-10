"""FreeCAD receiver run on build-sheet STEP from the real route (#148).

    python scripts/receiving/check_step_freecad.py <buildsheet-step.json> <out dir> --freecadcmd "<command>"
        [--expect docs/receiving/<date>-step-freecad.json]

This is a receiver run. FreeCAD (FreeCADCmd, headless) imports each file with its
default import preferences. The owner approved this for local, file-only runs on
10 December 2026 (#148). The command may carry a prefix, for example
`micromamba run -r ./mamba -n freecad freecadcmd`.

Input: the drop that scripts/receiving/run_step_templates.sh writes. These are
the bytes the route served for a platform, a stair with landing and a stepped
platform, after take A, again with no edit, and after takes B and C. The
expectation is check_step_templates.authored_parts(): authored from the scene
object, never read from a file.

For each file, FreeCAD's solid features, in document order, are compared with
the authored parts in order:
- bounds to 0.001 mm and volume, in FreeCAD's internal millimetres;
- one solid each, valid;
- the containing App::Part's label against the piece name.

Part labels are recorded against the authored names. FreeCAD 1.1.3 does not
keep them (see the record), so a label mismatch is reported as a receiver
finding. It does not fail the geometry.

Controls:
- the changed takes (B and C) against the previous take's parts;
- file mutations: centimetre unit, a riser 1 mm taller, a part renamed, and
  Deck and Frame swapped.

Each control states what FreeCAD is expected to show. A rename or a swap
changes only names, which FreeCAD does not show, so those controls record
"not visible in the receiver" as the expected outcome.
"""

from __future__ import annotations

import datetime as dt
import json
import os
import shlex
import subprocess
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import check_step_templates as cst  # noqa: E402

HERE = Path(__file__).resolve().parent
MUTATIONS = {
    "file-centimetre-unit": (lambda t: t.replace("SI_UNIT(.MILLI.,.METRE.)", "SI_UNIT(.CENTI.,.METRE.)"),
                             ("platform", "stair", "stepped"), "geometry", "every part 10x larger: caught by bounds"),
    "file-riser-1mm-taller": (cst._taller, ("stepped",), "geometry", "Step 2 top at 401 mm: caught by bounds"),
    "file-part-renamed": (lambda t: t.replace("MANIFOLD_SOLID_BREP('Step 2'", "MANIFOLD_SOLID_BREP('Step 9'"),
                          ("stair", "stepped"), "names", "only a solid name changes; FreeCAD shows no solid names"),
    "file-deck-frame-names-swapped": (lambda t: t.replace("MANIFOLD_SOLID_BREP('Deck'", "MANIFOLD_SOLID_BREP('@@'")
                                      .replace("MANIFOLD_SOLID_BREP('Frame'", "MANIFOLD_SOLID_BREP('Deck'")
                                      .replace("MANIFOLD_SOLID_BREP('@@'", "MANIFOLD_SOLID_BREP('Frame'"),
                                      ("platform",), "names", "only solid names change; FreeCAD shows no solid names"),
}


def receiver_findings(dumped: dict, want: list[dict], piece_name: str) -> tuple[list[str], dict]:
    if "error" in dumped:
        return [dumped["error"]], {}
    objs = dumped["objects"]
    solids = [o for o in objs if o["typeId"] == "Part::Feature" and o.get("solids") == 1]
    containers = [o for o in objs if o["typeId"] == "App::Part"]
    bad = []
    if len(solids) != len(want):
        bad.append(f"{len(solids)} solid features for {len(want)} authored parts")
    for got, p in zip(solids, want):
        if not got["valid"] or got["faces"] != 6:
            bad.append(f"{p['name']}: valid={got['valid']} faces={got['faces']}")
        if any(abs(a - b) > cst.TOL_MM for a, b in zip(got["minMm"] + got["maxMm"], p["minMm"] + p["maxMm"])):
            bad.append(f"{p['name']}: {cst.fmt(got['minMm'])}..{cst.fmt(got['maxMm'])} != {cst.fmt(p['minMm'])}..{cst.fmt(p['maxMm'])}")
        if abs(got["volumeMm3"] - p["volumeMm3"]) > max(1e-3, p["volumeMm3"] * 1e-9):
            bad.append(f"{p['name']}: volume {got['volumeMm3']:.6f} != {p['volumeMm3']:.6f} mm3")
        if got["placement"]["base"] != [0.0, 0.0, 0.0] or got["placement"]["rotationQ"] != [0.0, 0.0, 0.0, 1.0]:
            bad.append(f"{p['name']}: placement {got['placement']}")
    labels = [o["label"] for o in solids]
    info = {
        "labels": labels,
        "authoredNames": [p["name"] for p in want],
        "namesKept": labels == [p["name"] for p in want],
        "container": [c["label"] for c in containers],
        "containerIsPieceName": [c["label"] for c in containers] == [piece_name],
        "parts": [{"label": o["label"], "minMm": cst.fmt(o["minMm"]), "maxMm": cst.fmt(o["maxMm"]),
                   "volumeMm3": round(o["volumeMm3"], 6)} for o in solids],
    }
    return bad, info


def main() -> int:
    argv = sys.argv[1:]
    opts = {}
    for flag in ("--freecadcmd", "--expect"):
        if flag in argv:
            i = argv.index(flag)
            opts[flag] = argv[i + 1]
            del argv[i:i + 2]
    if len(argv) != 2 or "--freecadcmd" not in opts:
        print(__doc__)
        return 2
    drop_path, out = Path(argv[0]), Path(argv[1])
    out.mkdir(parents=True, exist_ok=True)
    drop = json.loads(drop_path.read_text(encoding="utf-8"))
    pids = [p["id"] for p in drop["pieces"]]
    scenes = {k: {o["id"]: o for o in drop["scenes"][k]["objects"]} for k in drop["scenes"]}
    scenes["A again"] = scenes["A"]
    tag = lambda take: take.replace(" ", "")

    files = {}  # file name -> (take bytes, piece)
    for take in ("A", "A again", "B", "C"):
        for pid in pids:
            files[f"{tag(take)}-{pid}.step"] = drop["takes"][take][pid]["step"]
    for name, (mutate, pieces, _, _) in MUTATIONS.items():
        for pid in pieces:
            files[f"M-{name}-{pid}.step"] = mutate(drop["takes"]["A"][pid]["step"])

    with tempfile.TemporaryDirectory() as tmp:
        src = Path(tmp)
        for name, text in files.items():
            (src / name).write_text(text, encoding="latin-1")
        env = {**os.environ, "FC_IN": str(src), "FC_OUT": str(out / "freecad-dump.json")}
        cmd = shlex.split(opts["--freecadcmd"]) + [str(HERE / "freecad_step_import.py")]
        proc = subprocess.run(cmd, env=env, capture_output=True, text=True)
        (out / "freecad.log").write_text(proc.stdout + proc.stderr, encoding="utf-8")
        if proc.returncode != 0 or not (out / "freecad-dump.json").exists():
            print(f"FreeCADCmd failed ({proc.returncode}); see {out / 'freecad.log'}")
            return 1
    dump = json.loads((out / "freecad-dump.json").read_text(encoding="utf-8"))
    by_file = {f["file"]: f for f in dump["files"]}

    def run(file: str, take_scene: str, pid: str):
        obj = scenes[take_scene][pid]
        return receiver_findings(by_file[file], cst.authored_parts(obj), obj["name"])

    failures = 0
    pieces = []
    for take in ("A", "A again", "B", "C"):
        for pid in pids:
            bad, info = run(f"{tag(take)}-{pid}.step", take, pid)
            failures += bool(bad)
            pieces.append({"take": take, "piece": pid, "receiver": bad or "ok", **info})

    controls = {}
    for take, prev, pid, should_differ in (("B", "A", "platform", True), ("B", "A", "stair", True), ("B", "A", "stepped", False),
                                           ("C", "B", "stair", True), ("C", "B", "stepped", True), ("C", "B", "platform", False)):
        bad, _ = run(f"{take}-{pid}.step", prev, pid)
        controls[f"take-{take.lower()}-{pid}-against-take-{prev.lower()}"] = {
            "kind": "real output", "expected": "differs" if should_differ else "same", "receiver": bad or "ok",
            "ok": bool(bad) == should_differ}
    for name, (_, mpieces, visible, expected) in MUTATIONS.items():
        caught = {}
        names = {}
        for pid in mpieces:
            bad, info = run(f"M-{name}-{pid}.step", "A", pid)
            caught[pid] = bad or "ok"
            names[pid] = info.get("labels")
        hit = all(v != "ok" for v in caught.values())
        controls[name] = {"kind": "file mutation", "expected": expected, "receiver": caught, "labels": names,
                          "visibleInReceiver": hit, "ok": hit == (visible == "geometry")}
    failures += sum(not c["ok"] for c in controls.values())

    record = {
        "date": dt.date.today().isoformat(),
        "evidence": "receiver run: FreeCAD (FreeCADCmd, headless), default import preferences, local file-only "
                    "(owner approval on #148, 10 December 2026)",
        "receiver": {"application": "FreeCAD", "version": dump["freecad"], "build": dump["freecadVersion"],
                     "occt": dump["occt"], "importPreferences": dump["importPreferences"], "unitSchema": dump["unitSchema"],
                     "install": "conda-forge freecad 1.1.3 py311h1922e53_0 via micromamba 2.10.0 "
                                "(sha256 9a97976244929bbae28fb1fae504e74a3e7e6d1932870e3a03321f01b7fbd07b)",
                     "call": "Import.insert(<file>, <new document>); doc.recompute()"},
        "source": "GET /api/scenes/:id/objects/:objectId/build-sheet.step in the local workers pool "
                  "(worker/receiver/buildsheet-step.step-drop.ts)",
        "expectation": "check_step_templates.authored_parts(): from the scene object, piece-local mm, Z up",
        "tolerance_mm": cst.TOL_MM,
        "pieces": pieces,
        "controls": controls,
        "stepDataSha256": {f"{p['take']}/{p['piece']}": cst.hashlib.sha256(
            cst.data_section(drop["takes"][p["take"]][p["piece"]]["step"]).encode("latin-1")).hexdigest() for p in pieces},
    }
    (out / "record.json").write_text(json.dumps(record, indent=1) + "\n", encoding="utf-8")
    print(f"FreeCAD {dump['freecad']} (OCCT {dump['occt']}); import preferences {dump['importPreferences']}")
    for p in pieces:
        print(f"{p['take']:8} {p['piece']:9} receiver {p['receiver']} | labels {p['labels']} (authored {p['authoredNames']}) | "
              f"container {p['container']}")
    for k, v in controls.items():
        print(f"control {k}: {'ok' if v['ok'] else 'UNEXPECTED'} (expected {v['expected']})")
    if "--expect" in opts:
        old = json.loads(Path(opts["--expect"]).read_text(encoding="utf-8"))
        key = lambda rec: [(p["take"], p["piece"], p["receiver"] == "ok", p["labels"], p["container"]) for p in rec["pieces"]]
        if key(old) != key(record) or old["stepDataSha256"] != record["stepDataSha256"]:
            print(f"DRIFT from {opts['--expect']}: commit a new dated record if this is intended")
            failures += 1
        else:
            print(f"matches {opts['--expect']}")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
