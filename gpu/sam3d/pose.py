"""Pure pose maths for the SAM 3D worker (#31). No GPU, no model: tested on CPU.

SAM 3D Objects returns, per object, a mesh in its own normalised frame plus a
pose into camera space: rotation (quaternion w, x, y, z), translation [3] and
scale [3]. The Worker wants the centre and size of the object's box (contract
1, worker/services/sam3d.ts), so the mesh's own bounding box is carried
through the pose here.
"""
from __future__ import annotations

import numpy as np


def quat_matrix(wxyz) -> np.ndarray:
    w, x, y, z = np.asarray(wxyz, dtype=float) / (np.linalg.norm(wxyz) or 1.0)
    return np.array(
        [
            [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
            [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
            [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
        ]
    )


def box_pose(vertices, rotation_wxyz, translation, scale):
    """Centre (camera space) and size (object frame, after scale) of the
    object's box, given its mesh vertices in the mesh's own frame."""
    v = np.asarray(vertices, dtype=float).reshape(-1, 3)
    lo, hi = v.min(axis=0), v.max(axis=0)
    s = np.broadcast_to(np.asarray(scale, dtype=float).reshape(-1), (3,))
    local_centre = (lo + hi) / 2 * s
    centre = quat_matrix(rotation_wxyz) @ local_centre + np.asarray(translation, dtype=float).reshape(3)
    extent = np.maximum((hi - lo) * s, 1e-4)
    return centre.tolist(), extent.tolist()


def contract_object(obj_id, label, confidence, glb_name, ply_name, vertices, rotation_wxyz, translation, scale):
    centre, extent = box_pose(vertices, rotation_wxyz, translation, scale)
    out = {
        "id": obj_id,
        "glb": glb_name,
        "rotation_wxyz": [float(c) for c in np.asarray(rotation_wxyz, dtype=float).reshape(4)],
        "translation": [float(c) for c in centre],
        "extent": [float(c) for c in extent],
    }
    if label:
        out["label"] = label[:200]
    if confidence is not None:
        out["confidence"] = float(min(1.0, max(0.0, confidence)))
    if ply_name:
        out["ply"] = ply_name
    return out
