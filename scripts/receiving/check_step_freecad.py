"""FreeCAD receiver run on build-sheet STEP from the real route (#148).

    python scripts/receiving/check_step_freecad.py <buildsheet-step.json> <out dir> --freecadcmd "<command>"
        [--self-test] [--expect docs/receiving/<date>-step-freecad.json]
    python scripts/receiving/check_step_freecad.py <buildsheet-step.json> <out dir> --from-dump <freecad-dump.json> --log <freecad.log>
        [--self-test] [--expect ...]

This is a receiver run. FreeCAD (FreeCADCmd, headless) imports each file with
its default import preferences. The owner approved this for local, file-only
runs on 10 December 2026 (#148). The command may carry a prefix, for example
`micromamba run -r ./mamba -n freecad freecadcmd`.

`--from-dump` re-evaluates a stored dump, such as the one committed beside a
dated record, without FreeCAD. It re-checks the comparison, not the import.

Input: the drop that scripts/receiving/run_step_templates.sh writes. These are
the bytes the route served for a platform, a stair with landing and a stepped
platform, after take A, again with no edit, and after takes B and C. Two
expectations, neither read from a file:
- per part: check_step_templates.authored_parts();
- per piece: derive(). This is a second, aggregate derivation from the
  template rules: overall extent and origin, stair rise and run, and level
  heights. It is compared with what FreeCAD shows without using part names.

Stages, each recorded separately:
1. **Run.** FreeCADCmd exits 0 even when its script raises. So any earlier
   dump is deleted first, the dump must carry this run's nonce and
   `"complete": true`, and each file entry must carry the SHA-256 of the
   bytes this run wrote.
2. **Dump.** One entry per expected file. Versions are present and agree with
   FreeCAD's own log banner. Every dimension is a finite number. No duplicate
   objects.
3. **Geometry.** FreeCAD's solid features, in document order, are compared
   with the authored parts in order: bounds to 0.001 mm, volume, one valid
   solid each, identity placement.
4. **Names.** The part labels against the authored names. FreeCAD 1.1.3 does
   not keep them (see the record). That is recorded separately and never
   fails the geometry.

`--self-test` runs negative cases on in-memory copies of this run's dump and
on a stale output directory. Nothing synthetic is written to the record or to
docs/.
"""

from __future__ import annotations

import copy
import datetime as dt
import hashlib
import itertools
import json
import math
import os
import re
import shlex
import subprocess
import sys
import tempfile
import uuid
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import check_step_templates as cst  # noqa: E402

HERE = Path(__file__).resolve().parent
# Floating-point margin (1 nm) so a value exactly at the tolerance is not refused by representation error.
EPS = 1e-6 * cst.TOL_MM
TOL = cst.TOL_MM + EPS
# A size, run or rise is the difference of two bounds, each within TOL_MM.
TOL_DIFF = 2 * cst.TOL_MM + EPS
TAKES = ("A", "A again", "B", "C")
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


def sha(text: str) -> str:
    return hashlib.sha256(text.encode("latin-1")).hexdigest()


def tag(take: str) -> str:
    return take.replace(" ", "")


def build_files(drop: dict) -> dict:
    """File name -> (bytes as text, provenance). Route files first, then file mutations of take A."""
    files = {}
    for take in TAKES:
        for p in drop["pieces"]:
            text = drop["takes"][take][p["id"]]["step"]
            files[f"{tag(take)}-{p['id']}.step"] = (text, {"take": take, "piece": p["id"], "source": "route"})
    for name, (mutate, pieces, _, _) in MUTATIONS.items():
        for pid in pieces:
            text = mutate(drop["takes"]["A"][pid]["step"])
            files[f"M-{name}-{pid}.step"] = (text, {"take": "A", "piece": pid, "source": f"file mutation {name}"})
    return files


# ---------------------------------------------------------------- stage 1: run

def run_freecad(cmd: str, files: dict, out: Path, nonce: str) -> tuple[dict | None, str, list[str]]:
    dump_path, log_path = out / "freecad-dump.json", out / "freecad.log"
    for stale in (dump_path, dump_path.with_name(dump_path.name + ".partial"), log_path):
        stale.unlink(missing_ok=True)  # a failed run must never read an earlier run's output
    # A space in the input directory exercises paths with spaces on every run.
    with tempfile.TemporaryDirectory(prefix="step freecad in ") as tmp:
        for name, (text, _) in files.items():
            (Path(tmp) / name).write_text(text, encoding="latin-1")
        env = {**os.environ, "FC_IN": tmp, "FC_OUT": str(dump_path), "FC_RUN": nonce}
        proc = subprocess.run(shlex.split(cmd) + [str(HERE / "freecad_step_import.py")], env=env, capture_output=True, text=True)
    log = proc.stdout + proc.stderr
    log_path.write_text(log, encoding="utf-8")
    if proc.returncode != 0:
        return None, log, [f"FreeCADCmd exited {proc.returncode}; see {log_path}"]
    if not dump_path.exists():
        return None, log, ["FreeCADCmd exited 0 but wrote no dump (script did not run or crashed)"]
    try:
        return json.loads(dump_path.read_text(encoding="utf-8")), log, []
    except ValueError as e:
        return None, log, [f"dump is not complete JSON: {e}"]


# --------------------------------------------------------------- stage 2: dump

def _nums(v, n):
    return isinstance(v, list) and len(v) == n and all(isinstance(x, (int, float)) and not isinstance(x, bool) and math.isfinite(x) for x in v)


def banner(log: str):
    m = re.search(r"FreeCAD (\d+\.\d+\.\d+), Libs: (\d+\.\d+\.\d+)R(\d+)", log)
    return m.groups() if m else None


def validate_dump(dump, log: str, expected: dict, nonce: str | None) -> tuple[list[str], dict]:
    """Run-level problems, and per-file problems keyed by file name."""
    problems, per_file = [], {}
    if not isinstance(dump, dict):
        return ["dump is not an object"], {}
    if dump.get("complete") is not True:
        problems.append("dump not marked complete (partial report)")
    if nonce is not None and dump.get("run") != nonce:
        problems.append(f"dump run {dump.get('run')!r} is not this run {nonce!r}")
    version, build = dump.get("freecad"), dump.get("freecadVersion")
    if not version or not dump.get("occt") or not isinstance(build, list) or len(build) < 4:
        problems.append("tool version missing (freecad, freecadVersion or occt)")
    else:
        b = banner(log)
        if b is None:
            problems.append("FreeCAD version banner not found in the log")
        elif b[0] != version or b[1] != version or not str(build[3]).startswith(b[2]):
            problems.append(f"log banner {b} disagrees with dump {version} / {build[3]}")
    entries = dump.get("files") if isinstance(dump.get("files"), list) else []
    names = [e.get("file") for e in entries if isinstance(e, dict)]
    for name in expected:
        if names.count(name) != 1:
            problems.append(f"{name}: listed {names.count(name)} times")
    for name in sorted(set(names) - set(expected)):
        problems.append(f"{name}: not an input of this run")
    for e in entries:
        name = e.get("file")
        if name not in expected:
            continue
        bad = []
        if e.get("inputSha256") != expected[name]:
            bad.append(f"input digest {str(e.get('inputSha256'))[:12]} is not the written file's {expected[name][:12]}")
        if "error" in e:
            bad.append(f"import error: {e['error']}")
        objs = e.get("objects")
        if "error" not in e and not isinstance(objs, list):
            bad.append("no object list")
        seen = set()
        for o in objs or []:
            if o.get("name") in seen:
                bad.append(f"duplicate object {o.get('name')}")
            seen.add(o.get("name"))
            if o.get("typeId") == "Part::Feature" and "solids" in o:
                if not (_nums(o.get("minMm"), 3) and _nums(o.get("maxMm"), 3) and _nums([o.get("volumeMm3")], 1)):
                    bad.append(f"{o.get('label')}: dimensions unreadable")
        if bad:
            per_file[name] = bad
    return problems, per_file


# ----------------------------------------------------------- stage 3 and 4

def solids_of(entry: dict) -> list[dict]:
    return [o for o in entry["objects"] if o["typeId"] == "Part::Feature" and o.get("solids") == 1]


def compare(entry: dict, want: list[dict], piece_name: str) -> tuple[list[str], dict]:
    solids = solids_of(entry)
    containers = [o for o in entry["objects"] if o["typeId"] == "App::Part"]
    bad, bound_res, vol_res = [], 0.0, 0.0
    if len(solids) != len(want):
        bad.append(f"{len(solids)} solid features for {len(want)} authored parts")
    for got, p in zip(solids, want):
        if not got["valid"] or got["faces"] != 6:
            bad.append(f"{p['name']}: valid={got['valid']} faces={got['faces']}")
        r = max(abs(a - b) for a, b in zip(got["minMm"] + got["maxMm"], p["minMm"] + p["maxMm"]))
        bound_res, vol_res = max(bound_res, r), max(vol_res, abs(got["volumeMm3"] - p["volumeMm3"]))
        if r > TOL:
            bad.append(f"{p['name']}: {cst.fmt(got['minMm'])}..{cst.fmt(got['maxMm'])} != {cst.fmt(p['minMm'])}..{cst.fmt(p['maxMm'])}")
        if abs(got["volumeMm3"] - p["volumeMm3"]) > max(1e-3, p["volumeMm3"] * 1e-9):
            bad.append(f"{p['name']}: volume {got['volumeMm3']:.6f} != {p['volumeMm3']:.6f} mm3")
        if got["placement"]["base"] != [0.0, 0.0, 0.0] or got["placement"]["rotationQ"] != [0.0, 0.0, 0.0, 1.0]:
            bad.append(f"{p['name']}: placement {got['placement']}")
    labels = [o["label"] for o in solids]
    info = {
        "geometry": bad or "ok",
        "names": "kept" if labels == [p["name"] for p in want] else "lost",
        "labels": labels,
        "authoredNames": [p["name"] for p in want],
        "container": [c["label"] for c in containers],
        "containerIsPieceName": [c["label"] for c in containers] == [piece_name],
        "solidCount": {"received": len(solids), "expected": len(want)},
        "residualMm": {"bounds": round(bound_res, 9), "volumeMm3": round(vol_res, 6)} if solids else None,
        "parts": [{"label": o["label"], "minMm": cst.fmt(o["minMm"]), "maxMm": cst.fmt(o["maxMm"]),
                   "volumeMm3": round(o["volumeMm3"], 6)} for o in solids],
    }
    return bad, info


def derive(obj: dict) -> dict:
    """Aggregate expectation from the template rules, in mm. Independent of authored_parts' per-part boxes."""
    s, p = obj["size"], obj["params"]
    w, d, h = s["width"] * 1000, s["depth"] * 1000, s["height"] * 1000
    out = {"sizeMm": [w, d, h], "originMm": [-w / 2, 0.0, 0.0]}
    if obj["kind"] == "stair":
        n = max(1, round(s["height"] / p["riser"]))
        rise, tread = h / n, min(p["going"] * 1000, d / n)
    elif obj["kind"] == "stepped_platform":
        n, rise, tread = p["steps"], p["riserHeight"] * 1000, p["treadDepth"] * 1000
    else:
        return out
    out.update({"steps": n, "riseMm": rise, "treadMm": tread, "runMm": n * tread,
                "levelsMm": [i * rise for i in range(1, n + 1)], "topMm": h, "landingMm": d - n * tread})
    return out


def received(entry: dict, kind: str, d: dict) -> dict:
    """The same aggregates from FreeCAD's solids, by geometry only (no part names)."""
    solids = solids_of(entry)
    lo = [min(o["minMm"][i] for o in solids) for i in range(3)]
    hi = [max(o["maxMm"][i] for o in solids) for i in range(3)]
    out = {"sizeMm": [hi[i] - lo[i] for i in range(3)], "originMm": lo}
    if "steps" in d:
        ordered = sorted(solids, key=lambda o: o["minMm"][1])
        steps = ordered[:-1] if d["landingMm"] > 1e-6 else ordered
        levels = [o["maxMm"][2] for o in steps]
        out.update({"steps": len(steps), "levelsMm": levels, "riseMm": sorted({round(b - a, 6) for a, b in zip([0.0] + levels, levels)}),
                    "treadMm": sorted({round(o["maxMm"][1] - o["minMm"][1], 6) for o in steps}),
                    "runMm": max(o["maxMm"][1] for o in steps), "topMm": hi[2]})
    # One known edge: the first solid's width edge, against the authored width.
    first = solids[0]
    dx = first["maxMm"][0] - first["minMm"][0]
    edge = next((e for e in first.get("edgeLengthsMm", []) if abs(e - dx) <= TOL_DIFF), None)
    out["knownEdge"] = {"expectedMm": d["sizeMm"][0], "edgeMm": edge, "scale": None if edge is None else round(edge / d["sizeMm"][0], 6)}
    return out


def geometry_check(entry: dict, obj: dict) -> dict:
    d = derive(obj)
    r = received(entry, obj["kind"], d)
    close = lambda a, b, tol=TOL_DIFF: all(abs(x - y) <= tol for x, y in zip(a, b)) and len(a) == len(b)
    perms = [q for q in itertools.permutations(range(3)) if q != (0, 1, 2) and close([r["sizeMm"][i] for i in q], d["sizeMm"])]
    checks = {
        "size": close(r["sizeMm"], d["sizeMm"]),
        "origin": close(r["originMm"], d["originMm"], TOL),
        "axisOrder": {"xyzIsWidthDepthHeight": close(r["sizeMm"], d["sizeMm"]), "otherOrdersThatWouldMatch": perms},
        "unitScaleFromEdge": r["knownEdge"]["scale"] == 1.0,
    }
    if "steps" in d:
        checks.update({"steps": r["steps"] == d["steps"], "levels": close(r["levelsMm"], d["levelsMm"], TOL),
                       "rise": close(r["riseMm"], [round(d["riseMm"], 6)]), "tread": close(r["treadMm"], [round(d["treadMm"], 6)]),
                       "run": abs(r["runMm"] - d["runMm"]) <= TOL, "top": abs(r["topMm"] - d["topMm"]) <= TOL})
    ok = all(v if isinstance(v, bool) else v["xyzIsWidthDepthHeight"] for v in checks.values())
    return {"derived": d, "received": r, "checks": checks, "ok": ok}


def evaluate(dump: dict, drop: dict, per_file: dict) -> tuple[int, list, dict]:
    scenes = {k: {o["id"]: o for o in drop["scenes"][k]["objects"]} for k in drop["scenes"]}
    scenes["A again"] = scenes["A"]
    by_file = {e.get("file"): e for e in dump.get("files", []) if isinstance(e, dict)}

    def run(file, take_scene, pid):
        if file in per_file or file not in by_file:
            return per_file.get(file, ["missing from dump"]), {"geometry": "not compared"}
        obj = scenes[take_scene][pid]
        return compare(by_file[file], cst.authored_parts(obj), obj["name"])

    failures, pieces = 0, []
    for take in TAKES:
        for p in drop["pieces"]:
            file = f"{tag(take)}-{p['id']}.step"
            bad, info = run(file, take, p["id"])
            row = {"take": take, "piece": p["id"], "file": file, "receiver": bad or "ok", **info}
            if not bad:
                row["aggregate"] = geometry_check(by_file[file], scenes[take][p["id"]])
                bad = [] if row["aggregate"]["ok"] else ["aggregate derivation differs"]
                row["receiver"] = bad or "ok"
            failures += bool(bad)
            pieces.append(row)
    controls = {}
    for take, prev, pid, should_differ in (("B", "A", "platform", True), ("B", "A", "stair", True), ("B", "A", "stepped", False),
                                           ("C", "B", "stair", True), ("C", "B", "stepped", True), ("C", "B", "platform", False)):
        bad, _ = run(f"{take}-{pid}.step", prev, pid)
        controls[f"take-{take.lower()}-{pid}-against-take-{prev.lower()}"] = {
            "kind": "real output", "expected": "differs" if should_differ else "same", "receiver": bad or "ok", "ok": bool(bad) == should_differ}
    for name, (_, mpieces, visible, expected) in MUTATIONS.items():
        caught, labels = {}, {}
        for pid in mpieces:
            bad, info = run(f"M-{name}-{pid}.step", "A", pid)
            caught[pid], labels[pid] = bad or "ok", info.get("labels")
        hit = all(v != "ok" for v in caught.values())
        controls[name] = {"kind": "file mutation", "expected": expected, "receiver": caught, "labels": labels,
                          "visibleInReceiver": hit, "ok": hit == (visible == "geometry")}
    failures += sum(not c["ok"] for c in controls.values())
    return failures, pieces, controls


# ------------------------------------------------------------------ self-test

def self_test(dump: dict, log: str, expected: dict, drop: dict, cmd: str | None, record_pieces: list) -> dict:
    """Each case must be refused. Copies only; nothing here reaches the record but its outcome."""
    first, second = "A-platform.step", "A-stair.step"

    def entry(d, name):
        return next(e for e in d["files"] if e["file"] == name)

    def case(mutate=None, log_text=None, nonce="RUN"):
        d = copy.deepcopy(dump)
        d["run"] = "RUN"
        if mutate:
            mutate(d)
        problems, per_file = validate_dump(d, log if log_text is None else log_text, expected, nonce)
        if problems:
            return problems[:2]
        failures, pieces, _ = evaluate(d, drop, per_file)
        return [f"{p['file']}: {p['receiver'][0]}" for p in pieces if p["receiver"] != "ok"][:2] if failures else []

    def drop_entry(d):
        d["files"] = [e for e in d["files"] if e["file"] != first]

    def dup_entry(d):
        d["files"].append(copy.deepcopy(entry(d, first)))

    def dup_object(d):
        objs = entry(d, first)["objects"]
        objs.append(copy.deepcopy(objs[0]))

    def swap_names(d):
        a, b = entry(d, first), entry(d, second)
        a["file"], b["file"] = second, first

    def wrong_digest(d):
        entry(d, first)["inputSha256"] = "0" * 64

    def no_version(d):
        d.pop("freecad")

    def empty(d):
        entry(d, first)["objects"] = []

    def unreadable(d):
        next(o for o in entry(d, first)["objects"] if o.get("solids") == 1)["minMm"] = "n/a"

    def metres(d):
        for e in d["files"]:
            for o in e.get("objects", []):
                if "minMm" in o:
                    o["minMm"], o["maxMm"] = [x / 1000 for x in o["minMm"]], [x / 1000 for x in o["maxMm"]]
                    o["volumeMm3"] /= 1e9
                    o["edgeLengthsMm"] = [x / 1000 for x in o["edgeLengthsMm"]]

    def partial(d):
        d.pop("complete")

    def shift(by):
        def f(d):
            o = next(o for o in entry(d, first)["objects"] if o.get("solids") == 1)
            o["minMm"], o["maxMm"] = [o["minMm"][0] + by] + o["minMm"][1:], [o["maxMm"][0] + by] + o["maxMm"][1:]
        return f

    results = {
        "21-missing-file-entry": case(drop_entry),
        "22-duplicate-file-entry": case(dup_entry),
        "22-duplicate-object-row": case(dup_object),
        "23-swapped-file-names": case(swap_names),
        "24-wrong-input-digest": case(wrong_digest),
        "25-missing-tool-version": case(no_version),
        "25-log-banner-missing": case(log_text="Recompute......\n"),
        "26-no-solids-exit-0": case(empty),
        "27-unreadable-dimensions": case(unreadable),
        "28-metres-not-millimetres": case(metres),
        "29-partial-report": case(partial),
        "29-other-run-nonce": case(nonce="OTHER"),
        "19-shift-1.1-um-tolerance-1-um": case(shift(cst.TOL_MM * 1.1)),
    }
    out = {k: {"refused": bool(v), "reason": v} for k, v in results.items()}
    # Boundary: a part off by exactly the tolerance passes; this case must NOT be refused.
    edge = case(shift(cst.TOL_MM))
    out["19-shift-exactly-1-um-tolerance"] = {"refused": bool(edge), "reason": edge, "expectRefused": False}
    # 9: a failed import must not reuse an earlier run's output. "true" exits 0 and writes nothing.
    if cmd is not None:
        with tempfile.TemporaryDirectory(prefix="stale run ") as tmp:
            stale = Path(tmp)
            (stale / "freecad-dump.json").write_text(json.dumps(dump), encoding="utf-8")
            got, _, problems = run_freecad("true", {}, stale, uuid.uuid4().hex)
            out["9-stale-dump-after-failed-run"] = {"refused": got is None and bool(problems), "reason": problems,
                                                    "staleDumpRemoved": not (stale / "freecad-dump.json").exists()}
    # 30: dated evidence rows come from route files only; mutations stay labelled controls.
    synthetic = [p["file"] for p in record_pieces if not p["file"].startswith(tuple(f"{tag(t)}-" for t in TAKES))]
    out["30-no-synthetic-evidence-rows"] = {"refused": not synthetic, "reason": synthetic, "expectRefused": True}
    for v in out.values():
        v["ok"] = v["refused"] == v.get("expectRefused", True)
    return out


# ----------------------------------------------------------------------- main

def main() -> int:
    argv = sys.argv[1:]
    opts = {}
    for flag in ("--freecadcmd", "--expect", "--from-dump", "--log"):
        if flag in argv:
            i = argv.index(flag)
            opts[flag] = argv[i + 1]
            del argv[i:i + 2]
    selftest = "--self-test" in argv
    argv = [a for a in argv if a != "--self-test"]
    if len(argv) != 2 or ("--freecadcmd" in opts) == ("--from-dump" in opts):
        print(__doc__)
        return 2
    drop_path, out = Path(argv[0]), Path(argv[1])
    out.mkdir(parents=True, exist_ok=True)
    drop = json.loads(drop_path.read_text(encoding="utf-8"))
    files = build_files(drop)
    expected = {name: sha(text) for name, (text, _) in files.items()}

    if "--freecadcmd" in opts:
        nonce = uuid.uuid4().hex
        dump, log, run_problems = run_freecad(opts["--freecadcmd"], files, out, nonce)
        mode = "fresh FreeCADCmd run"
    else:
        nonce = None
        dump_path = Path(opts["--from-dump"])
        log = Path(opts["--log"]).read_text(encoding="utf-8") if "--log" in opts else ""
        try:
            dump, run_problems = json.loads(dump_path.read_text(encoding="utf-8")), []
        except ValueError as e:
            dump, run_problems = None, [f"dump is not complete JSON: {e}"]
        mode = f"re-evaluation of a stored dump ({dump_path.name}); FreeCAD not run"
    if dump is None:
        for p in run_problems:
            print(f"RUN FAILED: {p}")
        return 1
    problems, per_file = validate_dump(dump, log, expected, nonce)
    for p in problems:
        print(f"DUMP INVALID: {p}")
    for f, ps in per_file.items():
        print(f"DUMP ENTRY INVALID {f}: {ps}")
    if problems:
        return 1
    failures, pieces, controls = evaluate(dump, drop, per_file)

    dump_text = json.dumps(dump, indent=1, default=str) + "\n"
    record = {
        "date": dt.date.today().isoformat(),
        "evidence": "receiver run: FreeCAD (FreeCADCmd, headless), default import preferences, local file-only "
                    "(owner approval on #148, 10 December 2026)",
        "mode": mode,
        "receiver": {
            "application": "FreeCAD", "version": dump["freecad"], "build": dump["freecadVersion"], "occt": dump["occt"],
            "logBanner": list(banner(log) or []), "occtLibraries": dump.get("occtLibraries"), "conda": dump.get("conda"),
            "guiUp": dump.get("guiUp"), "userConfig": dump.get("userConfig"),
            "importPreferences": dump["importPreferences"], "unitSchema": dump["unitSchema"],
            "call": "Import.insert(<file>, <new document>); doc.recompute()  (headless: no import dialog, no options argument)",
        },
        "observedHeadless": ["document objects and their type", "labels", "App::Part container", "shape bounds, volume, faces, edges",
                             "placement", "import preferences in the parameter groups", "unit schema"],
        "notObservedGuiOnly": ["ImportGui colours and per-face styles", "tree view nesting and visibility",
                               "the STEP import options dialog FreeCAD's GUI may show", "view-provider display mode",
                               "what a designer reads in the property panel"],
        "source": "GET /api/scenes/:id/objects/:objectId/build-sheet.step in the local workers pool "
                  "(worker/receiver/buildsheet-step.step-drop.ts)",
        "expectation": "check_step_templates.authored_parts() per part and derive() per piece: from the scene object, mm, Z up",
        "tolerance_mm": {"bound": cst.TOL_MM, "difference of two bounds": 2 * cst.TOL_MM, "floatingPointMargin": EPS},
        "inputs": {name: {"sha256": expected[name], "dataSha256": sha(cst.data_section(text)), **meta}
                   for name, (text, meta) in files.items()},
        "rawDumpSha256": hashlib.sha256(dump_text.encode("utf-8")).hexdigest(),
        "pieces": pieces,
        "controls": controls,
        "stepDataSha256": {f"{p['take']}/{p['piece']}": sha(cst.data_section(drop["takes"][p["take"]][p["piece"]]["step"])) for p in pieces},
    }
    if selftest:
        st = self_test(dump, log, expected, drop, opts.get("--freecadcmd"), pieces)
        record["selfTest"] = {k: {"ok": v["ok"], "refused": v["refused"]} for k, v in st.items()}
        for k, v in st.items():
            print(f"self-test {k}: {'ok' if v['ok'] else 'NOT AS EXPECTED'} ({'refused' if v['refused'] else 'accepted'}: {str(v['reason'])[:110]})")
        failures += sum(not v["ok"] for v in st.values())
    (out / "record.json").write_text(json.dumps(record, indent=1) + "\n", encoding="utf-8")
    if "--freecadcmd" in opts:
        (out / "freecad-dump.json").write_text(dump_text, encoding="utf-8")

    r = record["receiver"]
    print(f"{mode}: FreeCAD {r['version']} (log banner {r['logBanner']}), OCCT {r['occt']} {r['conda'].get('occt', {}).get('build') if r['conda'] else ''}; "
          f"preferences {r['importPreferences']}")
    for p in pieces:
        agg = p.get("aggregate", {})
        print(f"{p['take']:8} {p['piece']:9} geometry {'ok' if p['geometry'] == 'ok' else p['geometry']} | aggregate "
              f"{'ok' if agg.get('ok') else agg.get('checks')} | residual {p.get('residualMm')} | names {p['names']} {p['labels'][:2]}… | container {p['container']}")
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
