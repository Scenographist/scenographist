"""check_blender.py on synthetic readbacks (#481, #482).

    python3 -I scripts/receiving/test_check_blender.py

No Blender here. The readbacks under fixtures/blender/ are emulated from the
production writers' files by blender-synthetic-readbacks.ts, in the JSON shape
blender_readback.py dumps; each test alters a copy and runs the checker as CI
does (a subprocess, with --self-test) or calls check() on one row.
"""
import copy
import importlib.util
import json
import os
import shutil
import stat
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
CHECKER = HERE / "check_blender.py"
FIXTURES = HERE / "fixtures" / "blender"
NAMES = (
    "blender4-scene-glb", "blender4-collision-glb", "blender4-layout-dxf",
    "blender5-scene-glb", "blender5-collision-glb", "blender5-previs-usd",
)

spec = importlib.util.spec_from_file_location("check_blender", CHECKER)
checker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(checker)


def load(case: str, name: str) -> dict:
    return json.loads((FIXTURES / case / f"{name}.json").read_text(encoding="utf-8"))


def reference() -> dict:
    return {name: load("reference", name) for name in NAMES}


SCENE = load("reference", "scene-snapshot")


def run(readbacks, scene=SCENE, raw=None):
    """The checker as run.sh calls it. readbacks: name -> dump, or a list of dumps."""
    items = list(readbacks.items()) if isinstance(readbacks, dict) else [(f"rb{i}", rb) for i, rb in enumerate(readbacks)]
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        (root / "scene.json").write_text(json.dumps(scene), encoding="utf-8")
        paths = []
        for name, rb in items:
            paths.append(root / f"{name}.json")
            paths[-1].write_text(json.dumps(rb), encoding="utf-8")
        for name, text in (raw or {}).items():
            paths.append(root / f"{name}.json")
            paths[-1].write_text(text, encoding="utf-8")
        done = subprocess.run(
            [sys.executable, "-I", str(CHECKER), "--self-test", str(root / "scene.json"), str(root / "record.json"), *map(str, paths)],
            capture_output=True, text=True,
        )
        record = json.loads((root / "record.json").read_text(encoding="utf-8")) if (root / "record.json").exists() else None
    return done.returncode, done.stdout + done.stderr, record


def fixture_mesh_id(rb: dict, mesh: dict):
    key = "objectId" if rb["source"] == "collision.glb" else "id"
    return mesh["properties"].get(key)


def mesh(rb: dict, object_id: str) -> dict:
    return next(o for o in rb["objects"] if o["type"] == "MESH" and fixture_mesh_id(rb, o) == object_id)


def failures(output: str) -> list[str]:
    return [line.split("FAIL", 1)[1].strip() for line in output.splitlines() if "FAIL" in line]


def reverse_ramp(rb: dict, scene: dict, object_id: str) -> None:
    """Mirror a collider through its centre along its local Z: the slope then rises the other way."""
    o = next(o for o in scene["objects"] if o["id"] == object_id)
    m = checker.rot(o["rotation"]["x"], o["rotation"]["y"], o["rotation"]["z"])
    ax, ay, az = m[0][2], m[1][2], m[2][2]  # local +Z in the scene's frame
    axis = (ax, -az, ay)  # ... and in Blender's
    c = (o["position"]["x"], -o["position"]["z"], o["position"]["y"])
    target = mesh(rb, object_id)
    out = []
    for v in target["vertices"]:
        d = sum((v[i] - c[i]) * axis[i] for i in range(3))
        out.append([round(v[i] - 2 * d * axis[i], 6) for i in range(3)])
    target["vertices"] = sorted(out)


def shift(rb: dict, object_id: str, metres: float) -> None:
    target = mesh(rb, object_id)
    target["vertices"] = [[round(v[0] + metres, 6), v[1], v[2]] for v in target["vertices"]]


# The altered inputs of #481 and #482. Each returns the readbacks of a run.
def missing_import():
    rbs = reference()
    del rbs["blender4-layout-dxf"]
    return rbs


def duplicate_import():
    rbs = reference()
    rbs["blender5-scene-glb-again"] = copy.deepcopy(rbs["blender5-scene-glb"])
    return rbs


def missing_collider():
    rbs = reference()
    rb = rbs["blender5-collision-glb"]
    rb["objects"] = [o for o in rb["objects"] if fixture_mesh_id(rb, o) != "deck"]
    return rbs


def duplicate_visible_id():
    # All nine ids still arrive; one is on two meshes, the first of them a metre off.
    # A lookup built without counting keeps only the last mesh and never sees the first.
    rbs = reference()
    rb = rbs["blender5-scene-glb"]
    rb["objects"].append(copy.deepcopy(mesh(rb, "deck")))
    shift(rb, "deck", 1.0)
    return rbs


def reversed_ramp():
    rbs = reference()
    reverse_ramp(rbs["blender5-collision-glb"], SCENE, "wedge")
    return rbs


def shifted_10mm():
    rbs = reference()
    shift(rbs["blender5-scene-glb"], "deck", 0.01)
    return rbs


# name -> (build, the message that names this fault, every other message the run prints)
ALTERED = {
    "missing import": (missing_import, "missing import: Blender 4.0.2 dxf layout.dxf has no readback", []),
    "duplicate import": (duplicate_import, "duplicate import: Blender 5.3.1 gltf scene.glb has 2 readbacks", []),
    "missing collider": (missing_collider, "missing collider: deck has no mesh in collision.glb",
                         ["mesh count: collision.glb has 4 collision meshes, expected 5"]),
    "duplicate visible id": (duplicate_visible_id, "duplicate visible id: deck is on 2 meshes in scene.glb",
                             ["mesh count: scene.glb has 10 visible meshes, expected 9"]),
    "reversed ramp": (reversed_ramp, "reversed ramp: wedge rises along local -Z, the scene's ramp rises along local +Z", []),
    "10 mm shift": (shifted_10mm, "geometry mismatch: deck in scene.glb is 0.010000 m from the scene (tolerance 0.001 m)", []),
}


class Original(unittest.TestCase):
    def test_six_original_records_pass(self):
        code, output, record = run(reference())
        self.assertEqual(code, 0, output)
        self.assertEqual(failures(output), [])
        self.assertEqual(record["result"], "passed")
        self.assertEqual(record["imports"]["problems"], [])
        self.assertEqual(len(record["imports"]["expected"]), 6)
        self.assertEqual(len(record["rows"]), 6)
        self.assertEqual({r["geometry"] for r in record["rows"]}, {"ok"})
        checks = {(r["version"], r["file"]): len(r["geometryChecks"]) for r in record["rows"]}
        for version in ("4.0.2", "5.3.1"):
            self.assertEqual(checks[(version, "scene.glb")], 9)
            self.assertEqual(checks[(version, "collision.glb")], 5)

    def test_builtin_negative_controls_still_rejected(self):
        code, output, record = run(reference())
        self.assertEqual(code, 0, output)
        self.assertEqual(record["negativeControls"], {"euler-xyz": True, "centimetres": True, "y-up": True})
        for control in ("euler-xyz", "centimetres", "y-up"):
            self.assertIn(f"negative control {control}: rejected by every row", output)

    def test_controls_are_not_vacuously_rejected(self):
        code, output, record = run({})
        self.assertEqual(code, 1, output)
        self.assertEqual(record["negativeControls"], {"euler-xyz": False, "centimetres": False, "y-up": False})

    def test_record_from_synthetic_readbacks_says_so(self):
        _, _, record = run(reference())
        for row in record["rows"]:
            self.assertIn("not a Blender run", row["synthetic"])
        rb = load("reference", "blender5-scene-glb")
        del rb["synthetic"]
        self.assertNotIn("synthetic", checker.check(SCENE, rb))


class AlteredInputs(unittest.TestCase):
    def test_each_altered_input_fails_with_its_own_message(self):
        printed = {}
        for name, (build, message, others) in ALTERED.items():
            with self.subTest(name):
                code, output, record = run(build())
                self.assertEqual(code, 1, output)
                self.assertEqual(record["result"], "failed")
                printed[name] = failures(output)
                self.assertEqual(sorted(printed[name]), sorted([message] + others))
        # Its own message: the kind that names one fault is printed for no other fault.
        kinds = {name: message.split(":")[0] for name, (_, message, _) in ALTERED.items()}
        self.assertEqual(len(set(kinds.values())), 6)
        for name, kind in kinds.items():
            for other, lines in printed.items():
                if other != name:
                    self.assertEqual([line for line in lines if line.startswith(kind + ":")], [], f"{kind} printed for {other}")


class Inventory(unittest.TestCase):
    def test_list_is_fixed_and_unique(self):
        self.assertEqual(len(checker.EXPECTED_IMPORTS), 6)
        self.assertEqual(len(set(checker.EXPECTED_IMPORTS)), 6)
        self.assertEqual(checker.inventory([])["problems"], [f"missing import: {checker.label(k)} has no readback" for k in checker.EXPECTED_IMPORTS])

    def test_list_matches_the_imports_run_sh_makes(self):
        formats = {"scene.glb": "gltf", "collision.glb": "gltf", "layout.dxf": "dxf", "scene.usda": "usd"}
        made = []
        for line in (HERE / "run.sh").read_text(encoding="utf-8").splitlines():
            parts = line.split()
            if len(parts) == 4 and parts[0] in ("b4", "b5"):
                file = parts[2].split("/")[-1]
                self.assertEqual(parts[1], formats[file])
                made.append(("Blender", {"b4": "4.0.2", "b5": "5.3.1"}[parts[0]], file, parts[1]))
        self.assertEqual(sorted(made), sorted(checker.EXPECTED_IMPORTS))

    def test_each_missing_import_is_named_and_the_rest_is_kept(self):
        for name in NAMES:
            with self.subTest(name):
                rbs = reference()
                gone = rbs.pop(name)
                code, output, record = run(rbs)
                self.assertEqual(code, 1, output)
                key = (gone["tool"], gone["version"], gone["source"], gone["importer"]["format"])
                self.assertEqual(failures(output), [f"missing import: {checker.label(key)} has no readback"])
                # Partial diagnostics: the five rows that arrived are in the record, checked.
                self.assertEqual(len(record["rows"]), 5)
                self.assertEqual({r["geometry"] for r in record["rows"]}, {"ok"})
                self.assertEqual(record["imports"]["received"], 5)

    def test_duplicate_does_not_stand_in_for_a_missing_import(self):
        rbs = reference()
        rbs["blender4-layout-dxf"] = copy.deepcopy(rbs["blender4-scene-glb"])  # six files, five imports
        code, output, _ = run(rbs)
        self.assertEqual(code, 1, output)
        self.assertEqual(failures(output), [
            "missing import: Blender 4.0.2 dxf layout.dxf has no readback",
            "duplicate import: Blender 4.0.2 gltf scene.glb has 2 readbacks",
        ])

    def test_unlisted_tool_version_fails(self):
        rbs = reference()
        rbs["blender4-layout-dxf"]["version"] = "4.9.9"
        code, output, _ = run(rbs)
        self.assertEqual(code, 1, output)
        self.assertEqual(failures(output), [
            "missing import: Blender 4.0.2 dxf layout.dxf has no readback",
            "unexpected import: Blender 4.9.9 dxf layout.dxf is not in the expected list",
        ])

    def test_half_written_readback_is_reported_and_the_record_kept(self):
        rbs = reference()
        del rbs["blender5-previs-usd"]
        code, output, record = run(rbs, raw={"blender5-previs-usd": '{"tool": "Blender", "objects": ['})
        self.assertEqual(code, 1, output)
        self.assertEqual(failures(output), [
            "missing import: Blender 5.3.1 usd scene.usda has no readback",
            "unreadable readback: blender5-previs-usd.json (JSONDecodeError)",
        ])
        self.assertEqual(len(record["rows"]), 5)

    def test_structurally_incomplete_readback_is_a_failed_row_not_a_crash(self):
        # Valid JSON that lacks what the check reads: the record is still written, with all six rows.
        def no_name(rb): del rb["objects"][0]["name"]
        def no_build(rb): del rb["build"]
        def no_vertices(rb): del mesh(rb, "deck")["vertices"]
        for alter, error in ((no_name, "KeyError: 'name'"), (no_build, "KeyError: 'build'"),
                             (no_vertices, "KeyError: 'vertices'")):
            with self.subTest(alter.__name__):
                rbs = reference()
                alter(rbs["blender5-scene-glb"])
                code, output, record = run(rbs)
                self.assertEqual(code, 1, output)
                self.assertNotIn("Traceback", output)
                self.assertIsNotNone(record, output)
                self.assertEqual(failures(output), [f"malformed readback: blender5-scene-glb.json could not be checked ({error})"])
                self.assertEqual(record["imports"]["problems"], [])  # it did arrive, once
                self.assertEqual(len(record["rows"]), 6)
                self.assertEqual(sorted(r["geometry"] for r in record["rows"]), ["mismatch"] + ["ok"] * 5)
                bad = next(r for r in record["rows"] if r["geometry"] == "mismatch")
                self.assertEqual((bad["version"], bad["file"], bad["geometryChecks"]), ("5.3.1", "scene.glb", []))

    def test_readback_with_invalid_mesh_id_preserves_file_diagnostics(self):
        rbs = reference()
        mesh(rbs["blender5-scene-glb"], "deck")["properties"]["id"] = ["deck"]
        code, output, record = run(rbs)
        self.assertEqual(code, 1, output)
        self.assertEqual(failures(output), [
            "no id: 1 of the visible meshes in scene.glb lack a valid id property",
            "missing visible mesh: deck has no mesh in scene.glb",
        ])
        self.assertEqual(record["imports"]["problems"], [])
        row = next(r for r in record["rows"] if r["geometry"] == "mismatch")
        self.assertEqual(len(row["geometryChecks"]), 9)
        self.assertIn({"object": "deck", "maxError_m": None, "ok": False}, row["geometryChecks"])

    def test_readback_with_a_non_text_key_is_unreadable_and_the_record_kept(self):
        rbs = reference()
        rbs["blender5-previs-usd"]["version"] = ["5.3.1"]
        code, output, record = run(rbs)
        self.assertEqual(code, 1, output)
        self.assertNotIn("Traceback", output)
        self.assertEqual(failures(output), [
            "missing import: Blender 5.3.1 usd scene.usda has no readback",
            "unreadable readback: blender5-previs-usd.json (TypeError)",
        ])
        self.assertEqual(len(record["rows"]), 5)

    def test_scene_without_pinned_counts_fails(self):
        # Under another id the counts would follow the scene document alone: a thinner scene
        # and equally thinner GLB readbacks would agree with each other.
        scene = copy.deepcopy(SCENE)
        scene["id"] = "another-scene"
        next(o for o in scene["objects"] if o["id"] == "deck")["visible"] = False
        rbs = reference()
        for name, rb in rbs.items():
            if name.endswith("-glb"):
                rb["objects"] = [o for o in rb["objects"] if fixture_mesh_id(rb, o) != "deck"]
        code, output, record = run(rbs, scene=scene)
        self.assertEqual(code, 1, output)
        self.assertIn("unpinned scene: another-scene has no pinned mesh counts; this run checks validation-reference", failures(output))
        self.assertEqual([p for p in failures(output) if "deck" in p and "glb" in p], [])  # nothing else names the thinner GLBs
        self.assertEqual(record["result"], "failed")
        # The same thinner files under the reference id are caught by the pin.
        scene["id"] = SCENE["id"]
        code, output, _ = run(rbs, scene=scene)
        self.assertEqual(code, 1, output)
        self.assertIn("expectation drift: the reference scene gives 8 visible meshes for scene.glb, pinned at 9", failures(output))
        self.assertIn("expectation drift: the reference scene gives 4 collision meshes for collision.glb, pinned at 5", failures(output))

    def test_no_readbacks_still_writes_the_record(self):
        code, output, record = run({})
        self.assertEqual(code, 1, output)
        self.assertEqual(record["rows"], [])
        self.assertEqual(len(record["imports"]["problems"]), 6)


class Meshes(unittest.TestCase):
    def problems(self, rb, scene=SCENE):
        row = checker.check(scene, rb)
        self.assertEqual(row["geometry"], "mismatch" if row["problems"] else "ok")
        return row["problems"]

    def test_reference_counts_are_nine_and_five(self):
        self.assertEqual(len(checker.drawn(SCENE)), 9)
        self.assertEqual([o["id"] for o in checker.solid(SCENE)], ["deck", "flat", "chair", "chair-copy", "wedge"])
        for name in ("blender4-scene-glb", "blender4-collision-glb", "blender5-scene-glb", "blender5-collision-glb"):
            self.assertEqual(self.problems(load("reference", name)), [])

    def test_each_missing_collider_is_named(self):
        for object_id in ("deck", "flat", "chair", "chair-copy", "wedge"):
            with self.subTest(object_id):
                rb = load("reference", "blender4-collision-glb")
                rb["objects"] = [o for o in rb["objects"] if fixture_mesh_id(rb, o) != object_id]
                self.assertEqual(self.problems(rb), [
                    "mesh count: collision.glb has 4 collision meshes, expected 5",
                    f"missing collider: {object_id} has no mesh in collision.glb",
                ])

    def test_missing_visible_mesh_is_named(self):
        rb = load("reference", "blender5-scene-glb")
        rb["objects"] = [o for o in rb["objects"] if fixture_mesh_id(rb, o) != "cam"]
        self.assertEqual(self.problems(rb), [
            "mesh count: scene.glb has 8 visible meshes, expected 9",
            "missing visible mesh: cam has no mesh in scene.glb",
        ])

    def test_id_from_the_other_glb_does_not_replace_the_expected_property(self):
        for name, required, other in (
            ("blender5-scene-glb", "id", "objectId"),
            ("blender5-collision-glb", "objectId", "id"),
        ):
            with self.subTest(name):
                rb = load("reference", name)
                properties = mesh(rb, "deck")["properties"]
                properties[other] = properties.pop(required)
                self.assertTrue(any("no id:" in problem for problem in self.problems(rb)))

    def test_conflicting_ids_are_named(self):
        rb = load("reference", "blender5-scene-glb")
        mesh(rb, "deck")["properties"]["objectId"] = "flat"
        self.assertTrue(any("conflicting ids:" in problem for problem in self.problems(rb)))

    def test_face_loss_is_detected_when_all_vertices_survive(self):
        for name, target, faces in (
            ("blender5-scene-glb", "deck", 12),
            ("blender5-collision-glb", "deck", 12),
            ("blender5-collision-glb", "wedge", 8),
        ):
            with self.subTest(import_name=name, mesh_id=target):
                rb = load("reference", name)
                mesh(rb, target)["faces"] = faces - 1
                self.assertTrue(any("face count:" in problem for problem in self.problems(rb)))

    def test_repeated_id_with_all_nine_ids_present_fails(self):
        # Ten meshes: every expected id is there, one of them twice.
        rb = load("reference", "blender5-scene-glb")
        rb["objects"].append(copy.deepcopy(mesh(rb, "deck")))
        self.assertEqual(self.problems(rb), [
            "mesh count: scene.glb has 10 visible meshes, expected 9",
            "duplicate visible id: deck is on 2 meshes in scene.glb",
        ])

    def test_repeated_id_replacing_another_names_both(self):
        rb = load("reference", "blender5-scene-glb")
        mesh(rb, "chair-copy")["properties"]["id"] = "chair"
        self.assertEqual(self.problems(rb), [
            "duplicate visible id: chair is on 2 meshes in scene.glb",
            "missing visible mesh: chair-copy has no mesh in scene.glb",
        ])

    def test_unexpected_and_unnamed_meshes_fail(self):
        rb = load("reference", "blender5-collision-glb")
        extra = copy.deepcopy(mesh(rb, "deck"))
        extra["properties"]["objectId"] = "lx1"  # a bar has no collider
        rb["objects"].append(extra)
        self.assertEqual(self.problems(rb), [
            "mesh count: collision.glb has 6 collision meshes, expected 5",
            "unexpected collider: lx1 is not expected in collision.glb",
        ])
        rb = load("reference", "blender5-scene-glb")
        del mesh(rb, "flat")["properties"]["id"]
        self.assertEqual(self.problems(rb), [
            "no id: 1 of the visible meshes in scene.glb lack a valid id property",
            "missing visible mesh: flat has no mesh in scene.glb",
        ])

    def test_reference_expectation_is_pinned(self):
        # A scene document that asks for fewer colliders cannot make a thinner file pass.
        scene = copy.deepcopy(SCENE)
        next(o for o in scene["objects"] if o["id"] == "deck")["kind"] = "figure"
        rb = load("reference", "blender5-collision-glb")
        rb["objects"] = [o for o in rb["objects"] if fixture_mesh_id(rb, o) != "deck"]
        self.assertEqual(self.problems(rb, scene), [
            "expectation drift: the reference scene gives 4 collision meshes for collision.glb, pinned at 5",
        ])

    def test_usd_layout_names_are_counted(self):
        rb = load("reference", "blender5-previs-usd")
        self.assertEqual(self.problems(rb), [])
        twin = copy.deepcopy(next(o for o in rb["objects"] if o["type"] == "MESH" and o["name"] == "deck"))
        twin["name"] = "deck.001"
        rb["objects"].append(twin)
        self.assertEqual(self.problems(rb), ["duplicate layout prim: deck is on 2 meshes in scene.usda"])
        rb = load("reference", "blender5-previs-usd")
        rb["objects"] = [o for o in rb["objects"] if o["name"] != "flat"]
        self.assertEqual(self.problems(rb), ["missing layout object: flat has no mesh, light or camera in scene.usda"])

    def test_usd_extra_layout_mesh_fails(self):
        rb = load("reference", "blender5-previs-usd")
        extra = copy.deepcopy(next(o for o in rb["objects"] if o["type"] == "MESH" and o["name"] == "deck"))
        extra["name"] = "junk"
        rb["objects"].append(extra)
        self.assertEqual(self.problems(rb), ["unexpected layout mesh: junk is not a drawn object in scene.usda"])
        # A mesh outside the Layout scope is not a layout mesh.
        extra["parent"] = "Assets"
        self.assertEqual(self.problems(rb), [])

    def test_dxf_layers_are_counted(self):
        # Two EXACT meshes, the first a metre off: a last-wins lookup measures only the second.
        rb = load("reference", "blender4-layout-dxf")
        exact = next(o for o in rb["objects"] if o["name"] == "EXACT_mesh")
        twin = copy.deepcopy(exact)
        twin["name"] = "EXACT_mesh.001"
        exact["vertices"] = [[v[0] + 1.0, v[1], v[2]] for v in exact["vertices"]]
        rb["objects"].append(twin)
        row = checker.check(SCENE, rb)
        self.assertEqual(row["problems"], ["duplicate layer: EXACT is on 2 meshes in layout.dxf"])
        self.assertEqual(row["geometry"], "mismatch")
        json.dumps(row, allow_nan=False)
        # Two identical copies fail as well: the count, not the geometry, decides.
        rb = load("reference", "blender4-layout-dxf")
        twin = copy.deepcopy(next(o for o in rb["objects"] if o["name"] == "EXACT_mesh"))
        twin["name"] = "EXACT_mesh.001"
        rb["objects"].append(twin)
        self.assertEqual(self.problems(rb), ["duplicate layer: EXACT is on 2 meshes in layout.dxf"])

    def test_dxf_extra_layer_fails(self):
        rb = load("reference", "blender4-layout-dxf")
        junk = copy.deepcopy(rb["objects"][0])
        junk["name"] = "JUNK_mesh"
        rb["objects"].append(junk)
        self.assertEqual(self.problems(rb), ["unexpected layer: JUNK is not expected in layout.dxf"])

    def test_non_solid_kinds_are_those_of_the_collision_lens(self):
        # NON_SOLID mirrors shared/lens/games/collision.ts; read the set from its source.
        import re
        source = (HERE.parent.parent / "shared" / "lens" / "games" / "collision.ts").read_text(encoding="utf-8")
        body = re.search(r"const nonSolid = new Set\(\[(.*?)\]\)", source, re.S)
        self.assertIsNotNone(body)
        kinds = re.findall(r'"([a-z_]+)"', body.group(1))
        self.assertEqual(len(kinds), 10)
        self.assertEqual(checker.NON_SOLID, frozenset(kinds))
        self.assertIn("!nonSolid.has(o.kind)", source)

    def test_dxf_layer_problems_are_named(self):
        rb = load("reference", "blender4-layout-dxf")
        self.assertEqual(self.problems(rb), [])
        rb["objects"] = [o for o in rb["objects"] if not o["name"].startswith("VISUAL_ONLY")]
        self.assertEqual(self.problems(rb), ["missing layer: VISUAL_ONLY has no mesh in layout.dxf"])
        json.dumps(checker.check(SCENE, rb), allow_nan=False)  # the record stays valid JSON


class Ramp(unittest.TestCase):
    ROTATED = load("rotated-ramp", "scene-snapshot")

    def problems(self, rb, scene):
        return checker.check(scene, rb)["problems"]

    def test_wedge_is_the_writers_six_corners(self):
        # worker/services/export/collision.ts, W: the two corners at full height on local -Z are absent.
        self.assertEqual(len(checker.WEDGE), 6)
        self.assertEqual(set(checker.BOX) - set(checker.WEDGE), {(-0.5, 0.5, -0.5), (0.5, 0.5, -0.5)})
        # The reference ramp, unrotated: 2 wide, 2 high, 3 deep at (-5, 1, 3). In Blender (x, -z, y)
        # the low edge is at y = -1.5 (local -Z) and the top edge at y = -4.5, z = 2.
        ramp = next(o for o in SCENE["objects"] if o["id"] == "wedge")
        got = sorted(tuple(round(c, 6) for c in p) for p in checker.wedge_corners(ramp))
        self.assertEqual(got, [(-6, -4.5, 0), (-6, -4.5, 2), (-6, -1.5, 0), (-4, -4.5, 0), (-4, -4.5, 2), (-4, -1.5, 0)])

    def test_reversed_ramp_fails_in_both_versions(self):
        for name in ("blender4-collision-glb", "blender5-collision-glb"):
            with self.subTest(name):
                rb = load("reference", name)
                self.assertEqual(self.problems(rb, SCENE), [])
                reverse_ramp(rb, SCENE, "wedge")
                self.assertEqual(self.problems(rb, SCENE), [ALTERED["reversed ramp"][1]])

    def test_rotated_ramp_passes(self):
        ramp = next(o for o in self.ROTATED["objects"] if o["id"] == "ramp")
        self.assertTrue(all(ramp["rotation"][k] != 0 for k in "xyz"))
        row = checker.check(self.ROTATED, load("rotated-ramp", "blender5-collision-glb"))
        self.assertEqual(row["problems"], [])
        self.assertEqual(row["geometry"], "ok")
        self.assertEqual([g["object"] for g in row["geometryChecks"]], ["slab", "ramp"])

    def test_rotated_ramp_reversed_fails(self):
        rb = load("rotated-ramp", "blender5-collision-glb")
        reverse_ramp(rb, self.ROTATED, "ramp")
        self.assertEqual(self.problems(rb, self.ROTATED), ["reversed ramp: ramp rises along local -Z, the scene's ramp rises along local +Z"])

    def test_rotated_ramp_needs_its_rotation(self):
        # The same vertices against the ramp left unrotated: the expectation must be turned into world space.
        scene = copy.deepcopy(self.ROTATED)
        next(o for o in scene["objects"] if o["id"] == "ramp")["rotation"] = {"x": 0, "y": 0, "z": 0}
        problems = self.problems(load("rotated-ramp", "blender5-collision-glb"), scene)
        self.assertEqual(len(problems), 1)
        self.assertTrue(problems[0].startswith("geometry mismatch: ramp in collision.glb is "), problems)

    def test_ramp_shifted_10mm_is_a_geometry_mismatch_not_a_reversal(self):
        rb = load("reference", "blender5-collision-glb")
        shift(rb, "wedge", 0.01)
        self.assertEqual(self.problems(rb, SCENE), ["geometry mismatch: wedge in collision.glb is 0.010000 m from the scene (tolerance 0.001 m)"])

    def test_ramp_arriving_as_a_box_fails(self):
        rb = load("reference", "blender5-collision-glb")
        ramp = next(o for o in SCENE["objects"] if o["id"] == "wedge")
        mesh(rb, "wedge")["vertices"] = sorted([round(c, 6) for c in p] for p in checker.corners(ramp))
        self.assertEqual(self.problems(rb, SCENE), ["ramp shape: wedge has 8 vertices, a wedge has 6"])

    def test_five_of_six_corners_fail(self):
        rb = load("reference", "blender5-collision-glb")
        mesh(rb, "wedge")["vertices"].pop()
        self.assertEqual(self.problems(rb, SCENE), ["ramp shape: wedge has 5 vertices, a wedge has 6"])


class RunScript(unittest.TestCase):
    """run.sh with stand-ins for `blender` and bpy's `python`: a failed import must not lose the rest."""

    def run_sh(self, fail: str, stale: dict | None = None):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            for name, text in (stale or {}).items():  # left by an earlier run in the same out dir
                (root / "out").mkdir(exist_ok=True)
                (root / "out" / name).write_text(text, encoding="utf-8")
            (root / "fixtures" / "contracts").mkdir(parents=True)
            shutil.copy(FIXTURES / "reference" / "scene-snapshot.json", root / "fixtures" / "contracts" / "scene-snapshot.json")
            bin_dir = root / "bin"
            bin_dir.mkdir()
            # Either stand-in "imports" by copying the synthetic readback named by the output path.
            stub = (
                "#!/usr/bin/env bash\n"
                'out="${@: -1}"; name=$(basename "$out" .json)\n'
                'if [ "$name" = "$FAIL_IMPORT" ]; then echo "stub: importer failed for $name" >&2; exit 1; fi\n'
                'cp "$SYNTHETIC/$name.json" "$out"\n'
            )
            (bin_dir / "blender").write_text(stub)
            (bin_dir / "python").write_text(
                "#!/usr/bin/env bash\n"
                'case "$1" in *blender_readback.py) exec "$STUB_BLENDER" "$@";; esac\n'
                'exec "$REAL_PYTHON" -I "$@"\n'
            )
            for f in ("blender", "python"):
                (bin_dir / f).chmod((bin_dir / f).stat().st_mode | stat.S_IXUSR)
            env = dict(os.environ, PATH=f"{bin_dir}{os.pathsep}{os.environ['PATH']}", FAIL_IMPORT=fail,
                       SYNTHETIC=str(FIXTURES / "reference"), REAL_PYTHON=sys.executable, STUB_BLENDER=str(bin_dir / "blender"))
            done = subprocess.run(["bash", str(HERE / "run.sh"), str(root / "fixtures"), str(root / "out")], capture_output=True, text=True, env=env)
            kept = sorted(p.name for p in (root / "out").glob("*.json"))
            record = json.loads((root / "out" / "record.json").read_text(encoding="utf-8")) if "record.json" in kept else None
        return done.returncode, done.stdout + done.stderr, kept, record

    def test_all_imports_pass(self):
        code, output, kept, record = self.run_sh("")
        self.assertEqual(code, 0, output)
        self.assertEqual(kept, sorted([f"{n}.json" for n in NAMES] + ["record.json"]))
        self.assertEqual(record["result"], "passed")

    def test_failed_import_keeps_partial_diagnostics(self):
        for name, missing in (
            ("blender4-layout-dxf", "missing import: Blender 4.0.2 dxf layout.dxf has no readback"),
            ("blender5-scene-glb", "missing import: Blender 5.3.1 gltf scene.glb has no readback"),
        ):
            with self.subTest(name):
                code, output, kept, record = self.run_sh(name)
                self.assertEqual(code, 1, output)
                self.assertEqual(kept, sorted([f"{n}.json" for n in NAMES if n != name] + ["record.json"]))
                self.assertEqual(record["imports"]["problems"], [missing])
                self.assertEqual(len(record["rows"]), 5)
                self.assertIn(f"FAIL  {missing}", output)

    def test_stale_readback_in_a_reused_out_dir_is_not_picked_up(self):
        name = "blender4-layout-dxf"
        old = (FIXTURES / "reference" / f"{name}.json").read_text(encoding="utf-8")
        missing = "missing import: Blender 4.0.2 dxf layout.dxf has no readback"
        code, output, kept, record = self.run_sh(name, stale={
            f"{name}.json": old, "blender5-old-import.json": old, "record.json": '{"result": "passed"}', "notes.txt": "kept",
        })
        self.assertEqual(code, 1, output)
        self.assertEqual(kept, sorted([f"{n}.json" for n in NAMES if n != name] + ["record.json"]))
        self.assertEqual(record["imports"]["problems"], [missing])
        self.assertEqual(record["result"], "failed")


if __name__ == "__main__":
    unittest.main()
