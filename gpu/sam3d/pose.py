"""SAM 3D's row-vector/PyTorch3D pose -> GLB-local/OpenCV contract.

See SOURCES.md for pinned upstream lines. This module has no model/GPU import.
"""

from __future__ import annotations
import numpy as np

# Upstream to_glb(): g(row) = local(row) @ GLB_AXES.
GLB_AXES = np.array([[1.0, 0.0, 0.0], [0.0, 0.0, -1.0], [0.0, 1.0, 0.0]])
# PyTorch3D camera (+X left, +Y up, +Z forward) -> OpenCV camera.
P3D_TO_CV = np.diag([-1.0, -1.0, 1.0])


def finite(value, shape=None):
    a = np.asarray(value, dtype=float)
    if shape is not None:
        a = a.reshape(shape)
    if not np.isfinite(a).all():
        raise ValueError("Non-finite pose or geometry")
    return a


def quat_matrix(wxyz):
    q = finite(wxyz, 4)
    n = np.linalg.norm(q)
    if not np.isfinite(n) or n < 1e-12:
        raise ValueError("Zero quaternion")
    w, x, y, z = q / n
    return np.array(
        [
            [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
            [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
            [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
        ]
    )


def matrix_quat(m):
    """Proper column rotation matrix -> unit quaternion (wxyz)."""
    m = finite(m, (3, 3))
    if not np.allclose(m.T @ m, np.eye(3), atol=1e-6) or np.linalg.det(m) < 0.999:
        raise ValueError("Expected a proper rotation")
    t = np.trace(m)
    if t > 0:
        s = np.sqrt(t + 1) * 2
        q = [s / 4, (m[2, 1] - m[1, 2]) / s, (m[0, 2] - m[2, 0]) / s, (m[1, 0] - m[0, 1]) / s]
    else:
        i = int(np.argmax(np.diag(m)))
        j = (i + 1) % 3
        k = (i + 2) % 3
        s = np.sqrt(1 + m[i, i] - m[j, j] - m[k, k]) * 2
        q = np.zeros(4)
        q[0] = (m[k, j] - m[j, k]) / s
        q[i + 1] = s / 4
        q[j + 1] = (m[j, i] + m[i, j]) / s
        q[k + 1] = (m[k, i] + m[i, k]) / s
    q = np.asarray(q) / np.linalg.norm(q)
    return q.tolist()


def upstream_mesh_pose(vertices, rotation, translation, scale):
    """Bake native-axis scale into GLB vertices and centre them on their box.

    Upstream uses p(row) = (local * scale) @ R + t, NOT R @ local(col).
    Returns centred GLB-local vertices, CV box centre, CV object rotation,
    the GLB centre before centring, and the native scale vector.
    """
    g = finite(vertices, (-1, 3))
    if not len(g):
        raise ValueError("Empty mesh")
    s = np.broadcast_to(finite(scale).reshape(-1), (3,))
    if np.any(s <= 0):
        raise ValueError("Scale must be positive")
    baked = finite(((g @ GLB_AXES.T) * s) @ GLB_AXES)
    centre = (baked.min(0) + baked.max(0)) / 2
    rotation_cv = P3D_TO_CV @ quat_matrix(rotation).T @ GLB_AXES
    centre_cv = rotation_cv @ centre + P3D_TO_CV @ finite(translation, 3)
    return finite(baked - centre), finite(centre_cv), matrix_quat(rotation_cv), centre, s


def box_pose(vertices, rotation_wxyz, translation, scale):
    v = finite(vertices, (-1, 3))
    if len(v) < 3:
        raise ValueError("Empty mesh")
    s = np.broadcast_to(finite(scale).reshape(-1), (3,))
    if np.any(s <= 0):
        raise ValueError("Scale must be positive")
    lo, hi = v.min(0), v.max(0)
    extent = (hi - lo) * s
    if np.any(extent <= 1e-8):
        raise ValueError("Degenerate mesh box")
    centre = quat_matrix(rotation_wxyz) @ ((lo + hi) / 2 * s) + finite(translation, 3)
    return finite(centre).tolist(), finite(extent).tolist()


def contract_object(
    obj_id, label, confidence, glb_name, ply_name, vertices, rotation_wxyz, translation, scale
):
    centre, extent = box_pose(vertices, rotation_wxyz, translation, scale)
    q = finite(rotation_wxyz, 4)
    quat_matrix(q)
    out = {
        "id": obj_id,
        "glb": glb_name,
        "rotation_wxyz": (q / np.linalg.norm(q)).tolist(),
        "translation": centre,
        "extent": extent,
    }
    if label:
        out["label"] = label[:200]
    if confidence is not None:
        confidence = float(confidence)
        if not np.isfinite(confidence) or not 0 <= confidence <= 1:
            raise ValueError("Invalid confidence")
        out["confidence"] = confidence
    if ply_name:
        out["ply"] = ply_name
    return out
