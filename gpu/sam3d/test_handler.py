"""Deterministic CPU fixtures, NOT recorded GPU inference or quality evidence."""

import hashlib
import io
import json
from pathlib import Path
import struct
import unittest
from unittest.mock import patch

import numpy as np
from PIL import Image
import requests
import trimesh
import handler as host
from segment import segment

IMAGE = Image.new("RGB", (10, 10))
CUBE = np.array([[x, y, z] for x in (-0.5, 0.5) for y in (-0.5, 0.5) for z in (-0.5, 0.5)])
GLB = trimesh.creation.box().export(file_type="glb")
PLY = b"ply\nformat ascii 1.0\nelement vertex 1\nproperty float x\nproperty float y\nproperty float z\nend_header\n0 0 0\n"
INPUT = {
    "contract": 2,
    "image_url": "https://w/api/host-files/a.b",
    "upload_url": "https://w/api/host-files/c.d",
    "upload_expires_at": "2099-01-01T00:00:00Z",
    "max_objects": 12,
    "seed": 3,
    "formats": ["glb", "ply"],
}


def masks():
    a = np.zeros((10, 10), bool)
    a[:5] = True
    b = np.zeros((10, 10), bool)
    b[6:] = True
    return [("chair", 0.9, a), ("chair", 0.8, b)]


def fake_rebuild(image, mask, seed):
    return GLB, PLY, CUBE, [0, 1, 0, 0], [0, 0, 2], [1, 1, 1]


class Response:
    def __init__(self, status=200, chunks=(), payload=None):
        self.status_code = status
        self.chunks = chunks
        self.payload = payload

    def __enter__(self):
        return self

    def __exit__(self, *args):
        pass

    def iter_content(self, size):
        return iter(self.chunks)

    def json(self):
        return self.payload


class HandlerTest(unittest.TestCase):
    def run_fixture(self, **kwargs):
        return host.run(
            INPUT,
            find=lambda i, n: masks(),
            rebuild=fake_rebuild,
            put=lambda *args: None,
            load=lambda u: IMAGE,
            **kwargs
        )

    def test_per_object_uploads_and_recorded_cpu_contract(self):
        puts = []
        seen = []
        out = host.run(
            INPUT,
            find=lambda i, n: masks(),
            rebuild=lambda i, m, s: (seen.append((int(m.sum()), s)) or fake_rebuild(i, m, s)),
            put=lambda u, n, b: puts.append((n, b)),
            load=lambda u: IMAGE,
        )
        self.assertEqual(
            [n for n, b in puts], ["chair-1.glb", "chair-1.ply", "chair-2.glb", "chair-2.ply"]
        )
        self.assertEqual(seen, [(50, 3), (40, 3)])
        self.assertEqual(
            out,
            json.loads(
                Path(__file__).with_name("fixtures").joinpath("cpu-contract.json").read_text()
            ),
        )
        mesh = trimesh.load(io.BytesIO(puts[0][1]), file_type="glb", force="mesh")
        np.testing.assert_allclose(mesh.extents, [1, 1, 1])
        host.validate_file(puts[1][1], "ply")

    def test_contract_expiry_origin_seed_and_format_validation(self):
        for change in [
            {"contract": 3},
            {"max_objects": 99},
            {"max_objects": True},
            {"seed": -1},
            {"formats": ["obj"]},
            {"upload_expires_at": "2000-01-01T00:00:00Z"},
            {"upload_url": "https://other/api/host-files/a.b"},
            {"image_url": "http://169.254.169.254/api/host-files/a.b"},
            {"image_url": "https://u:p@w/api/host-files/a.b"},
        ]:
            with self.subTest(change=change), self.assertRaises(ValueError):
                host.run({**INPUT, **change})

    def test_masks_shape_binary_finite_scores_and_dedupe(self):
        m = np.ones((4, 4), bool)
        self.assertEqual(
            [o[0] for o in host.dedupe([("chair", 0.6, m), ("stool", 0.9, m)], 5)], ["stool"]
        )
        for entry in [
            ("x", 0.9, np.ones((3, 3), bool)),
            ("x", float("nan"), m),
            ("x", 0.9, m.astype(float)),
            ("x", 0.9, np.zeros((4, 4), bool)),
        ]:
            with self.assertRaises(ValueError):
                host.validate_masks([entry], (4, 4), 12)
        with self.assertRaises(RuntimeError):
            host.run(INPUT, find=lambda i, n: [], load=lambda u: IMAGE)

    def test_invalid_reconstruction_never_uploads(self):
        for bad in [b"not glb", GLB[:20], b""]:
            with self.subTest(bad=bad[:8]), self.assertRaises(ValueError):
                host.run(
                    INPUT,
                    find=lambda i, n: masks(),
                    load=lambda u: IMAGE,
                    rebuild=lambda *args: (bad, PLY, CUBE, [1, 0, 0, 0], [0, 0, 0], 1),
                    put=lambda *a: self.fail("invalid output uploaded"),
                )
        with self.assertRaises(ValueError):
            host.validate_file(b"ply\nnot a header", "ply")
        with self.assertRaises(ValueError):
            host.upload("u", "../a.glb", GLB)
        with patch.object(host, "MAX_FILE_BYTES", 1), self.assertRaises(ValueError):
            host.upload("u", "a.glb", GLB)

    def test_deadline_and_interrupted_upload_stop_following_objects(self):
        times = iter([0, 0, 0, 1300])
        with self.assertRaises(TimeoutError):
            self.run_fixture(clock=lambda: next(times))
        calls = []

        def interrupted(*args):
            calls.append(args[1])
            raise RuntimeError("interrupted")

        with self.assertRaises(RuntimeError):
            host.run(
                INPUT,
                find=lambda i, n: masks(),
                rebuild=fake_rebuild,
                load=lambda u: IMAGE,
                put=interrupted,
            )
        self.assertEqual(calls, ["chair-1.glb"])

    def test_download_malformed_large_redirect_and_no_url_leak(self):
        with patch.object(
            host.requests, "get", return_value=Response(chunks=[b"not image"])
        ), self.assertRaises(ValueError):
            host.fetch_image(INPUT["image_url"])
        with patch.object(
            host.requests, "get", return_value=Response(status=302)
        ), self.assertRaises(ValueError):
            host.fetch_image(INPUT["image_url"])
        with patch.object(host, "MAX_IMAGE_BYTES", 1), patch.object(
            host.requests, "get", return_value=Response(chunks=[b"xx"])
        ), self.assertRaises(ValueError):
            host.fetch_image(INPUT["image_url"])
        data = io.BytesIO()
        IMAGE.save(data, format="PNG")
        with patch.object(host.requests, "get", return_value=Response(chunks=[data.getvalue()])):
            self.assertEqual(host.fetch_image(INPUT["image_url"]).size, (10, 10))
        with patch.object(
            host.requests, "get", side_effect=requests.Timeout("secret-url")
        ), self.assertRaisesRegex(RuntimeError, "^Input download failed$"):
            host.fetch_image(INPUT["image_url"])

    def test_resume_requires_identical_checksum(self):
        digest = hashlib.sha256(GLB).hexdigest()
        for code, payload, ok in [
            (201, None, True),
            (409, {"sha256": digest}, True),
            (409, {"sha256": "other"}, False),
            (500, {}, False),
        ]:
            with patch.object(
                host.requests, "put", return_value=Response(code, payload=payload)
            ) as put:
                if ok:
                    host.upload(INPUT["upload_url"], "chair.glb", GLB)
                else:
                    with self.assertRaises(RuntimeError):
                        host.upload(INPUT["upload_url"], "chair.glb", GLB)
                self.assertEqual(put.call_args.kwargs["headers"]["X-Content-SHA256"], digest)
                self.assertFalse(put.call_args.kwargs["allow_redirects"])

    def test_pinned_processor_interface_resets_each_prompt(self):
        class Processor:
            def set_image(self, image):
                return {"image": image}

            def reset_all_prompts(self, state):
                state["reset"] = True

            def set_text_prompt(self, *, state, prompt):
                self_test.assertTrue(state.pop("reset"))
                return {"masks": [masks()[0][2][None]], "scores": [0.9]}

        self_test = self
        labels, scores, result = segment(IMAGE, Processor(), ["chair", "table"])
        self.assertEqual(labels, ["chair"])
        self.assertEqual(len(result), 1)

    def test_reconstruct_real_glb_export_and_optional_ply_interface(self):
        class GS:
            get_xyz = np.array([[0.1, 0.2, 0.3]])
            get_scaling = np.array([[0.1, 0.1, 0.1]])
            get_rotation = np.array([[1.0, 0, 0, 0]])
            mininum_kernel_size = 0.001

            def from_xyz(self, x):
                self.get_xyz = x

            def from_scaling(self, x):
                self.get_scaling = x

            def from_rotation(self, x):
                self.get_rotation = x

            def save_ply(self, path):
                np.testing.assert_allclose(self.get_xyz, [[0.2, 0.6, -0.4]])
                np.testing.assert_allclose(self.get_scaling, [[0.2, 0.2, 0.2]])
                np.testing.assert_allclose(
                    host.quat_matrix(self.get_rotation[0]), host.GLB_AXES.T, atol=1e-12
                )
                self_test.assertAlmostEqual(self.mininum_kernel_size, 0.002)
                Path(path).write_bytes(PLY)

        self_test = self
        mesh = trimesh.creation.box()
        mesh.visual.vertex_colors = np.tile([20, 80, 140, 255], (len(mesh.vertices), 1))
        out = {
            "glb": mesh,
            "gs": GS(),
            "rotation": np.array([[1.0, 0, 0, 0]]),
            "translation": np.array([[0.0, 0, 2.0]]),
            "scale": np.array([[2.0, 2, 2]]),
        }
        with patch.dict(host._models, {"sam3d": lambda image, mask, seed: out}, clear=True):
            glb, ply, vertices, q, t, s = host.reconstruct(IMAGE, masks()[0][2], 3)
        host.validate_file(glb, "glb")
        host.validate_file(ply(), "ply")
        loaded = trimesh.load(io.BytesIO(glb), file_type="glb", force="mesh")
        np.testing.assert_allclose(loaded.extents, [2, 2, 2])
        np.testing.assert_array_equal(
            loaded.visual.vertex_colors, np.tile([20, 80, 140, 255], (len(loaded.vertices), 1))
        )
        np.testing.assert_allclose(vertices.mean(0), [0, 0, 0])
        np.testing.assert_allclose(out["glb"].extents, [1, 1, 1])
        np.testing.assert_allclose(out["gs"].get_xyz, [[0.1, 0.2, 0.3]])


if __name__ == "__main__":
    unittest.main()
