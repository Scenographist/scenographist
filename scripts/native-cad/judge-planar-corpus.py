"""Judge generated planar parts from what was drawn, not from what the evaluator says (#378).

Areas and volumes are exact fractions of the drawn corners. The edge count, the number of holes
through the part and the mesh's own area and volume come from its triangles. Shapely checks that
the bottom face covers the drawn outline. Exits with 1 when any part is wrong.
"""
from collections import Counter, defaultdict
from fractions import Fraction as F
import json
import math
import sys

from shapely.geometry import Polygon
from shapely.ops import unary_union

LIMITS = {'volume': 1e-10, 'area': 1e-10, 'stated volume': 1e-12, 'stated area': 1e-12, 'bottom area': 1e-10, 'uncovered': 1e-6}


def exact_area(loop):
    p = [(F(x), F(y)) for x, y in loop]
    return abs(sum(a[0]*b[1]-b[0]*a[1] for a, b in zip(p, p[1:])))/2


def length(loop):
    return sum(math.dist(a, b) for a, b in zip(loop, loop[1:]))


def judge(row):
    spec, points = row['spec'], row['vertices']
    outer, holes = spec['profile']['outer'], [h['loop'] for h in spec['profile']['holes']]
    pockets, depth = spec['pockets'], spec['extrusion']['distance']
    face = exact_area(outer)-sum(map(exact_area, holes))
    volume = float(face*F(depth)-sum(exact_area(p['loop'])*F(p['depth']) for p in pockets))
    area = 2*float(face)+(length(outer)+sum(map(length, holes)))*depth+sum(length(p['loop'])*p['depth'] for p in pockets)
    o, six, skin, edges, wrong = points[0], 0, 0, Counter(), []
    for t in row['triangles']:
        a, b, c = [[points[i][k]-o[k] for k in range(3)] for i in t]
        six += a[0]*(b[1]*c[2]-b[2]*c[1])-a[1]*(b[0]*c[2]-b[2]*c[0])+a[2]*(b[0]*c[1]-b[1]*c[0])
        p, q = [[e[k]-a[k] for k in range(3)] for e in (b, c)]
        size = math.hypot(p[1]*q[2]-p[2]*q[1], p[2]*q[0]-p[0]*q[2], p[0]*q[1]-p[1]*q[0])/2
        skin += size
        if not size:
            wrong.append('empty triangle')
        edges.update([(t[0], t[1]), (t[1], t[2]), (t[2], t[0])])
    if any(n != 1 or edges[(b, a)] != 1 for (a, b), n in list(edges.items())):
        wrong.append('an edge is not shared by two opposite triangles')
    if len(points)-len(edges)//2+len(row['triangles']) != 2-2*len(holes):
        wrong.append('wrong number of holes through the part')
    u, v = spec['workplane']['u'], spec['workplane']['v']
    n = [u[1]*v[2]-u[2]*v[1], u[2]*v[0]-u[0]*v[2], u[0]*v[1]-u[1]*v[0]]
    local = [[sum((p[k]-spec['workplane']['origin'][k])*e[k] for k in range(3)) for e in (u, v, n)] for p in points]
    bottom = [Polygon([local[i][:2] for i in t]) for t in row['triangles'] if all(abs(local[i][2]) < 1e-6 for i in t)]
    # Bounds from the drawn corners, placed with exact fractions, not from the mesh.
    exact = [[F(x) for x in e] for e in (spec['workplane']['origin'], u, v)]
    n_exact = [exact[1][(k+1) % 3]*exact[2][(k+2) % 3]-exact[1][(k+2) % 3]*exact[2][(k+1) % 3] for k in range(3)]
    placed = [[float(exact[0][k]+F(x)*exact[1][k]+F(y)*exact[2][k]+n_exact[k]*z) for x, y in outer for z in (0, F(depth))] for k in range(3)]
    box = max(abs(a-b) for k in range(3) for a, b in ((min(placed[k]), row['bounds']['min'][k]), (max(placed[k]), row['bounds']['max'][k])))
    if box > 1e-12*max(1, *map(abs, placed[0]+placed[1]+placed[2])):
        wrong.append(f'bounds off by {box:.1e} m')
    drawn = Polygon(outer, holes)
    error = {'volume': abs(six/6-volume)/volume, 'area': abs(skin-area)/area,
             'stated volume': abs(row['volume']-volume)/volume, 'stated area': abs(row['area']-area)/area,
             'bottom area': abs(sum(p.area for p in bottom)-drawn.area)/drawn.area}
    if drawn.is_valid:  # Shapely calls some corners a hair off their edge invalid.
        error['uncovered'] = drawn.symmetric_difference(unary_union([p.buffer(1e-9) for p in bottom])).area/drawn.area
    return error, wrong+[f'{k} off by {e:.1e}' for k, e in error.items() if e > LIMITS[k]]


def main(path):
    table, worst, failures = defaultdict(Counter), defaultdict(dict), []
    for i, row in enumerate(json.load(open(path))):
        name = row['family']
        table[name]['refused' if row['error'] else 'built'] += 1
        worst[name]['ms'] = max(worst[name].get('ms', 0), row['ms'])
        wrong = [] if row['repeats'] else ['a second run differs']
        if row['valid'] == bool(row['error']):
            wrong.append(row['error'] or 'built, but had to be refused')
        if not row['error'] and row['valid']:
            error, more = judge(row)
            wrong += more
            for k, e in error.items():
                worst[name][k] = max(worst[name].get(k, 0), e)
        failures += [(i, name, w) for w in wrong]
    for name, counts in table.items():
        print(f'{name:46}', dict(counts), {k: float(f'{e:.1e}') for k, e in worst[name].items()})
    print(f'{len(failures)} wrong', *failures[:20], sep='\n')
    return bool(failures)


if __name__ == '__main__':
    sys.exit(main(sys.argv[1]))
