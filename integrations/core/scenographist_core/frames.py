"""Scene frame (metres, Y up, right-handed, R = Rz * Ry * Rx in degrees) to and from each editor's own.

A pose is {"position_m", "rotation_deg", "size_m"} as the manifests write it. The layout file draws a
one-metre cube at each node, so an object's size is its scale.
"""
import math

from . import Refused

AXES = "xyz"
# Rows of the change of axes. Blender: (x, -z, y). Unreal: (x, z, y), centimetres, left-handed.
Z_UP = [[1, 0, 0], [0, 0, -1], [0, 1, 0]]
UNREAL = [[1, 0, 0], [0, 0, 1], [0, 1, 0]]


def _mul(a, b):
    return [[sum(a[i][k] * b[k][j] for k in range(3)) for j in range(3)] for i in range(3)]


def _transpose(a):
    return [list(row) for row in zip(*a)]


def _apply(a, v):
    return [sum(a[i][k] * v[k] for k in range(3)) for i in range(3)]


def vector(v):
    return dict(zip(AXES, (float(n) + 0.0 for n in v)))


def rotation(deg):
    (cx, sx), (cy, sy), (cz, sz) = ((math.cos(math.radians(deg[k])), math.sin(math.radians(deg[k]))) for k in AXES)
    return [[cz * cy, cz * sy * sx - sz * cx, cz * sy * cx + sz * sx],
            [sz * cy, sz * sy * sx + cz * cx, sz * sy * cx - cz * sx],
            [-sy, cy * sx, cy * cx]]


def euler(m):
    s = max(-1.0, min(1.0, -m[2][0]))
    if abs(s) < 1 - 1e-12:
        angles = math.atan2(m[2][1], m[2][2]), math.asin(s), math.atan2(m[1][0], m[0][0])
    else:  # Gimbal lock: the whole turn goes on X.
        angles = math.atan2(-m[1][2], m[1][1]), math.asin(s), 0.0
    return vector(map(math.degrees, angles))


def quaternion(m):
    """x, y, z, w of a rotation matrix."""
    trace = m[0][0] + m[1][1] + m[2][2]
    if trace > 0:
        s = 2 * math.sqrt(trace + 1)
        return [(m[2][1] - m[1][2]) / s, (m[0][2] - m[2][0]) / s, (m[1][0] - m[0][1]) / s, s / 4]
    i = max(range(3), key=lambda k: m[k][k])
    j, k = (i + 1) % 3, (i + 2) % 3
    s = 2 * math.sqrt(1 + m[i][i] - m[j][j] - m[k][k])
    out = [0.0] * 4
    out[i], out[j], out[k], out[3] = s / 4, (m[j][i] + m[i][j]) / s, (m[k][i] + m[i][k]) / s, (m[k][j] - m[j][k]) / s
    return out


def from_quaternion(q):
    length = math.sqrt(sum(v * v for v in q))
    x, y, z, w = (v / length for v in q)
    return [[1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
            [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
            [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]]


def same_turn(a, b):
    """The same rule as shared/export/external-return.ts: within 0.0001 degrees, whichever angles spell it."""
    p, q = rotation(a), rotation(b)
    gap = math.sqrt(sum((p[i][j] - q[i][j]) ** 2 for i in range(3) for j in range(3)))
    return 2 * math.asin(min(1.0, gap / math.sqrt(8))) <= math.radians(1e-4)


def to_blender(pose):
    """A 4x4 world matrix, as rows."""
    turn = _mul(_mul(Z_UP, rotation(pose["rotation_deg"])), _transpose(Z_UP))
    size, place = pose["size_m"], _apply(Z_UP, [pose["position_m"][k] for k in AXES])
    scale = [size["width"], size["depth"], size["height"]]
    return [[turn[i][j] * scale[j] for j in range(3)] + [place[i]] for i in range(3)] + [[0.0, 0.0, 0.0, 1.0]]


def from_blender(matrix):
    """The pose of a world matrix, or None when it is sheared, mirrored or flat and has no pose in the scene."""
    columns = [[float(matrix[i][j]) for i in range(3)] for j in range(3)]
    scale = [math.sqrt(sum(v * v for v in c)) for c in columns]
    if min(scale) < 1e-9:
        return None
    turn = _transpose([[v / s for v in c] for c, s in zip(columns, scale)])
    square = _mul(_transpose(turn), turn)
    if any(abs(square[i][j]) > 1e-5 for i in range(3) for j in range(3) if i != j):
        return None
    if sum(turn[0][i] * (turn[1][(i + 1) % 3] * turn[2][(i + 2) % 3] - turn[1][(i + 2) % 3] * turn[2][(i + 1) % 3]) for i in range(3)) < 0:
        return None
    back = _transpose(Z_UP)
    return {"position_m": vector(_apply(back, [float(matrix[i][3]) for i in range(3)])),
            "rotation_deg": euler(_mul(_mul(back, turn), Z_UP)),
            "size_m": {"width": scale[0], "height": scale[2], "depth": scale[1]}}


def to_unreal(pose):
    """Location in centimetres, rotation as x, y, z, w, and scale."""
    turn = _mul(_mul(UNREAL, rotation(pose["rotation_deg"])), _transpose(UNREAL))
    size = pose["size_m"]
    return {"location": [100 * v for v in _apply(UNREAL, [pose["position_m"][k] for k in AXES])],
            "rotation": quaternion(turn), "scale": [size["width"], size["depth"], size["height"]]}


def from_unreal(location, quat, scale):
    back = _transpose(UNREAL)
    return {"position_m": vector(_apply(back, [float(v) / 100 for v in location])),
            "rotation_deg": euler(_mul(_mul(back, from_quaternion(quat)), UNREAL)),
            "size_m": {"width": float(scale[0]), "height": float(scale[2]), "depth": float(scale[1])}}


def swap_up(v):
    """A position or scale in the object's own box, in Unreal's axis order. No unit and no turn."""
    return [v[0], v[2], v[1]]


def fit_in_box(size_m, low, high):
    """Where Studio shows a generated model: one scale to fit the object's box, centred, on the box's base.

    `low` and `high` are the model's own bounds in metres, Y up. The answer is a position and a scale for each
    axis inside the object's one-metre cube, so the model is a child of the object and moves with it.
    """
    size, own = [size_m[k] for k in ("width", "height", "depth")], [h - l for l, h in zip(low, high)]
    if min(own) <= 0:
        raise Refused("A generated model has no volume, so it cannot be placed.")
    scale = min(s / o for s, o in zip(size, own))
    rest = [0.0, (own[1] * scale - size[1]) / 2, 0.0]
    return {"position": [(r - scale * (l + h) / 2) / s for r, l, h, s in zip(rest, low, high, size)], "scale": [scale / s for s in size]}


def piece_in_box(pose, node):
    """A collision node as a position and a scale inside the object's one-metre cube, or None if it is turned
    another way than its object. Written this way it changes only when the solid does, not when the object moves."""
    turn, size = rotation(pose["rotation_deg"]), [pose["size_m"][k] for k in ("width", "height", "depth")]
    own = from_quaternion(node["rotation"])
    if any(abs(turn[i][j] - own[i][j]) > 1e-5 for i in range(3) for j in range(3)):
        return None
    apart = _apply(_transpose(turn), [t - pose["position_m"][k] for t, k in zip(node["translation"], AXES)])
    near = lambda values: [round(v / s, 6) + 0.0 for v, s in zip(values, size)]
    return {"position": near(apart), "scale": near(node["scale"])}
