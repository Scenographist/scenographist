"""CPU test of the handler with the two model calls faked:
python3 -m unittest discover gpu/sam3d"""
import unittest

import numpy as np

from handler import dedupe, run

CUBE = np.array([[x, y, z] for x in (-0.5, 0.5) for y in (-0.5, 0.5) for z in (-0.5, 0.5)])


class HandlerTest(unittest.TestCase):
    def test_run_uploads_and_returns_contract(self):
        a = np.zeros((10, 10), bool); a[:5] = True
        b = np.zeros((10, 10), bool); b[6:] = True
        puts = []
        out = run(
            {"contract": 1, "image_url": "https://w/img", "upload_url": "https://w/up", "max_objects": 99, "seed": 3, "formats": ["glb", "ply"]},
            find=lambda image, n: [("chair", 0.9, a), ("chair", 0.8, b)],
            rebuild=lambda image, mask, seed: (b"glb", b"ply", CUBE, [1, 0, 0, 0], [0, 0, 2], [1, 1, 1]),
            put=lambda url, name, data: puts.append((url, name)),
            load=lambda url: "image",
        )
        self.assertEqual([o["id"] for o in out["objects"]], ["chair-1", "chair-2"])
        self.assertEqual(puts, [("https://w/up", "chair-1.glb"), ("https://w/up", "chair-1.ply"), ("https://w/up", "chair-2.glb"), ("https://w/up", "chair-2.ply")])
        self.assertEqual(out["objects"][0]["extent"], [1.0, 1.0, 1.0])
        self.assertEqual((out["version"], out["frame"]), (1, "opencv"))

    def test_rejects_other_contracts_and_empty_images(self):
        with self.assertRaises(ValueError):
            run({"contract": 2})
        with self.assertRaises(RuntimeError):
            run({"contract": 1, "image_url": "u", "upload_url": "u"}, find=lambda i, n: [], load=lambda u: "image")

    def test_dedupe_drops_overlapping_masks(self):
        m = np.ones((4, 4), bool)
        kept = dedupe([("chair", 0.6, m), ("stool", 0.9, m)], 5)
        self.assertEqual([k[0] for k in kept], ["stool"])


if __name__ == "__main__":
    unittest.main()
