"""Judge round parts from their recipe alone: python3 -I round_check.py round.json [--self-test]

Volume, area and centre come from the circle formulas. The mesh must be closed, face outward, hold the exact volume
of the many-sided hole or cylinder it draws, stay within the chord error, and use no more sides than it needs.
"""
import copy, json, math, sys
import numpy as np


def judge(row):
    s = row["spec"]; bad = []
    if row["name"].startswith("refuse-"): return [] if row.get("error") else ["accepted"]
    if "error" in row: return [f"refused: {row['error']}"]
    plane = s["workplane"]; u, v = np.array(plane["u"]), np.array(plane["v"]); n = np.cross(u, v)
    V = (np.array(row["vertices"], float) - plane["origin"]) @ np.stack([u, v, n], 1); T = np.array(row["triangles"])
    slack = 1e-9 + 1e-11 * max(map(abs, plane["origin"]))  # what a double holds this far from the origin
    sides = row["segments"]; plate = s["kind"] == "plate-bore"
    r, (cx, cy) = (s["bore"]["radius"], s["bore"]["center"]) if plate else (s["radius"], (0, 0))
    t = s["thickness"] if plate else s["height"]; disc, many = math.pi * r * r, sides / 2 * r * r * math.sin(math.tau / sides)
    slab = s["width"] * s["height"] if plate else 0; sign = -1 if plate else 1
    near = lambda what, got, want, by=1e-9: None if abs(got - want) <= by * max(1, abs(want)) else bad.append(f"{what} {got}, expected {want}")
    volume = (slab + sign * disc) * t; near("volume", row["volumeM3"], volume, 1e-12)
    near("area", row["surfaceAreaM2"], 2 * (slab + sign * disc) + math.tau * r * t + (2 * (s["width"] + s["height"]) * t if plate else 0), 1e-12)
    centre = [-disc * t * cx / volume, -disc * t * cy / volume, t / 2] if plate else [0, 0, t / 2]
    if np.abs((np.array(row["centroid"]) - plane["origin"]) @ np.stack([u, v, n], 1) - centre).max() > slack: bad.append("centre of mass")
    P = V[T]; normal = np.cross(P[:, 1] - P[:, 0], P[:, 2] - P[:, 0]); near("mesh volume", (P[:, 0] * normal).sum() / 6, (slab + sign * many) * t, 1e-9 + 20 * slack)
    edges = {}
    for a, b, c in T:
        for e in ((a, b), (b, c), (c, a)): edges[e] = edges.get(e, 0) + 1
    if any(k != 1 or edges.get((b, a)) != 1 for (a, b), k in edges.items()): bad.append("the surface is not closed")
    if np.abs(np.minimum(np.abs(V[:, 2]), np.abs(V[:, 2] - t))).max() > slack: bad.append("a vertex between the faces")
    round_id = s["bore"]["id"] if plate else s["id"]; owner = np.array(row["featureByTriangle"])
    if row["featureIds"] != ([s["id"], round_id] if plate else [s["id"]]): bad.append("feature names")
    if plate and (owner == round_id).sum() != 2 * sides: bad.append("the hole's wall belongs to another feature")
    wall = V[np.unique(T[owner == round_id])] if plate else V[np.hypot(V[:, 0], V[:, 1]) > r / 2]
    if not len(wall) or np.abs(np.hypot(wall[:, 0] - cx, wall[:, 1] - cy) - r).max() > slack: bad.append("a hole vertex off the circle")
    if plate:
        rest = V[np.hypot(V[:, 0] - cx, V[:, 1] - cy) > r + slack]
        if np.abs(np.maximum(np.abs(rest[:, 0]) - s["width"] / 2, np.abs(rest[:, 1]) - s["height"] / 2)).max() > slack: bad.append("a vertex off the outline")
        for x in (-1, 1):
            for y in (-1, 1):
                if np.hypot(V[:, 0] - x * s["width"] / 2, V[:, 1] - y * s["height"] / 2).min() > slack: bad.append("a corner is missing")
    miss = lambda k: r * (1 - math.cos(math.pi / k))
    if miss(sides) > s["chordError"] * (1 + 1e-12): bad.append("over the chord error")
    if sides > 3 and miss(sides - 1) < s["chordError"] * (1 - 1e-9): bad.append("more sides than needed")
    return bad


def self_test(rows):
    """Break one good plate in one way at a time. Each must be noticed."""
    good = next(r for r in rows if r["name"] == "exact-plate"); assert not judge(good)
    def corner(r): r["vertices"][r["triangles"][0][0]][0] += 1e-3
    faults = {"volume a millionth too large": lambda r: r.update(volumeM3=r["volumeM3"] * (1 + 1e-6)), "lost triangle": lambda r: (r["triangles"].pop(), r["featureByTriangle"].pop()),
              "inside out": lambda r: r.update(triangles=[t[::-1] for t in r["triangles"]]), "moved vertex": corner, "hole renamed": lambda r: r.update(featureIds=["part", "hole"]),
              "hole wall given to the plate": lambda r: r.update(featureByTriangle=["part"] * len(r["triangles"])), "wrong radius": lambda r: r["spec"]["bore"].update(radius=.011),
              "refused a good part": lambda r: r.update(error="no"), "accepted a bad part": lambda r: r.update(name="refuse-this")}
    for name, change in faults.items():
        r = copy.deepcopy(good); change(r); assert judge(r), f"missed: {name}"
    return len(faults)


rows = json.load(open(sys.argv[1])); wrong = [(r["name"], b) for r in rows if (b := judge(r))]
for name, b in wrong[:20]: print(name, "; ".join(b))
faults = self_test(rows) if "--self-test" in sys.argv else 0
print(f"round parts {len(rows)}, {sum('error' in r for r in rows)} refused, wrong {len(wrong)}, planted faults noticed {faults}")
sys.exit(bool(wrong))
