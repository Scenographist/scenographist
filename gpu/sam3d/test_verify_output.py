"""#479: the output checker, on small shapes made here. None came from a model."""

import hashlib
import json
from pathlib import Path
import struct
import subprocess
import sys
import tempfile
import unittest

import trimesh

from verify_output import Refused, verify


def glb(points=((0, 0, 0), (1, 0, 0), (0, 2, 0)), order=(0, 1, 2), change=lambda doc: None):
    binary = b"".join(struct.pack("<3f", *p) for p in points) + b"".join(struct.pack("<I", i) for i in order)
    split = 12 * len(points)
    doc = {"asset": {"version": "2.0"}, "buffers": [{"byteLength": len(binary)}],
        "bufferViews": [{"buffer": 0, "byteOffset": 0, "byteLength": split}, {"buffer": 0, "byteOffset": split, "byteLength": len(binary) - split}],
        "accessors": [{"bufferView": 0, "componentType": 5126, "count": len(points), "type": "VEC3"}, {"bufferView": 1, "componentType": 5125, "count": len(order), "type": "SCALAR"}],
        "meshes": [{"primitives": [{"attributes": {"POSITION": 0}, "indices": 1}]}],
        "scene": 0, "scenes": [{"nodes": [0]}], "nodes": [{"mesh": 0}]}
    change(doc)
    text = json.dumps(doc).encode()
    text += b" " * (-len(text) % 4)
    body = struct.pack("<I4s", len(text), b"JSON") + text + struct.pack("<I4s", len(binary), b"BIN\0") + binary
    return b"glTF" + struct.pack("<II", 2, 12 + len(body)) + body


def check(data):
    return verify(data, hashlib.sha256(data).hexdigest())


class Output(unittest.TestCase):
    def refused(self, reason, data):
        with self.assertRaisesRegex(Refused, reason):
            check(data)

    def test_counts_a_file_written_by_another_program(self):
        found = check(trimesh.creation.box((1, 2, 3)).export(file_type="glb"))
        self.assertEqual((found["triangles"], [round(s, 5) for s in found["size"]]), (12, [1, 2, 3]))
        self.assertEqual(check(glb())["corners"], 3)

    def test_another_file_or_a_changed_byte_is_refused(self):
        data = glb()
        with self.assertRaisesRegex(Refused, "stored one"):
            verify(data[:-1] + b"\1", hashlib.sha256(data).hexdigest())

    def test_a_broken_container_is_refused(self):
        data = glb()
        for bad in [b"", data[:19], data[:-4], data + b"\0\0\0\0", b"GLTF" + data[4:], data[:4] + struct.pack("<I", 1) + data[8:], data[:12] + struct.pack("<I", 2**31) + data[16:]]:
            with self.assertRaises(Refused):
                check(bad)

    def test_corners_must_be_finite_and_exist(self):
        for x in (float("nan"), float("inf"), float("-inf")):
            self.refused("finite", glb(points=((x, 0, 0), (1, 0, 0), (0, 1, 0))))
        self.refused("does not exist", glb(order=(0, 1, 3)))
        self.refused("does not exist", glb(order=(0, 1)))
        self.refused("no extent", glb(points=((1, 1, 1),) * 3))

    def test_the_size_is_the_one_a_viewer_shows(self):
        size = lambda *nodes: [round(s, 5) for s in check(glb(change=lambda d: d.update(nodes=list(nodes))))["size"]]
        turn = [0, 0, 0.5**0.5, 0.5**0.5]  # A quarter turn about z.
        self.assertEqual(size({"mesh": 0}), [1, 2, 0])
        self.assertEqual(size({"mesh": 0, "scale": [3, 1, 1], "translation": [9, 9, 9]}), [3, 2, 0])
        self.assertEqual(size({"mesh": 0, "rotation": turn, "scale": [3, 1, 1]}), [2, 3, 0])
        self.assertEqual(size({"children": [1], "scale": [3, 1, 1]}, {"mesh": 0, "rotation": turn}), [6, 1, 0])
        self.assertEqual(size({"mesh": 0, "matrix": [0, 2, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 5, 5, 5, 1]}), [2, 2, 0])
        scene = trimesh.Scene()
        box = trimesh.creation.box((1, 2, 3))
        scene.add_geometry(box, transform=trimesh.transformations.rotation_matrix(0.7, (1, 2, 3), (4, 5, 6)))
        scene.add_geometry(box.copy(), transform=trimesh.transformations.scale_matrix(2.5))
        for got, want in zip(check(scene.export(file_type="glb"))["size"], scene.extents):
            self.assertAlmostEqual(got, want, 4)

    def test_the_scene_must_show_every_mesh_once_through_a_tree(self):
        self.refused("does not show", glb(change=lambda d: d.update(nodes=[{}])))
        self.refused("does not show", glb(change=lambda d: d.update(scenes=[{}])))
        for change in [
            lambda d: d.pop("scenes"), lambda d: d.update(scene=4), lambda d: d.update(nodes=[{"mesh": 3}]), lambda d: d.update(nodes=[{"mesh": 0, "children": [0]}]),
            lambda d: d.update(nodes=[{"mesh": 0, "children": 5}]), lambda d: d["nodes"][0].update(scale=[1, 1]), lambda d: d["nodes"][0].update(rotation=[0, 0, 0, 0]),
            lambda d: d["nodes"][0].update(matrix=[1] * 16), lambda d: d["nodes"][0].update(scale=[0, 0, 0]), lambda d: d.update(scenes=[{"nodes": 5}]),
        ]:
            with self.assertRaises(Refused):
                check(glb(change=change))

    def test_nothing_outside_the_file_is_accepted(self):
        self.refused("inside the file", glb(change=lambda d: d["buffers"][0].update(uri="https://example.test/a.bin")))
        self.refused("outside the file", glb(change=lambda d: d.update(images=[{"uri": "../secret.png"}])))
        self.refused("extension", glb(change=lambda d: d.update(extensionsRequired=["EXT_unknown"])))

    def test_a_description_cannot_point_past_its_data(self):
        changes = [
            lambda d: d["accessors"][0].update(count=10**6), lambda d: d["accessors"][0].update(count=0), lambda d: d["accessors"][0].update(count=True),
            lambda d: d["accessors"][0].update(byteOffset=-12), lambda d: d["accessors"][0].update(bufferView=-1), lambda d: d["accessors"][0].update(componentType=5130),
            lambda d: d["accessors"][0].update(sparse={}), lambda d: d["bufferViews"][0].update(byteLength=10**9), lambda d: d["bufferViews"][0].update(byteStride=0),
            lambda d: d["bufferViews"][0].update(buffer=1), lambda d: d.update(meshes=[]), lambda d: d.update(meshes=[None]), lambda d: d.update(accessors="x"),
            lambda d: d["meshes"][0]["primitives"][0].update(mode=1), lambda d: d["meshes"][0]["primitives"][0].update(attributes={}), lambda d: d["meshes"][0]["primitives"][0].update(indices=None),
        ]
        for i, change in enumerate(changes):
            with self.subTest(i), self.assertRaises(Refused):
                check(glb(change=change))

    def test_the_command_refuses_with_a_reason_and_exit_code(self):
        with tempfile.TemporaryDirectory() as folder:
            file, data = Path(folder) / "a.glb", glb()
            file.write_bytes(data)
            run = lambda digest: subprocess.run([sys.executable, str(Path(__file__).with_name("verify_output.py")), str(file), "--sha256", digest], capture_output=True, text=True)
            good, bad = run(hashlib.sha256(data).hexdigest()), run("0" * 64)
            self.assertEqual((good.returncode, json.loads(good.stdout)["state"]), (0, "well-formed"))
            self.assertEqual((bad.returncode, json.loads(bad.stdout)["state"]), (1, "refused"))


if __name__ == "__main__":
    unittest.main()
