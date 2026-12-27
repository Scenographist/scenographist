"""The re-import rules, the order they are carried out in, and the return file."""
import copy
import json
import math
import tempfile
import unittest
from pathlib import Path

import support
from scenographist_core import Refused, apply, frames, package, plan, returned, tags

VECTORS = json.loads((support.INTEGRATIONS / "unity/com.scenographist.importer/Tests/Editor/PlanVectors.json").read_text())


class Vectors(unittest.TestCase):
    def test_every_shared_case(self):
        full = lambda given: {k: {**VECTORS["content"], **v} for k, v in given.items()}
        self.assertGreater(len(VECTORS["cases"]), 25)
        for case in copy.deepcopy(VECTORS["cases"]):
            with self.subTest(case["name"]):
                ledger, source = case["ledger"], case["source"]
                for record in (ledger or {"objects": {}})["objects"].values():
                    record["was"] = {**VECTORS["content"], **record["was"]}
                made = plan.make_plan(ledger, source, source["digest"], full(case["take"]), case["now"])
                self.assertEqual(made, {"status": case["status"], "rows": case["rows"]})
                if case.get("refused"):
                    with self.assertRaises(Refused):
                        plan.settle(made, case["choices"], case["accept"])
                elif "settled" in case:
                    rows = plan.settle(made, case["choices"], case["accept"])
                    self.assertEqual([[k, r["action"], r["apply"]] for k, r in sorted(rows.items())], case["settled"])


class Imports(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder, self.editor = Path(folder.name), support.FakeEditor()

    def take(self, *args, **over):
        return package.read_take(support.write_zip(self.folder / "take.zip", support.take(*args, **over)))

    def run_import(self, take, **options):
        made = apply.plan_for(take, self.editor, self.editor.saved)
        apply.apply_plan(take, self.editor, self.editor.saved, made, **options)
        return {row["id"]: row["action"] for row in made["rows"]}

    def actions(self, take):
        return {row["id"]: row["action"] for row in apply.plan_for(take, self.editor, self.editor.saved)["rows"]}

    def test_importing_twice_makes_no_duplicates(self):
        one = self.take(b={"name": "Box a"})
        self.assertEqual(self.run_import(one), {"a": "add", "b": "add"})
        self.assertEqual([o["fields"]["name"] for o in self.editor.items], ["Box a", "Box a.001"])
        self.assertEqual({o["take"] for o in self.editor.items}, {one.digest})
        self.editor.calls.clear()
        self.assertEqual(self.run_import(one), {"a": "unchanged", "b": "unchanged"})
        self.assertEqual((len(self.editor.items), self.editor.calls), (2, []))

    def test_only_what_changed_is_touched(self):
        self.run_import(self.take(("a", "b", "c")))
        self.editor.calls.clear()
        self.run_import(self.take(("a", "b", "d"), 2, a={"position_m": {"x": 9, "y": 0, "z": 0}}))
        self.assertEqual(self.editor.calls, [("bring", ["d"]), ("update", "a", ("position_m",), False)])
        self.assertEqual([o["id"] for o in self.editor.items], ["a", "b", "c", "d"])  # c left the take and is still here.

    def test_removal_needs_a_yes_and_only_fits_what_left_the_take(self):
        self.run_import(self.take(("a", "b")))
        later = self.take(("a",), 2)
        with self.assertRaises(Refused):
            self.run_import(later, remove=["a"])
        self.run_import(later)
        self.assertEqual(self.actions(later)["b"], "removed_upstream")
        self.run_import(later, remove=["b"])
        self.assertEqual(self.actions(later), {"a": "unchanged"})

    def test_a_kept_edit_is_still_an_edit_next_time(self):
        self.run_import(self.take())
        self.editor.find("a")["fields"]["name"] = "Mine"
        for revision in (2, 3):
            take = self.take(revision=revision, a={"size_m": {"width": revision, "height": 1, "depth": 1}})
            self.assertEqual(self.run_import(take)["a"], "update")
            self.assertEqual((self.editor.find("a")["fields"]["name"], self.editor.find("a")["fields"]["size_m"]["width"]), ("Mine", revision))
        self.assertEqual(self.actions(take)["a"], "edited_locally")
        self.run_import(take, choices={"a": "theirs"})
        self.assertEqual((self.editor.find("a")["fields"]["name"], self.actions(take)["a"]), ("Box a", "unchanged"))

    def test_a_conflict_is_held_until_somebody_chooses(self):
        self.run_import(self.take())
        self.editor.find("a")["fields"]["name"] = "Mine"
        two = self.take(revision=2, a={"name": "Theirs"})
        for _ in range(2):
            self.assertEqual(self.run_import(two)["a"], "conflict")
            self.assertEqual((self.editor.find("a")["fields"]["name"], apply.held(self.editor.saved)), ("Mine", ["a"]))
        self.run_import(two, choices={"a": "mine"})
        self.assertEqual((self.actions(two)["a"], apply.held(self.editor.saved)), ("edited_locally", []))

    def test_nothing_is_touched_when_the_editor_brings_too_little(self):
        self.run_import(self.take())
        before, saved = copy.deepcopy(self.editor.items), self.editor.saved
        self.editor.brings = lambda ids: list(ids)[1:]
        with self.assertRaises(Refused):
            self.run_import(self.take(("a", "b", "c", "d"), 2, a={"name": "New"}))
        self.assertEqual((self.editor.items, self.editor.saved, self.editor.calls[-1]), (before, saved, ("discard", 1)))

    def test_a_list_that_is_out_of_date_is_refused(self):
        self.run_import(self.take())
        two = self.take(revision=2, a={"name": "New"})
        made = apply.plan_for(two, self.editor, self.editor.saved)
        self.editor.find("a")["fields"]["name"] = "Just now"
        with self.assertRaises(Refused):
            apply.apply_plan(two, self.editor, self.editor.saved, made)
        self.assertEqual(self.editor.find("a")["fields"]["name"], "Just now")

    def back(self):
        return returned.build_return(self.editor.saved, self.editor.observe())

    def test_the_return_file(self):
        take = self.take(("a", "b", "c", "d"))
        self.run_import(take)
        self.editor.find("a")["fields"].update(name="Mine", material={"id": None, "look": None}, size_m={"width": 9, "height": 9, "depth": 9})
        self.editor.find("b")["fields"].update(material={"id": {"local": "Chrome"}, "look": "other"}, position_m={"x": 1.0000001, "y": 0.45, "z": 0})
        self.editor.find("c")["fields"].update(dict.fromkeys(("position_m", "rotation_deg", "size_m"), "unreadable"))
        self.editor.remove("d")
        document, left_out = self.back()
        self.assertEqual({k: document[k] for k in ("format", "sentDigest", "mode", "frame")}, {
            "format": "scenographist.external-return/1", "sentDigest": take.digest, "mode": "editable", "frame": "metres-y-up-right-xyz"})
        rows = {r["occurrenceId"]: r["properties"] for r in document["objects"]}
        self.assertEqual(set(rows), {"a", "b"})
        self.assertEqual((rows["a"]["name"], rows["a"]["materialId"]), ("Mine", None))
        self.assertEqual(rows["b"]["position_m"], take.objects["b"]["position_m"])  # Rounding is not written back.
        self.assertNotIn("materialId", rows["b"])
        self.assertEqual([line.split(":")[0] for line in left_out], ["a", "b", "c", "d"])

    def test_no_return_while_a_choice_is_open_or_for_an_engine_pack(self):
        self.run_import(self.take(("a", "b")))
        self.editor.find("a")["fields"]["name"] = "Mine"
        two = self.take(("a",), 2, a={"name": "Theirs"})
        self.run_import(two)
        with self.assertRaisesRegex(Refused, "wait for a choice"):
            self.back()
        self.run_import(two, choices={"a": "mine"})
        document, _ = self.back()
        self.assertEqual([r["occurrenceId"] for r in document["objects"]], ["a"])  # b is not in this take.
        self.editor.saved["kind"] = "engine"
        with self.assertRaises(Refused):
            self.back()


class Tags(unittest.TestCase):
    def test_ids_that_differ_only_in_case_or_marks_stay_apart(self):
        ids = ["obj_a", "Obj_A", "a b", "a%20b", "caf\u00e9", "x=y", "\U0001f600"]
        written = [tags.write("id", i) for i in ids]
        self.assertEqual(len({w.lower() for w in written}), len(ids))
        self.assertEqual([tags.read("id", ["other", w.upper()]) for w in written], ids)
        self.assertIsNone(tags.read("id", written[:2]))
        self.assertIsNone(tags.read("id", ["scenographist.scene=x"]))


class Frames(unittest.TestCase):
    POSES = [{"position_m": {"x": 1.5, "y": 0.45, "z": -2}, "rotation_deg": {"x": x, "y": y, "z": z}, "size_m": {"width": 0.9, "height": 0.4, "depth": 1.2}}
             for x, y, z in ((0, 0, 0), (0, 30, 10), (10, 90, 30), (180, 45, -120), (0, 270, 0), (-35, 12, 170))]

    def test_there_and_back(self):
        for pose in self.POSES:
            unreal = frames.to_unreal(pose)
            for got in (frames.from_blender(frames.to_blender(pose)), frames.from_unreal(unreal["location"], unreal["rotation"], unreal["scale"])):
                for field, value in pose.items():
                    self.assertTrue(plan.same(field, got[field], value), (pose, field, got[field]))

    def test_a_corner_lands_where_the_axes_say(self):
        """The corner is placed twice: in the scene and then mapped, and mapped first and then placed."""
        for pose in self.POSES:
            corner, size, place = (0.5, -0.5, 0.25), pose["size_m"], pose["position_m"]
            turned = frames._apply(frames.rotation(pose["rotation_deg"]), [corner[0] * size["width"], corner[1] * size["height"], corner[2] * size["depth"]])
            x, y, z = (t + place[k] for t, k in zip(turned, "xyz"))
            m, local = frames.to_blender(pose), (corner[0], -corner[2], corner[1], 1)
            for got, want in zip([sum(m[i][j] * local[j] for j in range(4)) for i in range(3)], (x, -z, y)):
                self.assertAlmostEqual(got, want, 9)
            u, local = frames.to_unreal(pose), (100 * corner[0], 100 * corner[2], 100 * corner[1])
            moved = frames._apply(frames.from_quaternion(u["rotation"]), [a * b for a, b in zip(local, u["scale"])])
            for got, want in zip([a + b for a, b in zip(moved, u["location"])], (100 * x, 100 * z, 100 * y)):
                self.assertAlmostEqual(got, want, 7)

    def test_a_mirrored_or_sheared_matrix_has_no_pose(self):
        good = frames.to_blender(self.POSES[1])
        mirrored, sheared = copy.deepcopy(good), copy.deepcopy(good)
        for i in range(3):
            mirrored[i][0] *= -1
            sheared[i][0] += 0.3 * sheared[i][1]
        self.assertEqual((frames.from_blender(mirrored), frames.from_blender(sheared)), (None, None))
        self.assertIsNotNone(frames.from_blender(good))

    def test_a_model_is_fitted_as_studio_fits_it(self):
        """viewport.tsx: one scale, centred, resting on the base of the object's box."""
        got = frames.fit_in_box({"width": 2, "height": 4, "depth": 1}, [0, 0, 0], [1, 1, 0.25])
        self.assertEqual(got, {"position": [-0.5, -0.5, -0.25], "scale": [1, 0.5, 2]})
        # In metres: twice its own size, from x = -1 to 1 and from the base at y = -2 up to 0.
        with self.assertRaises(Refused):
            frames.fit_in_box({"width": 1, "height": 1, "depth": 1}, [0, 0, 0], [1, 0, 1])

    def test_a_collision_piece_is_kept_in_its_object(self):
        pose = {"position_m": {"x": 5, "y": 2, "z": 0}, "rotation_deg": {"x": 0, "y": 90, "z": 0}, "size_m": {"width": 4, "height": 2, "depth": 1}}
        turn = [0, math.sin(math.pi / 4), 0, math.cos(math.pi / 4)]
        # One metre along the wall's own width, which points to -Z after the turn.
        node = {"translation": [5, 2, -1], "rotation": turn, "scale": [2, 2, 1]}
        self.assertEqual(frames.piece_in_box(pose, node), {"position": [0.25, 0, 0], "scale": [0.5, 1, 1]})
        self.assertIsNone(frames.piece_in_box(pose, {**node, "rotation": [0, 0, 0, 1]}))


if __name__ == "__main__":
    unittest.main()
