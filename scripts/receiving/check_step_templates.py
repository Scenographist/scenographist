"""Per-part OpenCascade readback of build-sheet STEP from the real route (#148).

    python scripts/receiving/check_step_templates.py <buildsheet-step.json> <template fixtures dir> <record.json>
        [--self-test] [--expect docs/receiving/<date>-step-templates.json]

THIS IS NOT A RECEIVER RECORD. OpenCascade (cadquery-ocp) is a kernel. No
STEP receiving application is approved or installed for #148, so every row is
parser/kernel validity, never a receiver pass. The procedure for a named
receiver is in docs/receiving-tools.md.

Input: the drop from worker/receiver/buildsheet-step.step-drop.ts. These are the
bytes the build-sheet route served (GET .../build-sheet.step) for a platform, a
stair with landing and a stepped platform. They are downloaded after take A,
again with no edit ("A again", the repeat export), after take B (platform
wider, stair deeper) and after take C (stair riser and stepped-platform
height changed). It also checks the download name against the file's own
names. The second input is the existing cad-readback
fixture directory (scripts/export-validation/templates.ts). Its DATA section
is compared byte for byte, so the existing evidence covers the route's bytes.

The expectation is authored from the scene object's size and params and the
documented template semantics in docs/s08-export-validation.md. It is never
read from the STEP or the sheet:
- **Frame.** Piece-local, millimetres; X across the width, centred; Y from the
  front (0) to the back; Z up from 0. The scene pose is not applied.
- **Platform.** "Deck" on top, `deckThickness` thick. "Frame" below it, if any.
- **Stair.** n = round(height / riser); tread = min(going, depth / n); rise = height / n.
- **Stepped platform.** n = steps; tread = treadDepth; rise = riserHeight.
- **Steps.** "Step i" spans Y [(i-1)·tread, i·tread] and Z [0, i·rise]. "Top deck"
  spans Y [n·tread, depth] and Z [0, height].

The check works in two stages. The first stage that differs is recorded per
piece:
1. **Sheet.** The route's JSON primitives against the authored parts.
2. **STEP.** For each MANIFOLD_SOLID_BREP, OpenCascade gives its name, valid
   B-rep, faces, bounds and signed volume, checked against the authored part of
   the same name. The file's declared length unit must be the millimetre.
"""

from __future__ import annotations

import datetime as dt
import hashlib
import importlib.metadata
import json
import re
import sys
import tempfile
from pathlib import Path

TOL_MM = 0.001
CONTROL: str | None = None


def authored_parts(obj: dict) -> list[dict]:
    """Authored parts in file millimetres: name, min and max (X, Y, Z)."""
    s, p = obj["size"], obj["params"]
    w, d, h = s["width"], s["depth"], s["height"]
    parts = []
    if obj["kind"] == "platform":
        deck = p.get("deckThickness", 0.018)
        parts.append(("Deck", (0, h - deck), (0, d)))
        if h - deck > 1e-9:
            parts.append(("Frame", (0, h - deck), (0, d)))
            parts[0] = ("Deck", (h - deck, h), (0, d))
    else:
        if obj["kind"] == "stair":
            n = max(1, round(h / p["riser"]))
            tread, rise = min(p["going"], d / n), h / n
        else:
            n, tread, rise = p["steps"], p["treadDepth"], p["riserHeight"]
        for i in range(1, n + 1):
            parts.append((f"Step {i}", (0, i * rise), ((i - 1) * tread, i * tread)))
        if d - n * tread > 1e-9:
            parts.append(("Top deck", (0, h), (n * tread, d)))
    k = 1.0 if CONTROL == "metres" else 1000.0
    out = []
    for name, (z0, z1), (y0, y1) in parts:
        lo, hi = [-w / 2 * k, y0 * k, z0 * k], [w / 2 * k, y1 * k, z1 * k]
        if CONTROL == "y-up":  # depth and height left unswapped
            lo, hi = [lo[0], lo[2], lo[1]], [hi[0], hi[2], hi[1]]
        out.append({"name": name, "minMm": lo, "maxMm": hi,
                    "volumeMm3": (hi[0] - lo[0]) * (hi[1] - lo[1]) * (hi[2] - lo[2])})
    return out


def sheet_findings(sheet_primitives: list[dict], want: list[dict]) -> list[str]:
    """Stage 1: the sheet's primitives (piece frame: x width, y up, z depth, metres)."""
    bad = []
    got = {}
    for prim in sheet_primitives or []:
        c, sz = prim["center"], prim["size"]
        lo = [(c["x"] - sz["width"] / 2) * 1000, (c["z"] - sz["depth"] / 2) * 1000, (c["y"] - sz["height"] / 2) * 1000]
        hi = [(c["x"] + sz["width"] / 2) * 1000, (c["z"] + sz["depth"] / 2) * 1000, (c["y"] + sz["height"] / 2) * 1000]
        got[prim["name"]] = (lo, hi)
    if [p["name"] for p in sheet_primitives or []] != [p["name"] for p in want]:
        bad.append(f"parts {[p['name'] for p in sheet_primitives or []]} != {[p['name'] for p in want]}")
    for p in want:
        if p["name"] in got:
            lo, hi = got[p["name"]]
            if any(abs(a - b) > TOL_MM for a, b in zip(lo + hi, p["minMm"] + p["maxMm"])):
                bad.append(f"{p['name']}: sheet {fmt(lo)}..{fmt(hi)} != {fmt(p['minMm'])}..{fmt(p['maxMm'])}")
    return bad


def fmt(v):
    return [round(x, 3) for x in v]


def read_step(path: Path) -> dict:
    from OCP.STEPControl import STEPControl_Reader
    from OCP.IFSelect import IFSelect_RetDone
    from OCP.BRepCheck import BRepCheck_Analyzer
    from OCP.BRepGProp import BRepGProp
    from OCP.GProp import GProp_GProps
    from OCP.TopExp import TopExp_Explorer
    from OCP.TopAbs import TopAbs_FACE, TopAbs_SOLID
    from OCP.Bnd import Bnd_Box
    from OCP.BRepBndLib import BRepBndLib
    from OCP.TColStd import TColStd_SequenceOfAsciiString
    from OCP.StepShape import StepShape_ManifoldSolidBrep

    def count(shape, kind):
        e, n = TopExp_Explorer(shape, kind), 0
        while e.More():
            n += 1
            e.Next()
        return n

    reader = STEPControl_Reader()
    if reader.ReadFile(str(path)) != IFSelect_RetDone:
        return {"error": "not read"}
    length, angle, solid = (TColStd_SequenceOfAsciiString() for _ in range(3))
    reader.FileUnits(length, angle, solid)
    units = [length.Value(i).ToCString() for i in range(1, length.Length() + 1)]
    reader.TransferRoots()
    whole = reader.OneShape()
    # OpenCascade transfers one solid per MANIFOLD_SOLID_BREP, in the order of the
    # representation's items. Names are read from those entities in file order
    # and paired with the solids in that order; each pairing is then checked by
    # geometry against the authored part of that name, so a mispairing fails.
    model = reader.StepModel()
    names = []
    for i in range(1, model.NbEntities() + 1):
        ent = model.Value(i)
        if isinstance(ent, StepShape_ManifoldSolidBrep):
            names.append(ent.Name().ToCString())
    shapes = []
    e = TopExp_Explorer(whole, TopAbs_SOLID)
    while e.More():
        shapes.append(e.Current())
        e.Next()
    solids = []
    if len(shapes) != len(names):
        solids.append({"name": "*", "error": f"{len(shapes)} solids for {len(names)} named breps"})
    for name, shape in zip(names, shapes):
        box = Bnd_Box()
        box.SetGap(0.0)
        BRepBndLib.AddOptimal_s(shape, box, False, False)
        lim = box.Get()
        props = GProp_GProps()
        BRepGProp.VolumeProperties_s(shape, props)
        solids.append({"name": name, "valid": BRepCheck_Analyzer(shape).IsValid(), "solids": count(shape, TopAbs_SOLID),
                       "faces": count(shape, TopAbs_FACE), "minMm": list(lim[:3]), "maxMm": list(lim[3:]),
                       "volumeMm3": props.Mass()})
    props = GProp_GProps()
    BRepGProp.VolumeProperties_s(whole, props)
    return {"units": units, "valid": BRepCheck_Analyzer(whole).IsValid(), "volumeMm3": props.Mass(), "solids": solids}


def step_findings(rb: dict, want: list[dict]) -> list[str]:
    """Stage 2: OpenCascade per-solid readback against the authored parts."""
    if "error" in rb:
        return [rb["error"]]
    bad = []
    if rb["units"] != ["millimetre"]:
        bad.append(f"declared length unit {rb['units']}, wanted millimetre")
    if not rb["valid"]:
        bad.append("B-rep not valid")
    bad += [s["error"] for s in rb["solids"] if "error" in s]
    names = [s["name"] for s in rb["solids"] if "error" not in s]
    if names != [p["name"] for p in want]:
        bad.append(f"solid names {names} != {[p['name'] for p in want]}")
    by = {s["name"]: s for s in rb["solids"]}
    for p in want:
        s = by.get(p["name"])
        if s is None or "error" in s:
            continue
        if not s["valid"] or s["solids"] != 1 or s["faces"] != 6:
            bad.append(f"{p['name']}: valid={s['valid']} solids={s['solids']} faces={s['faces']}")
        if any(abs(a - b) > TOL_MM for a, b in zip(s["minMm"] + s["maxMm"], p["minMm"] + p["maxMm"])):
            bad.append(f"{p['name']}: {fmt(s['minMm'])}..{fmt(s['maxMm'])} != {fmt(p['minMm'])}..{fmt(p['maxMm'])}")
        if abs(s["volumeMm3"] - p["volumeMm3"]) > max(1e-3, p["volumeMm3"] * 1e-9):
            bad.append(f"{p['name']}: volume {s['volumeMm3']:.6f} != {p['volumeMm3']:.6f} mm3 (signed)")
    return bad


def data_section(text: str) -> str:
    return text[text.index("DATA;"):]


def check_take(drop: dict, take: str, work: Path, mutate=None) -> list[dict]:
    rows = []
    objects = {o["id"]: o for o in drop["takeScenes"][take]["objects"]}
    for piece in drop["pieces"]:
        obj, served = objects[piece["id"]], drop["takes"][take][piece["id"]]
        want = authored_parts(obj)
        text = served["step"]
        if mutate:
            text = mutate(piece["id"], text)
        path = work / f"{take}-{piece['id']}.step"
        path.write_text(text, encoding="latin-1")
        rb = read_step(path)
        s1, s2 = sheet_findings(served["primitives"], want), step_findings(rb, want)
        rows.append({
            "take": take, "piece": piece["id"], "kind": obj["kind"], "sceneRotationDeg": obj["rotation"],
            "size_m": obj["size"], "params": obj["params"],
            "route": {"status": served["stepStatus"], "contentType": served["contentType"]},
            "sheet": s1 or "ok", "step": s2 or "ok", "receiver": "not run",
            "firstDifference": "sheet" if s1 else "step" if s2 else None,
            "parts": [{"name": s["name"], "minMm": fmt(s["minMm"]), "maxMm": fmt(s["maxMm"]), "volumeMm3": round(s["volumeMm3"], 6),
                       "faces": s["faces"]} for s in rb.get("solids", []) if "error" not in s],
            "units": rb.get("units"),
            "stepSha256": hashlib.sha256(served["step"].encode("latin-1")).hexdigest(),
            "dataSha256": hashlib.sha256(data_section(served["step"]).encode("latin-1")).hexdigest(),
        })
    return rows


def main() -> int:
    global CONTROL
    expect = None
    argv = sys.argv[1:]
    if "--expect" in argv:
        i = argv.index("--expect")
        expect = Path(argv[i + 1])
        del argv[i:i + 2]
    self_test = "--self-test" in argv
    args = [a for a in argv if not a.startswith("--")]
    if len(args) != 3:
        print(__doc__)
        return 2
    drop_path, fixtures, out = Path(args[0]), Path(args[1]), Path(args[2])
    drop = json.loads(drop_path.read_text(encoding="utf-8"))
    # The live scene each take's bytes were served from (the build sheet reads the live scene).
    drop["takeScenes"] = {k: {"objects": [o for o in drop["scenes"][k]["objects"] if o["id"] in {p["id"] for p in drop["pieces"]}]}
                          for k in drop["scenes"]}
    if "A again" in drop["takes"]:
        drop["takeScenes"]["A again"] = drop["takeScenes"]["A"]
    failures = 0
    with tempfile.TemporaryDirectory() as tmp:
        work = Path(tmp)
        rows = check_take(drop, "A", work)
        failures += sum(r["firstDifference"] is not None for r in rows)

        # Byte-level reuse: the route's DATA section equals the existing cad-readback fixture's.
        reuse = []
        for piece in drop["pieces"]:
            fixture = fixtures / f"{piece['case']}.step"
            same = fixture.exists() and data_section(fixture.read_text(encoding="latin-1")) == data_section(drop["takes"]["A"][piece["id"]]["step"])
            reuse.append({"piece": piece["id"], "fixture": f"{piece['case']}.step", "dataSectionIdentical": same})
            failures += not same

        blocked = []
        for oid in ("generated", "box"):
            served = drop["takes"]["A"][oid]
            ok = served["stepStatus"] == 409 and served["sheetState"] in ("blocked", "unavailable") and "ISO-10303" not in served["step"]
            blocked.append({"object": oid, "sheetState": served["sheetState"], "stepStatus": served["stepStatus"], "reason": served["reason"], "ok": ok})
            failures += not ok

        names = identity(drop)
        failures += sum(not n["ok"] for n in names)
        measured = measurements(rows)
        repeat = repeat_export(drop, work) if "A again" in drop["takes"] else None
        if repeat:
            failures += not repeat["ok"]

        controls = {}
        if self_test and "C" in drop["takes"]:
            # Take C: the stair's rise and the stepped platform's height changed.
            c_self = {r["piece"]: r for r in check_take(drop, "C", work)}
            c_old = {r["piece"]: r for r in check_take({**drop, "takeScenes": {**drop["takeScenes"], "C": drop["takeScenes"]["B"]}}, "C", work)}
            stair = next(p for p in c_self["stair"]["parts"] if p["name"] == "Step 1")
            controls["changed-stair-rise-take-c"] = {
                "kind": "real output (take C)", "expected": "riser 0.24 m: 5 steps, Step 1 Z 0-240 mm, tread 300 mm",
                "measured": {"steps": sum(p["name"].startswith("Step") for p in c_self["stair"]["parts"]), "step1MaxZMm": stair["maxMm"][2],
                             "treadMm": round(stair["maxMm"][1] - stair["minMm"][1], 3)},
                "againstItsScene": c_self["stair"]["firstDifference"], "againstTakeB": c_old["stair"]["firstDifference"],
                "step": c_old["stair"]["step"],
                "ok": c_self["stair"]["firstDifference"] is None and c_old["stair"]["firstDifference"] == "sheet" and c_old["stair"]["step"] != "ok"}
            top = max(p["maxMm"][2] for p in c_self["stepped"]["parts"])
            controls["changed-stepped-height-take-c"] = {
                "kind": "real output (take C)", "expected": "height 1.2 m: Top deck Z 0-1200 mm, steps unchanged",
                "measured": {"topZMm": top, "baseMm": [round(min(p["minMm"][i] for p in c_self["stepped"]["parts"]), 3) for i in range(3)]},
                "againstItsScene": c_self["stepped"]["firstDifference"], "againstTakeB": c_old["stepped"]["firstDifference"],
                "step": c_old["stepped"]["step"],
                "ok": c_self["stepped"]["firstDifference"] is None and c_old["stepped"]["firstDifference"] == "sheet" and c_old["stepped"]["step"] != "ok"}
            controls["unchanged-platform-take-c"] = {"kind": "real output (take C)", "againstTakeB": c_old["platform"]["firstDifference"],
                                                     "ok": c_old["platform"]["firstDifference"] is None}
            # Wrong part association: the same names and shapes, swapped between two solids.
            c = check_take(drop, "A", work, lambda pid, t: t.replace("MANIFOLD_SOLID_BREP('Deck'", "MANIFOLD_SOLID_BREP('@@'")
                           .replace("MANIFOLD_SOLID_BREP('Frame'", "MANIFOLD_SOLID_BREP('Deck'").replace("MANIFOLD_SOLID_BREP('@@'", "MANIFOLD_SOLID_BREP('Frame'"))
            hit = [r for r in c if r["firstDifference"]]
            controls["file-deck-frame-names-swapped"] = {"kind": "file mutation", "caught": {r["piece"]: r["step"] for r in hit},
                                                         "ok": [r["piece"] for r in hit] == ["platform"] and hit[0]["firstDifference"] == "step"}
        if self_test:
            # Real changed-dimension output: take B's bytes against take A's authored parts.
            b_rows = check_take({**drop, "takeScenes": {**drop["takeScenes"], "B": drop["takeScenes"]["A"]}}, "B", work)
            changed = {r["piece"]: r for r in b_rows}
            for pid in ("platform", "stair"):
                r = changed[pid]
                ok = r["firstDifference"] == "sheet" and r["step"] != "ok"
                controls[f"changed-dimension-{pid}"] = {"kind": "real output (take B)", "firstDifference": r["firstDifference"],
                                                       "step": r["step"], "ok": ok}
            ok = changed["stepped"]["firstDifference"] is None
            controls["unchanged-stepped-take-b"] = {"kind": "real output (take B)", "firstDifference": changed["stepped"]["firstDifference"], "ok": ok}
            # Take B's own (resized) scene must pass: the changed output is correct for its scene.
            b_self = check_take(drop, "B", work)
            controls["take-b-against-its-scene"] = {"kind": "real output (take B)", "ok": all(r["firstDifference"] is None for r in b_self),
                                                    "firstDifference": [r["firstDifference"] for r in b_self]}
            for control in ("metres", "y-up"):
                CONTROL = control
                c = check_take(drop, "A", work)
                CONTROL = None
                controls[f"expectation-{control}"] = {"kind": "expectation", "ok": all(r["firstDifference"] == "sheet" for r in c),
                                                      "firstDifference": [r["firstDifference"] for r in c]}
            mutations = {
                "file-centimetre-unit": lambda pid, t: t.replace("SI_UNIT(.MILLI.,.METRE.)", "SI_UNIT(.CENTI.,.METRE.)"),
                "file-part-renamed": lambda pid, t: t.replace("MANIFOLD_SOLID_BREP('Step 2'", "MANIFOLD_SOLID_BREP('Step 9'"),
                "file-riser-1mm-taller": lambda pid, t: _taller(t),
            }
            for name, mutate in mutations.items():
                c = check_take(drop, "A", work, mutate)
                hit = [r for r in c if r["firstDifference"]]
                ok = bool(hit) and all(r["firstDifference"] == "step" for r in hit)
                controls[name] = {"kind": "file mutation", "ok": ok, "caught": {r["piece"]: r["step"] for r in hit}}
            for k, v in controls.items():
                print(f"control {k}: {'ok' if v['ok'] else 'NOT CAUGHT'}")
            failures += sum(not v["ok"] for v in controls.values())

    record = {
        "date": dt.date.today().isoformat(),
        "evidence": "parser/kernel validity only: no STEP receiving application was run; not a receiver pass under #148",
        "reader": f"cadquery-ocp {importlib.metadata.version('cadquery-ocp')} (OpenCascade)",
        "python": sys.version.split()[0],
        "runtime": json.loads((drop_path.parent / "runtime.json").read_text()) if (drop_path.parent / "runtime.json").exists() else None,
        "source": "GET /api/scenes/:id/objects/:objectId/build-sheet.step in the local workers pool (worker/receiver/buildsheet-step.step-drop.ts)",
        "frame": "piece-local mm: X width (centred), Y front 0 to back, Z up from 0; scene position and rotation not applied",
        "stages": ["sheet (route JSON primitives)", "step (OpenCascade per MANIFOLD_SOLID_BREP)", "receiver (not run)"],
        "tolerance_mm": TOL_MM,
        "pieces": rows,
        "byteReuse": reuse,
        "notServed": blocked,
        "controls": controls,
        "identity": names,
        "measurements": measured,
        "repeatExport": repeat,
    }
    out.write_text(json.dumps(record, indent=1) + "\n", encoding="utf-8")
    for r in rows:
        print(f"{r['piece']:9} {r['kind']:17} parts {[p['name'] for p in r['parts']]} units {r['units']} | sheet {r['sheet']} | step {r['step']} | receiver not run")
    for r in reuse:
        print(f"byte reuse {r['piece']}: DATA section identical to {r['fixture']}: {r['dataSectionIdentical']}")
    for n in names:
        print(f"identity {n['objectId']}: download {n['downloadName']} | FILE_NAME {n['headerFileName']} | PRODUCT {n['product']} | {'ok' if n['ok'] else 'MISMATCH'}")
    if repeat:
        print(f"repeat export: {'ok' if repeat['ok'] else 'DIFFERS'} {[(p['piece'], p['dataIdentical']) for p in repeat['pieces']]}")
    print(f"measurements: {json.dumps(measured)}")
    for b in blocked:
        print(f"not served {b['object']}: {b['sheetState']} {b['stepStatus']} {'ok' if b['ok'] else 'UNEXPECTED'}")
    if expect is not None:
        old = json.loads(expect.read_text(encoding="utf-8"))
        key = lambda rec: [(r["piece"], r["firstDifference"], r["dataSha256"], [p["name"] for p in r["parts"]]) for r in rec["pieces"]]
        if key(old) != key(record):
            print(f"DRIFT from {expect}: commit a new dated record if this is intended")
            failures += 1
        else:
            print(f"matches {expect}")
    return 1 if failures else 0


def safe_name(name: str) -> str:
    """The route's download name rule, restated: runs outside [A-Za-z0-9._-] become '-'."""
    return re.sub(r"[^A-Za-z0-9._-]+", "-", name)


def identity(drop: dict) -> list[dict]:
    """Piece identity across the scene object, the download name and the file's own names."""
    out = []
    objects = {o["id"]: o for o in drop["scenes"]["A"]["objects"]}
    for piece in drop["pieces"]:
        served, obj = drop["takes"]["A"][piece["id"]], objects[piece["id"]]
        disposition = served.get("contentDisposition") or ""
        m = re.search(r'filename="([^"]+)"', disposition)
        filename = m.group(1) if m else None
        file_name = re.search(r"FILE_NAME\('([^']*)'", served["step"])
        product = re.search(r"PRODUCT\('([^']*)','([^']*)'", served["step"])
        want = f"{safe_name(obj['name'])}-build-sheet.step"
        row = {"objectId": piece["id"], "sceneName": obj["name"], "path": served.get("path"), "downloadName": filename,
               "headerFileName": file_name.group(1) if file_name else None, "product": product.group(1) if product else None,
               "objectIdInFile": f"'{piece['id']}'" in served["step"] and piece["id"] != obj["name"]}
        row["ok"] = (filename == want and row["headerFileName"] == f"{obj['name']}.step" and row["product"] == obj["name"])
        row["note"] = ("download name = piece name + '-build-sheet.step'; FILE_NAME and PRODUCT carry the piece name; "
                       "the scene object id is not written in the file")
        out.append(row)
    return out


def measurements(rows: list[dict]) -> dict:
    """Plain measurements from take A's OpenCascade readback, for the record."""
    by = {r["piece"]: r for r in rows}

    def extent(parts):
        lo = [min(p["minMm"][i] for p in parts) for i in range(3)]
        hi = [max(p["maxMm"][i] for p in parts) for i in range(3)]
        return {"minMm": fmt(lo), "maxMm": fmt(hi), "sizeMm": fmt([hi[i] - lo[i] for i in range(3)])}

    def steps(parts):
        s = [p for p in parts if p["name"].startswith("Step")]
        return {"steps": len(s), "riseMm": sorted({round(b["maxMm"][2] - a["maxMm"][2], 3) for a, b in zip(s, s[1:])} | {round(s[0]["maxMm"][2], 3)}),
                "treadMm": sorted({round(p["maxMm"][1] - p["minMm"][1], 3) for p in s})}
    return {"platform": extent(by["platform"]["parts"]),
            "stair": {**extent(by["stair"]["parts"]), **steps(by["stair"]["parts"])},
            "stepped": {**extent(by["stepped"]["parts"]), **steps(by["stepped"]["parts"])}}


def repeat_export(drop: dict, work: Path) -> dict:
    """The same sheet downloaded twice with no edit and no new take."""
    first, again = drop["takes"]["A"], drop["takes"]["A again"]
    rows = check_take(drop, "A again", work)
    pieces = []
    for piece in drop["pieces"]:
        a, b = first[piece["id"]]["step"], again[piece["id"]]["step"]
        header = lambda s: [l for l in s[:s.index("DATA;")].split("\n") if not l.startswith("FILE_NAME(")]
        stamp = lambda s: re.search(r"FILE_NAME\('[^']*','([^']*)'", s).group(1)
        pieces.append({"piece": piece["id"], "dataIdentical": data_section(a) == data_section(b),
                       "headerIdenticalExceptFileName": header(a) == header(b),
                       "fileNameTimestamps": [stamp(a), stamp(b)],
                       "downloadNameIdentical": first[piece["id"]].get("contentDisposition") == again[piece["id"]].get("contentDisposition")})
    ok = all(p["dataIdentical"] and p["headerIdenticalExceptFileName"] and p["downloadNameIdentical"] for p in pieces) and \
        all(r["firstDifference"] is None for r in rows)
    return {"pieces": pieces, "readback": [{"piece": r["piece"], "units": r["units"], "parts": [p["name"] for p in r["parts"]],
                                            "firstDifference": r["firstDifference"]} for r in rows], "ok": ok}


def _taller(text: str) -> str:
    """Raise every Z = 400 coordinate of Step 2's top face to 401 mm in the stepped piece."""
    if "'Step 2'" not in text or "MANIFOLD_SOLID_BREP('Top deck'" not in text:
        return text
    # Step 2's solid entities lie between Step 1's brep and its own; edit only those lines.
    lines = text.split("\n")
    start = next(i for i, l in enumerate(lines) if "MANIFOLD_SOLID_BREP('Step 1'" in l)
    end = next(i for i, l in enumerate(lines) if "MANIFOLD_SOLID_BREP('Step 2'" in l)
    for i in range(start + 1, end):
        lines[i] = re.sub(r"(CARTESIAN_POINT\('',\([^,]+,[^,]+,)400\.\)", r"\g<1>401.)", lines[i])
    return "\n".join(lines)


if __name__ == "__main__":
    sys.exit(main())
