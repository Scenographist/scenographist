"""IFC file-validity readback of the #140 contract scene, by stage (#148).

    python scripts/receiving/check_ifc.py <contracts dir> <ifc out dir> <record.json>
        [--self-test] [--expect docs/receiving/<date>-ifc-file-validity.json]

THIS IS NOT A RECEIVER RECORD. No IFC receiving application has been approved
for #148 (see docs/receiving-tools.md). IfcOpenShell is a parser and geometry
kernel, so every row here is file-validity evidence and is never marked passed
for a receiver. The procedure for an approved receiver is in
docs/receiving-tools.md.

The expectation comes only from the frozen scene (`scene-snapshot.json`) and
the scene contract (docs/scene-foundation.md; `shared/scene.ts` for the ramp,
"a wedge rising along +depth"). No writer helper is imported. For each object:

- **Category.** `omitted` (hidden, part or world: not drawn), `proxy` (has a
  source asset or non-exact provenance: an enclosing box that must say so), or
  `authored` (a box, or the ramp's wedge profile).
- **Stage 1, writer.** The IFC entities as written, read without the geometry
  kernel: the product's placement axes and origin, the extrusion profile and
  depth, the labels, units and identities.
- **Stage 2, kernel.** IfcOpenShell's world-coordinate tessellation compared
  vertex for vertex with the expected corners (1 mm, as in the Blender record),
  and its volume.
- **Stage 3, receiver.** Not run: recorded as `not run`.

The first stage that differs is recorded per object. Expectation controls
(the opposite Euler order, centimetres, Y-up left unmapped) must be rejected
at stage 1 by every drawn object that passed. File controls, mutated copies
of the written IFC, must each be rejected at their named stage.
"""

from __future__ import annotations

import datetime as dt
import hashlib
import json
import math
import sys
from pathlib import Path

TOL = 0.001  # metres, as docs/receiving-tools.md
AXIS_TOL = 1e-9
CONTROL: str | None = None


def rot(r: dict):
    """Degrees about X, then Y, then Z: R = Rz . Ry . Rx (docs/scene-foundation.md)."""
    a, b, c = (math.radians(r[k]) for k in ("x", "y", "z"))
    rx = [[1, 0, 0], [0, math.cos(a), -math.sin(a)], [0, math.sin(a), math.cos(a)]]
    ry = [[math.cos(b), 0, math.sin(b)], [0, 1, 0], [-math.sin(b), 0, math.cos(b)]]
    rz = [[math.cos(c), -math.sin(c), 0], [math.sin(c), math.cos(c), 0], [0, 0, 1]]
    mul = lambda p, q: [[sum(p[i][k] * q[k][j] for k in range(3)) for j in range(3)] for i in range(3)]
    return mul(rx, mul(ry, rz)) if CONTROL == "euler-xyz" else mul(rz, mul(ry, rx))


def apply(m, v):
    return [sum(m[i][k] * v[k] for k in range(3)) for i in range(3)]


def z_up(v):
    """Scene Y-up to IFC Z-up, (x, y, z) -> (x, -z, y). A proper rotation."""
    return list(v) if CONTROL == "y-up" else [v[0], -v[2], v[1]]


def scale() -> float:
    """Scene metres to IFC metres; the centimetres control expects 100x."""
    return 100.0 if CONTROL == "centimetres" else 1.0


# The IFC geometry contract (docs/s08-ifc-geometry.md): these kinds are
# authored boxes, these are authored swept profiles; every other drawn kind,
# and anything with a source asset or non-exact provenance, is a labelled
# bounding-box proxy.
BOX_KINDS = {"box", "wall", "platform", "column"}
PROFILE_KINDS = {"ramp", "stair", "stepped_platform"}


def category(o: dict) -> str:
    if not o.get("visible", True) or o["kind"] in ("part", "world"):
        return "omitted"
    if o.get("asset") or o.get("provenance") != "exact":
        return "proxy: generated"
    if o["kind"] in BOX_KINDS | PROFILE_KINDS:
        return "authored"
    return "proxy: unsupported kind"


def local_section(o: dict):
    """(depth, height) section in the object's local scene frame; swept along width."""
    d, h = o["size"]["depth"], o["size"]["height"]
    if category(o) == "authored" and o["kind"] in PROFILE_KINDS:
        if o["kind"] != "ramp":
            raise SystemExit(f"{o['id']}: stair profiles are not covered by this check (see verify_ifc_geometry.py)")
        return [(-d / 2, -h / 2), (d / 2, -h / 2), (d / 2, h / 2)]  # rises along +depth (z)
    return [(-d / 2, -h / 2), (d / 2, -h / 2), (d / 2, h / 2), (-d / 2, h / 2)]


def expected(o: dict):
    m, k = rot(o["rotation"]), scale()
    p = [o["position"][c] for c in ("x", "y", "z")]
    w = o["size"]["width"]
    section = local_section(o)
    corners = []
    for x in (-w / 2, w / 2):
        for z, y in section:
            local = apply(m, [x, y, z])
            corners.append(z_up([k * (p[i] + local[i]) for i in range(3)]))
    area = abs(sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(section, section[1:] + section[:1]))) / 2
    axes = [z_up(apply(m, v)) for v in ([1, 0, 0], [0, 0, -1], [0, 1, 0])]
    centre = z_up([k * c for c in p])
    base = [centre[i] - axes[2][i] * k * o["size"]["height"] / 2 for i in range(3)]
    dims = {d: k * o["size"][d] for d in ("width", "depth", "height")}
    return {"corners": corners, "volume": area * w * k ** 3, "axes": axes, "base": base, "dims": dims,
            "section": [(k * u, k * v) for u, v in section]}


def nearest(a, b) -> float:
    if not a or not b:
        return math.inf
    return max(max(min(math.dist(p, q) for q in b) for p in a), max(min(math.dist(p, q) for p in a) for q in b))


def read(ifc_path: Path):
    import ifcopenshell
    import ifcopenshell.geom
    import ifcopenshell.util.element
    import ifcopenshell.util.placement
    import ifcopenshell.util.shape
    import ifcopenshell.validate

    model = ifcopenshell.open(str(ifc_path))
    logger = ifcopenshell.validate.json_logger()
    ifcopenshell.validate.validate(model, logger, express_rules=True)
    settings = ifcopenshell.geom.settings()
    settings.set("use-world-coords", True)
    products = {}
    for p in model.by_type("IfcBuildingElementProxy"):
        place = ifcopenshell.util.placement.get_local_placement(p.ObjectPlacement)
        reps = [r for r in p.Representation.Representations if r.RepresentationIdentifier == "Body"]
        items = [i for r in reps for i in r.Items]
        solid = items[0] if len(items) == 1 and items[0].is_a("IfcExtrudedAreaSolid") else None
        profile = None
        if solid is not None:
            prof = solid.SweptArea
            if prof.is_a("IfcRectangleProfileDef"):
                profile = {"type": "rectangle", "x": prof.XDim, "y": prof.YDim}
            elif prof.is_a("IfcArbitraryClosedProfileDef"):
                pts = [tuple(c.Coordinates) for c in prof.OuterCurve.Points]
                profile = {"type": "polygon", "points": pts[:-1] if pts[0] == pts[-1] else pts}
        try:
            shape = ifcopenshell.geom.create_shape(settings, p)
            g = shape.geometry
            verts = [tuple(v) for v in zip(g.verts[0::3], g.verts[1::3], g.verts[2::3])]
            kernel = {"vertices": verts, "triangles": len(g.faces) // 3, "volume": ifcopenshell.util.shape.get_volume(g)}
        except Exception as error:  # a kernel refusal is a stage-2 finding
            kernel = {"error": str(error)}
        products[p.Tag] = {
            "globalId": p.GlobalId,
            "name": p.Name,
            "psets": ifcopenshell.util.element.get_psets(p).get("Pset_ScenographistProvenance", {}),
            "origin": [float(v) for v in place[:3, 3]],
            "axes": [[float(v) for v in place[:3, i]] for i in range(3)],
            "relativeToStorey": bool(p.ObjectPlacement.PlacementRelTo
                                     and p.ObjectPlacement.PlacementRelTo.PlacesObject
                                     and p.ObjectPlacement.PlacementRelTo.PlacesObject[0].is_a("IfcBuildingStorey")),
            "depth": solid.Depth if solid is not None else None,
            "profile": profile,
            "kernel": kernel,
        }
    lengths = [u for u in model.by_type("IfcSIUnit") if u.UnitType == "LENGTHUNIT"]
    angles = [u for u in model.by_type("IfcSIUnit") if u.UnitType == "PLANEANGLEUNIT"]
    storey = model.by_type("IfcBuildingStorey")
    storey_m = ifcopenshell.util.placement.get_local_placement(storey[0].ObjectPlacement) if storey else None
    return {
        "parser": f"IfcOpenShell {ifcopenshell.version}",
        "schema": model.schema,
        "schemaErrors": [s.get("message", str(s)) if isinstance(s, dict) else str(s) for s in logger.statements],
        "lengthUnit": [(u.Prefix, u.Name) for u in lengths],
        "angleUnit": [(u.Prefix, u.Name) for u in angles],
        # Spatial structure, read from the relationships themselves.
        "aggregation": [(r.RelatingObject.is_a(), sorted(o.is_a() for o in r.RelatedObjects)) for r in model.by_type("IfcRelAggregates")],
        "containment": {p.Tag: [r.RelatingStructure.is_a() for r in model.by_type("IfcRelContainedInSpatialStructure") if p in r.RelatedElements]
                        for p in model.by_type("IfcBuildingElementProxy")},
        "storeyIdentity": storey_m is not None and all(abs(storey_m[i][j] - (i == j)) < 1e-12 for i in range(4) for j in range(4)),
        "products": products,
    }


def writer_findings(o: dict, got: dict, want: dict) -> list[str]:
    """Stage 1: the entities as written, without the geometry kernel."""
    bad = []
    s, cat = want["dims"], category(o)
    if not got["relativeToStorey"]:
        bad.append("placement not relative to the storey")
    if math.dist(got["origin"], want["base"]) > TOL:
        bad.append(f"placement origin {[round(v, 6) for v in got['origin']]} != {[round(v, 6) for v in want['base']]}")
    for name, g, w in zip(("X", "Y", "Z"), got["axes"], want["axes"]):
        if math.dist(g, w) > AXIS_TOL:
            bad.append(f"placement {name} axis {[round(v, 9) for v in g]} != {[round(v, 9) for v in w]}")
    prof = got["profile"]
    if prof is None:
        bad.append("body is not one extruded solid")
    elif o["kind"] in PROFILE_KINDS and cat == "authored":
        # Profile (depth, height) maps to local IFC (-Y, +Z) and is swept along width.
        pts = sorted((round(u, 9), round(v, 9)) for u, v in prof["points"])
        if prof["type"] != "polygon" or pts != sorted((round(u, 9), round(v, 9)) for u, v in want["section"]):
            bad.append(f"ramp section {prof}")
        if abs((got["depth"] or 0) - s["width"]) > 1e-9:
            bad.append(f"sweep {got['depth']} != width {s['width']}")
    else:
        if prof["type"] != "rectangle" or abs(prof["x"] - s["width"]) > 1e-9 or abs(prof["y"] - s["depth"]) > 1e-9:
            bad.append(f"profile {prof} != {s['width']} x {s['depth']}")
        if abs((got["depth"] or 0) - s["height"]) > 1e-9:
            bad.append(f"extrusion {got['depth']} != height {s['height']}")
    ps = got["psets"]
    representation = ("authored parametric profile" if o["kind"] in PROFILE_KINDS else "authored parametric box") if cat == "authored" else "bounding-box proxy"
    if ps.get("GeometryRepresentation") != representation:
        bad.append(f"GeometryRepresentation {ps.get('GeometryRepresentation')!r} != {representation!r}")
    if ps.get("Provenance") != o["provenance"]:
        bad.append(f"Provenance {ps.get('Provenance')!r} != {o['provenance']!r}")
    if cat.startswith("proxy"):
        if "bounding-box proxy" not in (ps.get("ExportNotice") or ""):
            bad.append("proxy notice missing")
    if cat == "proxy: generated":
        if not got["name"].endswith("(visual only)"):
            bad.append("generated proxy name lacks '(visual only)'")
        if o.get("asset") and ps.get("SourceAsset") != o["asset"]:
            bad.append("generated proxy lost its SourceAsset")
    elif got["name"].endswith("(visual only)"):
        bad.append("authored object labelled visual only")
    return bad


def kernel_findings(o: dict, got: dict, want: dict) -> tuple[list[str], dict]:
    k = got["kernel"]
    if "error" in k:
        return [f"kernel refused the body: {k['error']}"], {}
    err = nearest(want["corners"], k["vertices"])
    distinct = len({tuple(round(c, 6) for c in v) for v in k["vertices"]})
    bad = []
    if err > TOL:
        bad.append(f"tessellated vertices {err:.6f} m from the expected corners")
    if distinct != len(want["corners"]):
        bad.append(f"{distinct} distinct vertices, wanted {len(want['corners'])}")
    if not math.isclose(k["volume"], want["volume"], rel_tol=1e-7, abs_tol=1e-12):
        bad.append(f"volume {k['volume']} != {want['volume']}")
    return bad, {"maxVertexError_m": float(f"{err:.3g}"), "vertices": distinct, "triangles": k["triangles"], "volume_m3": round(k["volume"], 9)}


def check(scene: dict, rb: dict, schedule_map: dict | None, plan: dict | None) -> dict:
    rows, file_findings = [], []
    if rb["schema"] != "IFC4":
        file_findings.append(f"schema {rb['schema']}")
    if rb["schemaErrors"]:
        file_findings.append(f"{len(rb['schemaErrors'])} schema/EXPRESS errors: {rb['schemaErrors'][:3]}")
    if rb["lengthUnit"] != [(None, "METRE")]:
        file_findings.append(f"length unit {rb['lengthUnit']}, wanted metres with no prefix")
    if rb["angleUnit"] != [(None, "RADIAN")]:
        file_findings.append(f"plane angle unit {rb['angleUnit']}")
    want_aggregation = [("IfcBuilding", ["IfcBuildingStorey"]), ("IfcProject", ["IfcSite"]), ("IfcSite", ["IfcBuilding"])]
    if sorted(rb.get("aggregation", [])) != want_aggregation:
        file_findings.append(f"spatial aggregation {sorted(rb.get('aggregation', []))}, wanted project > site > building > storey")
    for tag, where in sorted(rb.get("containment", {}).items()):
        if where != ["IfcBuildingStorey"]:
            file_findings.append(f"{tag} contained in {where}, wanted exactly one IfcBuildingStorey")
    if not rb["storeyIdentity"]:
        file_findings.append("storey placement is not the identity: world Z-up frame moved")
    drawn = [o for o in scene["objects"] if category(o) != "omitted"]
    proxies = [o for o in drawn if category(o).startswith("proxy")]
    if plan is not None:
        fid = [f["fidelity"] for f in plan["files"] if f["path"] == "bim/scene.ifc"]
        want_fid = "visual_only" if proxies else "exact"
        if fid != [want_fid]:
            file_findings.append(f"planned file fidelity {fid}, wanted {want_fid}: generated geometry must stay explicitly non-exact")
    extra = sorted(set(rb["products"]) - {o["id"] for o in drawn})
    if extra:
        file_findings.append(f"products with no drawn source object: {extra}")
    for o in scene["objects"]:
        cat = category(o)
        row = {"object": o["id"], "kind": o["kind"], "category": cat, "receiver": "not run"}
        got = rb["products"].get(o["id"])
        if cat == "omitted":
            row["writer"] = "ok: not written" if got is None else "written but should be omitted"
            row["firstDifference"] = None if got is None else "writer"
            row["reason"] = "hidden" if not o.get("visible", True) else o["kind"]
            rows.append(row)
            continue
        if got is None:
            row.update({"writer": ["missing product"], "kernel": "not reached", "firstDifference": "writer"})
            rows.append(row)
            continue
        want = expected(o)
        w = writer_findings(o, got, want)
        k, measured = kernel_findings(o, got, want)
        row.update({"globalId": got["globalId"], "writer": w or "ok", "kernel": k or "ok", **measured})
        row["firstDifference"] = "writer" if w else "kernel" if k else None
        rows.append(row)
    if schedule_map is not None:
        for r in schedule_map["rows"]:
            ids = [rb["products"].get(i, {}).get("globalId") for i in r["objectIds"]]
            if ids != r["ifcGlobalIds"]:
                file_findings.append(f"schedule-map record {r['csvRecord']} names GlobalIds {r['ifcGlobalIds']}, the IFC has {ids}")
    differ = [r for r in rows if r["firstDifference"]]
    return {"file": file_findings or "ok", "objects": rows,
            "firstDifference": "file" if file_findings else (differ[0]["firstDifference"] if differ else None)}


FILE_CONTROLS = {
    # name: (description, mutation, stage that must reject it)
    "proxy-relabelled-exact": ("the chair proxy's labels say authored and exact",
        lambda t: t.replace("row (visual only)'", "row'", 1).replace("'bounding-box proxy'", "'authored parametric box'", 1), "writer"),
    "centimetre-unit": ("the length unit gets a CENTI prefix", lambda t: t.replace("IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)", "IFCSIUNIT(*,.LENGTHUNIT.,.CENTI.,.METRE.)"), "file"),
    "ramp-reversed": ("the ramp's high edge moved to the back",
        lambda t: _reverse_ramp(t), "writer"),
    "deck-not-contained": ("the deck is left out of the storey's containment relationship",
        lambda t: _uncontain(t, "deck"), "file"),
    "chair-copy-dropped": ("the second generated chair product is removed",
        lambda t: "\n".join(l for l in t.split("\n") if "'chair-copy',.NOTDEFINED." not in l), "file"),
}


def _uncontain(text: str, tag: str) -> str:
    """Remove one product's reference from IFCRELCONTAINEDINSPATIALSTRUCTURE."""
    import re as _re
    ref = _re.search(rf"^(#\d+)=IFCBUILDINGELEMENTPROXY\([^\n]*'{tag}',\.NOTDEFINED\.\);", text, _re.M)
    if not ref:
        return text
    out = []
    for line in text.split("\n"):
        if "IFCRELCONTAINEDINSPATIALSTRUCTURE(" in line:
            line = _re.sub(rf"(?<=[(,]){ref.group(1)}(?=[,)])", "", line).replace("(,", "(").replace(",,", ",").replace(",)", ")")
        out.append(line)
    return "\n".join(out)


def _reverse_ramp(text: str) -> str:
    # The wedge's high vertex is at (+depth/2, +height/2); move it to (-depth/2, +height/2).
    return text.replace("IFCCARTESIANPOINT((1.5,1.))", "IFCCARTESIANPOINT((-1.5,1.))", 1)


def main() -> int:
    global CONTROL
    flags = {a for a in sys.argv[1:] if a.startswith("--")}
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    expect = None
    if "--expect" in sys.argv:
        expect = Path(sys.argv[sys.argv.index("--expect") + 1])
        args = [a for a in args if Path(a) != expect]
    if len(args) != 3:
        print(__doc__)
        return 2
    contracts, ifc_dir, out = Path(args[0]), Path(args[1]), Path(args[2])
    snapshot = (contracts / "scene-snapshot.json").read_bytes()
    scene = json.loads(snapshot)
    schedule_map = json.loads((contracts / "bim" / "schedule-map.json").read_text(encoding="utf-8"))
    plan = json.loads((ifc_dir / "plan.json").read_text(encoding="utf-8"))
    ifc_path = ifc_dir / "bim" / "scene.ifc"
    rb = read(ifc_path)
    result = check(scene, rb, schedule_map, plan)
    failures = 0 if result["firstDifference"] is None else 1

    controls = {}
    if "--self-test" in flags:
        drawn_ok = [r["object"] for r in result["objects"] if r["category"] != "omitted" and r["firstDifference"] is None]
        for control in ("euler-xyz", "centimetres", "y-up"):
            CONTROL = control
            c = check(scene, rb, schedule_map, plan)
            CONTROL = None
            caught = {r["object"]: r["firstDifference"] for r in c["objects"] if r["object"] in drawn_ok}
            # An unrotated object cannot see the Euler order: only rotated ones must reject it.
            must = [i for i in drawn_ok if control != "euler-xyz" or
                    sum(1 for v in next(o for o in scene["objects"] if o["id"] == i)["rotation"].values() if v) > 1]
            ok = bool(must) and all(caught[i] == "writer" for i in must)
            controls[control] = {"kind": "expectation", "rejectedAt": "writer", "objects": len(must), "ok": ok}
            print(f"expectation control {control}: {'rejected at the writer stage by' if ok else 'NOT REJECTED by'} {len(must)} objects")
        scratch = out.parent / f".{out.stem}-controls"
        scratch.mkdir(parents=True, exist_ok=True)
        text = ifc_path.read_text(encoding="utf-8")
        for name, (desc, mutate, stage) in FILE_CONTROLS.items():
            bad = mutate(text)
            if bad == text:
                controls[name] = {"kind": "file", "description": desc, "ok": False, "detail": "mutation did not apply"}
                print(f"file control {name}: mutation did not apply")
                continue
            path = scratch / f"{name}.ifc"
            path.write_text(bad, encoding="utf-8")
            c = check(scene, read(path), schedule_map, plan)
            ok = c["firstDifference"] == stage
            detail = c["file"] if c["file"] != "ok" else [f"{r['object']}: {r['writer'] if r['firstDifference'] == 'writer' else r['kernel']}"
                                                       for r in c["objects"] if r["firstDifference"]]
            controls[name] = {"kind": "file", "description": desc, "wantedStage": stage, "firstDifference": c["firstDifference"], "ok": ok, "detail": detail}
            print(f"file control {name}: first difference at {c['firstDifference']} (wanted {stage}) {'ok' if ok else 'NOT CAUGHT'}")
        # The package plan claims the file is exact although it holds proxies.
        exact_plan = {**plan, "files": [{**f, "fidelity": "exact"} for f in plan["files"]]}
        c = check(scene, rb, schedule_map, exact_plan)
        ok = c["firstDifference"] == "file"
        controls["plan-fidelity-exact"] = {"kind": "plan", "description": "the planned file fidelity says exact", "wantedStage": "file",
                                           "firstDifference": c["firstDifference"], "ok": ok, "detail": c["file"]}
        print(f"plan control plan-fidelity-exact: first difference at {c['firstDifference']} (wanted file) {'ok' if ok else 'NOT CAUGHT'}")
        failures += sum(not c["ok"] for c in controls.values())

    import ifcopenshell
    record = {
        "date": dt.date.today().isoformat(),
        "evidence": "file validity only: no IFC receiving application was run; not a receiver pass under #148",
        "parser": rb["parser"],
        "python": sys.version.split()[0],
        "stages": ["scene (scene-snapshot.json)", "writer (IFC entities, no kernel)", "kernel (IfcOpenShell world tessellation)", "receiver (not run)"],
        "fixture": {
            "scene": scene["id"], "revision": scene["revision"],
            "sceneSha256": hashlib.sha256(snapshot).hexdigest(),
            "ifcSha256": hashlib.sha256(ifc_path.read_bytes()).hexdigest(),
            "plannedFidelity": [f["fidelity"] for f in plan["files"] if f["path"] == "bim/scene.ifc"],
        },
        "tolerance_m": TOL,
        "units": {"length": rb["lengthUnit"], "planeAngle": rb["angleUnit"], "storeyIsWorldZUp": rb["storeyIdentity"]},
        "spatial": {"aggregation": sorted(rb["aggregation"]), "containedInStorey": sorted(t for t, w in rb["containment"].items() if w == ["IfcBuildingStorey"])},
        "schemaErrors": len(rb["schemaErrors"]),
        "file": result["file"],
        "firstDifference": result["firstDifference"],
        "objects": result["objects"],
        "controls": controls,
    }
    out.write_text(json.dumps(record, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    for r in result["objects"]:
        detail = "" if r["category"] == "omitted" else f" worst {r.get('maxVertexError_m')} m, {r.get('vertices')} vertices, volume {r.get('volume_m3')} m3"
        print(f"{r['object']:11} {r['category']:9} writer {r['writer'] if isinstance(r['writer'], str) else 'FAIL ' + '; '.join(r['writer'])}"
              f" | kernel {r.get('kernel', '-') if isinstance(r.get('kernel', '-'), str) else 'FAIL ' + '; '.join(r['kernel'])}"
              f" | receiver {r['receiver']}{detail}")
    print(f"file: {result['file']}; first difference: {result['firstDifference']}; parser {rb['parser']}, schema errors {len(rb['schemaErrors'])}")
    if expect is not None:
        old = json.loads(expect.read_text(encoding="utf-8"))
        key = lambda rec: [(r["object"], r["category"], r["firstDifference"]) for r in rec["objects"]]
        if key(old) != key(record) or old["fixture"]["ifcSha256"] != record["fixture"]["ifcSha256"] or old["file"] != record["file"]:
            print(f"DRIFT from {expect}: commit a new dated record if this is intended")
            failures += 1
        else:
            print(f"matches {expect}")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
