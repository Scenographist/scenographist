import math
import unittest
import numpy as np
from pose import (
    GLB_AXES,
    P3D_TO_CV,
    box_pose,
    contract_object,
    matrix_quat,
    quat_matrix,
    upstream_mesh_pose,
)

CUBE = np.array([[x, y, z] for x in (-0.5, 0.5) for y in (-0.5, 0.5) for z in (-0.5, 0.5)])


class PoseTest(unittest.TestCase):
    def test_invalid_pose_geometry_rejected(self):
        for q in [[0, 0, 0, 0], [float("nan"), 0, 0, 0]]:
            with self.assertRaises(ValueError):
                quat_matrix(q)
        for vertices, scale in [([], 1), (CUBE, -1), (CUBE, float("inf")), (np.zeros((8, 3)), 1)]:
            with self.assertRaises(ValueError):
                box_pose(vertices, [1, 0, 0, 0], [0, 0, 0], scale)
        with self.assertRaises(ValueError):
            contract_object("x", "x", float("nan"), "x.glb", None, CUBE, [1, 0, 0, 0], [0, 0, 0], 1)

    def test_nonuniform_native_scale_and_offcentre_vertices(self):
        # Independent vertex calculation follows upstream's row-vector formula.
        glb = (CUBE + [1, 2, 3]) @ GLB_AXES
        q = [math.sqrt(0.5), 0, math.sqrt(0.5), 0]
        s = np.array([2.0, 3.0, 4.0])
        t = np.array([0.5, 0.75, 2.0])
        centred, centre_cv, q_cv, _, _ = upstream_mesh_pose(glb, q, t, s)
        direct = (((CUBE + [1, 2, 3]) * s) @ quat_matrix(q) + t) @ P3D_TO_CV
        restored = centred @ quat_matrix(q_cv).T + centre_cv
        np.testing.assert_allclose(restored, direct, atol=1e-12)
        np.testing.assert_allclose(centred.max(0) - centred.min(0), [2, 4, 3])

    def test_quaternion_round_trip_half_turns_and_general_rotations(self):
        for q in [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1], [0.3, 0.2, 0.7, -0.5]]:
            np.testing.assert_allclose(
                quat_matrix(matrix_quat(quat_matrix(q))), quat_matrix(q), atol=1e-12
            )

    def test_opencv_to_scene_changes_camera_basis_only(self):
        glb = (CUBE + [1, 2, 3]) @ GLB_AXES
        centred, c, q, _, _ = upstream_mesh_pose(glb, [0.3, 0.2, 0.7, -0.5], [0.5, 0.75, 2.0], 2)
        f = np.diag([1.0, -1.0, -1.0])
        scene = centred @ (f @ quat_matrix(q)).T + f @ c
        p3d = ((CUBE + [1, 2, 3]) * 2) @ quat_matrix([0.3, 0.2, 0.7, -0.5]) + [0.5, 0.75, 2.0]
        np.testing.assert_allclose(scene, p3d @ P3D_TO_CV @ f, atol=1e-12)


if __name__ == "__main__":
    unittest.main()
