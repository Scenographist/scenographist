"""Check BlenderDMX's import of the #144 oriented rigs against the source scenes.

Usage:
  python check_blenderdmx.py <mvr dir> <readback dir> <out.json> [--expect <record.json>]

<mvr dir> holds <rig>.mvr and <rig>.scene.json from mvr-fixtures.ts; <readback
dir> holds <rig>.json from blenderdmx_readback.py.

Expectations come from the scene document and the documented MVR contract
(docs/s08-mvr-validation.md): Studio is Y-up, metres, rotation X then Y then Z
(R = Rz·Ry·Rx); MVR is Z-up with C(x, y, z) = (x, −z, y), orientation C·R·C⁻¹.
They are never read from the writer. The MVR file itself is only used for:
  * the UUID ↔ source-object table in its UserData (identity is "does the
    receiver keep the UUID it was sent"), and the GDTFSpec/GDTFMode it names;
  * a self-check that composing its matrices per the spec reproduces the scene,
    so a receiver mismatch is not mistaken for a writer defect.

A receiver mismatch is a finding, recorded with status "mismatch" or "lost".
The script fails (exit 1) only when our own file is wrong, a fixture is missing,
a negative control is not rejected, or, with --expect, any status differs from
the committed record (in either direction: a fix in the receiver needs a new
dated record too).
"""

import datetime
import json
import math
import re
import sys
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

TOL_M = 0.001
TOL_DEG = 0.1
FLAT_FIXTURE_COUNT = 15


def mat_mul(a, b):
    return [[sum(a[i][k] * b[k][j] for k in range(len(b))) for j in range(len(b[0]))] for i in range(len(a))]


def transpose(a):
    return [list(r) for r in zip(*a)]


def rx(d):
    c, s = math.cos(math.radians(d)), math.sin(math.radians(d))
    return [[1, 0, 0], [0, c, -s], [0, s, c]]


def ry(d):
    c, s = math.cos(math.radians(d)), math.sin(math.radians(d))
    return [[c, 0, s], [0, 1, 0], [-s, 0, c]]


def rz(d):
    c, s = math.cos(math.radians(d)), math.sin(math.radians(d))
    return [[c, -s, 0], [s, c, 0], [0, 0, 1]]


C = [[1, 0, 0], [0, 0, -1], [0, 1, 0]]
I3 = [[1, 0, 0], [0, 1, 0], [0, 0, 1]]


def expected_pose(o, order="zyx", scale=1.0, basis=C):
    r = o["rotation"]
    if order == "zyx":
        R = mat_mul(rz(r["z"]), mat_mul(ry(r["y"]), rx(r["x"])))
    else:  # negative control: the opposite (X·Y·Z) composition
        R = mat_mul(rx(r["x"]), mat_mul(ry(r["y"]), rz(r["z"])))
    p = o["position"]
    v = [p["x"], p["y"], p["z"]]
    pos = [sum(basis[i][k] * v[k] for k in range(3)) * scale for i in range(3)]
    return pos, mat_mul(basis, mat_mul(R, transpose(basis)))


CONTROLS = {
    "euler-xyz": dict(order="xyz"),
    "centimetres": dict(scale=0.01),
    "y-up-unmapped": dict(basis=I3),
}


def angle_between(a, b):
    """Rotation angle in degrees between two 3×3 rotations (columns normalised)."""

    def norm_cols(m):
        cols = transpose(m)
        return transpose([[v / math.sqrt(sum(x * x for x in col)) for v in col] for col in cols])

    a, b = norm_cols(a), norm_cols(b)
    tr = sum(sum(a[k][i] * b[k][i] for k in range(3)) for i in range(3))
    return math.degrees(math.acos(max(-1.0, min(1.0, (tr - 1) / 2))))


def dist(a, b):
    return math.sqrt(sum((x - y) ** 2 for x, y in zip(a, b)))


def position_status(actual, expected):
    error = dist(actual, expected)
    return ("ok" if error <= TOL_M else "mismatch"), error


def displacement_control(poses):
    """Displace each passing receiver position independently along MVR X."""
    results = []
    for rig, object_id, actual, expected in poses:
        shifted = [actual[0] + 0.010, *actual[1:]]
        status, error = position_status(shifted, expected)
        results.append(row(rig, object_id, "10 mm position displacement", status, error=error))
    return results


def mvr_matrix(el):
    v = [list(map(float, x.split(","))) for x in re.findall(r"\{([^}]*)\}", el.find("Matrix").text)]
    R = transpose(v[:3])  # MVR lists basis vectors u, v, w
    return [R[0] + [v[3][0] / 1000], R[1] + [v[3][1] / 1000], R[2] + [v[3][2] / 1000], [0, 0, 0, 1]]


def read_mvr(path):
    with zipfile.ZipFile(path) as z:
        root = ET.fromstring(z.read("GeneralSceneDescription.xml"))
    source = {e.get("uuid"): e.get("id") for e in root.iter("SourceObject")}
    fixtures = {}

    def walk(el, parent):
        for c in el:
            if c.tag in ("Fixture", "GroupObject"):
                world = mat_mul(parent, mvr_matrix(c))
                if c.tag == "Fixture":
                    fixtures[c.get("uuid")] = {
                        "name": c.get("name"),
                        "world": world,
                        "gdtf": c.findtext("GDTFSpec"),
                        "mode": c.findtext("GDTFMode"),
                        "focus": c.findtext("Focus"),
                    }
                cl = c.find("ChildList")
                if cl is not None:
                    walk(cl, world)
            elif c.tag in ("ChildList", "Layers", "Layer"):
                walk(c, parent)

    walk(root.find("Scene"), [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]])
    return source, fixtures


def row(rig, obj, attribute, status, expected=None, got=None, error=None, note=None):
    r = {"rig": rig, "object": obj, "attribute": attribute, "status": status}
    for k, v in (("expected", expected), ("got", got), ("error", error), ("note", note)):
        if v is not None:
            r[k] = round(v, 6) if isinstance(v, float) else v
    return r


def check_rig(rig, mvr_dir, rb_dir):
    scene = json.loads((mvr_dir / f"{rig}.scene.json").read_text())
    objects = {o["id"]: o for o in scene["objects"]}
    source, file_fixtures = read_mvr(mvr_dir / f"{rig}.mvr")
    rb = json.loads((rb_dir / f"{rig}.json").read_text())
    got = {f["uuid"].upper(): f for f in rb["fixtures"]}
    rows, self_errors, passing_poses, flat_positions = [], [], [], []
    for uuid, ff in sorted(file_fixtures.items(), key=lambda kv: kv[1]["name"]):
        o = objects[source[uuid]]
        p = o["params"]
        pos, R = expected_pose(o)
        # Self-check: our file, composed per the MVR spec, reproduces the scene.
        fw = ff["world"]
        file_pos_err = dist([fw[i][3] for i in range(3)], pos)
        file_rot_err = angle_between([r[:3] for r in fw[:3]], R)
        if file_pos_err > 1e-6 or file_rot_err > 1e-4:
            self_errors.append(f"{rig}/{o['id']}: file {file_pos_err:.2e} m, {file_rot_err:.2e}°")
        f = got.get(uuid.upper())
        if f is None:
            rows.append(row(rig, o["id"], "identity (UUID)", "lost"))
            continue
        rows.append(row(rig, o["id"], "identity (UUID)", "ok", uuid, f["uuid"]))
        rows.append(
            row(rig, o["id"], "name", "ok" if f["userFixtureName"] == o["name"] else "mismatch",
                o["name"], f["userFixtureName"],
                note=f"Blender object and collection renamed to {f['name']!r}")
        )
        fid_ok = f["fixtureId"] == str(p["channel"]) and f["fixtureIdNumeric"] == p["channel"]
        rows.append(row(rig, o["id"], "fixture id", "ok" if fid_ok else "mismatch", p["channel"], f["fixtureId"]))
        rows.append(row(rig, o["id"], "GDTF profile", "ok" if f["profile"] == ff["gdtf"] else "mismatch", ff["gdtf"], f["profile"]))
        rows.append(row(rig, o["id"], "DMX mode", "ok" if f["mode"] == ff["mode"] else "mismatch", ff["mode"], f["mode"]))
        patch = [(b["universe"], b["address"]) for b in f["breaks"]]
        rows.append(
            row(rig, o["id"], "patch (universe.address)",
                "ok" if patch == [(p["universe"], p["address"])] else "mismatch",
                f"{p['universe']}.{p['address']}", ", ".join(f"{u}.{a}" for u, a in patch))
        )
        m = f["rootMatrixWorld"]
        gpos, gR = [m[i][3] for i in range(3)], [r[:3] for r in m[:3]]
        position, perr = position_status(gpos, pos)
        rerr = angle_between(gR, R)
        rows.append(row(rig, o["id"], "position", position, error=perr))
        if rig.endswith("-flat") and position == "ok":
            flat_positions.append((rig, o["id"], gpos, pos))
        aim = "TRACK_TO" in f["rootConstraints"]
        rows.append(
            row(rig, o["id"], "mounting orientation", "ok" if rerr <= TOL_DEG else "mismatch", error=rerr,
                note="body is driven by BlenderDMX's aim (Track To) constraint" if aim else None)
        )
        if perr <= TOL_M and rerr <= TOL_DEG:
            passing_poses.append((o, gpos, gR))
        fc = p.get("focus")
        if fc is not None:
            efocus = [fc["x"], -fc["z"], fc["y"]]
            linked = (f.get("targetProps") or {}).get("Target ID", "").upper() == (ff["focus"] or "").upper()
            if f["targetWorld"] is None:
                rows.append(row(rig, o["id"], "focus target", "lost"))
            elif not linked:
                # A default target, not the MVR FocusPoint. Its position can
                # coincide with the focus (e.g. a focus at the origin); that is
                # not a pass.
                rows.append(row(rig, o["id"], "focus target", "lost",
                                error=dist(f["targetWorld"], efocus),
                                note="FocusPoint not linked; BlenderDMX created a default target at the origin"))
            else:
                ferr = dist(f["targetWorld"], efocus)
                rows.append(row(rig, o["id"], "focus target", "ok" if ferr <= TOL_M else "mismatch", error=ferr))
            # What the designer sees: does the beam (−Z of the object BlenderDMX
            # aims) point from the scene position at the scene focus?
            want = [efocus[i] - pos[i] for i in range(3)]
            if f.get("aim") is None:
                rows.append(row(rig, o["id"], "beam aim at focus", "lost", note="no aim constraint"))
            elif math.sqrt(sum(v * v for v in want)) > 1e-9:
                am = f["aim"]["matrixWorld"]
                if f["aim"]["trackAxis"] != "TRACK_NEGATIVE_Z":
                    raise SystemExit(f"{rig}/{o['id']}: unexpected aim axis {f['aim']['trackAxis']}")
                beam = [-am[i][2] for i in range(3)]
                cos = sum(a * b for a, b in zip(beam, want)) / (
                    math.sqrt(sum(v * v for v in beam)) * math.sqrt(sum(v * v for v in want)))
                aerr = math.degrees(math.acos(max(-1.0, min(1.0, cos))))
                rows.append(row(rig, o["id"], "beam aim at focus", "ok" if aerr <= TOL_DEG else "mismatch", error=aerr,
                                note=f"{f['aim']['constraint']} on {'head' if f['headConstraints'] else 'body'}"))
    rows.append(
        row(rig, "*", "source provenance (UserData)", "ok" if rb["provenanceFound"] else "lost",
            note="MVR UserData is optional for receivers; the file says it may be discarded")
    )
    return rows, self_errors, passing_poses, flat_positions, rb, len(file_fixtures), len(rb["fixtures"])


def main():
    args = sys.argv[1:]
    expect = None
    if "--expect" in args:
        i = args.index("--expect")
        expect = json.loads(Path(args[i + 1]).read_text())
        del args[i : i + 2]
    mvr_dir, rb_dir, out = Path(args[0]), Path(args[1]), Path(args[2])
    rigs = sorted(p.name[: -len(".scene.json")] for p in mvr_dir.glob("*.scene.json"))
    rows, self_errors, passing, flat_positions, failures, tool = [], [], [], [], [], None
    for rig in rigs:
        r, se, pp, positions, rb, n_file, n_rb = check_rig(rig, mvr_dir, rb_dir)
        rows += r
        self_errors += se
        passing += pp
        flat_positions += positions
        if n_rb != n_file:
            failures.append(f"{rig}: {n_rb} fixtures imported, {n_file} in the file")
        tool = {k: rb[k] for k in ("tool", "toolVersion", "blender", "blenderBuildHash", "platform", "importer")}
    controls = {}
    for name, kw in CONTROLS.items():
        if not passing:
            controls[name] = "not exercised: no fixture pose passed"
            continue
        accepted = [o["id"] for o, gpos, gR in passing
                    if dist(gpos, expected_pose(o, **kw)[0]) <= TOL_M and angle_between(gR, expected_pose(o, **kw)[1]) <= TOL_DEG]
        controls[name] = "rejected by every passing pose" if not accepted else f"ACCEPTED by {accepted}"
        if accepted:
            failures.append(f"negative control {name} accepted by {accepted}")
    failures += [f"our MVR does not reproduce the scene: {e}" for e in self_errors]
    shifted = displacement_control(flat_positions)
    unique = {(r["rig"], r["object"]) for r in shifted}
    if len(shifted) != FLAT_FIXTURE_COUNT or len(unique) != FLAT_FIXTURE_COUNT:
        failures.append(f"10 mm position control requires {FLAT_FIXTURE_COUNT} unique passing flat fixtures, observed {len(unique)}")
    failures += [
        f"10 mm position control accepted by {r['rig']}/{r['object']}"
        for r in shifted if r["status"] != "mismatch"
    ]
    summary = {}
    for r in rows:
        key = f"{'flat' if r['rig'].endswith('-flat') else 'nested'}:{r['attribute']}"
        summary.setdefault(key, {}).setdefault(r["status"], 0)
        summary[key][r["status"]] += 1
    record = {
        "date": datetime.date.today().isoformat(),
        "receiver": tool,
        "fixture": "tests/fixtures/mvr/rigs.json (all five rigs), written by rigMvr as stage/rig.mvr; each also written flat",
        "tolerance": {"m": TOL_M, "deg": TOL_DEG},
        "fileSelfCheck": "ok" if not self_errors else self_errors,
        "negativeControls": controls,
        "positionDisplacementControls": shifted,
        "summary": summary,
        "rows": rows,
    }
    if expect is not None:
        key = lambda r: (r["rig"], r["object"], r["attribute"])
        before = {key(r): r["status"] for r in expect["rows"]}
        now = {key(r): r["status"] for r in rows}
        drift = sorted(f"{'/'.join(k)}: {before.get(k)} -> {now.get(k)}" for k in set(before) | set(now) if before.get(k) != now.get(k))
        failures += [f"differs from the committed record: {d}" for d in drift]
    out.write_text(json.dumps(record, indent=1) + "\n")
    for k in sorted(summary):
        print(f"{k:45s} {summary[k]}")
    print("negative controls:", controls)
    print("10 mm position controls rejected:", sum(r["status"] == "mismatch" for r in shifted), "/", FLAT_FIXTURE_COUNT)
    for f in failures:
        print("FAIL", f)
    sys.exit(1 if failures else 0)


if __name__ == "__main__":
    main()
