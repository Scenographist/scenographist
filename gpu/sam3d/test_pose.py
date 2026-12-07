"""CPU tests for pose.py: python3 -m unittest discover gpu/sam3d"""
import math
import unittest

from pose import box_pose, contract_object, quat_matrix

CUBE = [[x, y, z] for x in (-0.5, 0.5) for y in (-0.5, 0.5) for z in (-0.5, 0.5)]


class PoseTest(unittest.TestCase):
    def test_identity_rotation(self):
        self.assertEqual(quat_matrix([1, 0, 0, 0]).round(6).tolist(), [[1, 0, 0], [0, 1, 0], [0, 0, 1]])

    def test_box_is_scaled_and_moved(self):
        centre, extent = box_pose(CUBE, [1, 0, 0, 0], [0.5, 0.75, 2], [0.5, 0.9, 0.5])
        self.assertEqual([round(c, 6) for c in centre], [0.5, 0.75, 2])
        self.assertEqual([round(e, 6) for e in extent], [0.5, 0.9, 0.5])

    def test_off_centre_mesh_follows_rotation(self):
        # A mesh whose box centre is +1 on x, turned a quarter about y, lands at -z.
        verts = [[x + 1, y, z] for x, y, z in CUBE]
        h = math.sqrt(0.5)
        centre, _ = box_pose(verts, [h, 0, h, 0], [0, 0, 0], 1)
        self.assertEqual([round(c, 6) + 0 for c in centre], [0, 0, -1])

    def test_contract_object_shape(self):
        o = contract_object("chair-1", "Chair", 1.7, "chair-1.glb", None, CUBE, [1, 0, 0, 0], [0, 0, 2], 1)
        self.assertEqual(sorted(o), ["confidence", "extent", "glb", "id", "label", "rotation_wxyz", "translation"])
        self.assertEqual(o["confidence"], 1.0)


if __name__ == "__main__":
    unittest.main()
