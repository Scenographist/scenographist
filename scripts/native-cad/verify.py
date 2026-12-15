"""Independent stdlib mesh readback and analytic CAD fixture checks. Not STEP."""
import argparse
from collections import Counter
from copy import deepcopy
import hashlib
import json
import math
from pathlib import Path


def cross(a, b):
    return [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]]


def dot(a, b):
    return sum(x*y for x, y in zip(a, b))


def verify(record):
    assert record['contract'] == 'scenographist.native-cad-fixtures/v1'
    assert record['units'] == 'm' and record['upAxis'] == 'Y'
    assert [c['id'] for c in record['cases']] == ['notched-panel', 'offset-bore', 'rotated-panel', 'oblique-panel']
    results = []
    for case in record['cases']:
        points, triangles = case['vertices'], case['triangles']
        assert points and triangles
        assert all(len(p) == 3 and all(math.isfinite(n) for n in p) for p in points)
        edges, directions = Counter(), Counter()
        volume, area, moment = 0.0, 0.0, [0.0]*3
        for indices in triangles:
            assert len(indices) == 3 and len(set(indices)) == 3
            assert all(isinstance(i, int) and 0 <= i < len(points) for i in indices)
            a, b, c = [points[i] for i in indices]
            normal = cross([b[i]-a[i] for i in range(3)], [c[i]-a[i] for i in range(3)])
            size = math.sqrt(dot(normal, normal))/2
            assert size > 1e-15, 'degenerate triangle'
            area += size
            tetra = dot(a, cross(b, c))/6
            volume += tetra
            for i in range(3):
                moment[i] += tetra*(a[i]+b[i]+c[i])/4
            for i, start in enumerate(indices):
                end = indices[(i+1) % 3]
                key = tuple(sorted((start, end)))
                edges[key] += 1
                directions[key] += 1 if start < end else -1
        assert all(n == 2 for n in edges.values()), 'open or nonmanifold shell'
        assert all(n == 0 for n in directions.values()), 'inconsistent orientation'
        assert volume > 0, 'inverted shell'
        centroid = [n/volume for n in moment]
        bounds = [[min(p[i] for p in points) for i in range(3)],
                  [max(p[i] for p in points) for i in range(3)]]
        if case['id'] == 'notched-panel':
            target = .2-.01-.006-.006
            assert abs(volume-target) < 1e-10 and abs(area-4.45) < 1e-10
            expected = [.1732/.178, .0865/.178, .00875/.178]
            assert all(abs(a-b) < 1e-10 for a, b in zip(centroid, expected))
            assert bounds == [[0, 0, 0], [2, 1, .1]]
        elif case['id'] == 'rotated-panel':
            target = .178
            assert abs(volume-target) < 1e-10 and abs(area-4.45) < 1e-10
            angle = 33*math.pi/180
            c, s = math.cos(angle), math.sin(angle)
            expected = [.1732/.178, .0865/.178, .00875/.178]
            rotated = [c*expected[0]-s*expected[1], s*expected[0]+c*expected[1], expected[2]]
            assert all(abs(a-b) < 1e-10 for a, b in zip(centroid, rotated))
            original = [[c*p[0]+s*p[1], -s*p[0]+c*p[1], p[2]] for p in points]
            limits = [[min(p[i] for p in original) for i in range(3)],
                      [max(p[i] for p in original) for i in range(3)]]
            assert all(abs(a-b) < 1e-10 for actual, wanted in zip(limits, [[0, 0, 0], [2, 1, .1]]) for a, b in zip(actual, wanted))
        elif case['id'] == 'oblique-panel':
            target = .138
            expected_area = 2.88+(4+math.sqrt(2))*.1+.1+.07
            assert abs(volume-target) < 1e-10 and abs(area-expected_area) < 1e-10
            expected = [(.15*7/9-.006*.45-.006*1.1)/target,
                        (.15*4/9-.006*.4-.006*.35)/target,
                        (.15*.05-.006*.05-.006*.075)/target]
            assert all(abs(a-b) < 1e-10 for a, b in zip(centroid, expected))
            assert bounds == [[0, 0, 0], [2, 1, .1]]
        else:
            target = .004-.0002*math.pi
            assert abs(case['volumeM3']-target) < 1e-14
            cylinder = case['analyticBoundary']['cylindricalFace']
            assert cylinder['radius'] == .1 and cylinder['height'] == .02
            assert cylinder['center'] == [.05, 0, 0] and cylinder['inward']
            assert bounds == [[-.25, -.2, 0], [.25, .2, .02]]
            assert 0 < volume-target <= 2*math.pi*.1*.001*.02
            n = case['tessellation']['segments']
            assert n == 23
            assert .1*(1-math.cos(math.pi/n)) <= .001
            assert .1*(1-math.cos(math.pi/(n-1))) > .001
        results.append({'id': case['id'], 'meshVolumeM3': volume,
                        'analyticVolumeM3': target, 'meshSurfaceAreaM2': area,
                        'meshCentroidM': centroid, 'boundsM': bounds,
                        'vertices': len(points), 'triangles': len(triangles)})
    return results


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('fixture', type=Path)
    parser.add_argument('--self-test', action='store_true')
    parser.add_argument('--report', type=Path)
    args = parser.parse_args()
    raw = args.fixture.read_bytes()
    data = json.loads(raw)
    results = verify(data)
    rejected = []
    if args.self_test:
        for change in ['wrong-units', 'inverted-face', 'missing-face', 'scale-1000', 'wrong-radius', 'rotated-wrong-angle']:
            altered = deepcopy(data)
            body = altered['cases'][0]
            if change == 'wrong-units':
                altered['units'] = 'mm'
            elif change == 'inverted-face':
                body['triangles'][0].reverse()
            elif change == 'missing-face':
                body['triangles'].pop()
            elif change == 'scale-1000':
                body['vertices'] = [[n*1000 for n in p] for p in body['vertices']]
            elif change == 'wrong-radius':
                altered['cases'][1]['analyticBoundary']['cylindricalFace']['radius'] = .2
            else:
                c, s = math.cos(math.pi/180), math.sin(math.pi/180)
                altered['cases'][2]['vertices'] = [[c*p[0]-s*p[1], s*p[0]+c*p[1], p[2]] for p in altered['cases'][2]['vertices']]
            try:
                verify(altered)
            except AssertionError:
                rejected.append(change)
            else:
                raise AssertionError('negative control escaped: '+change)
    report = {'validator': 'python-stdlib-independent-mesh/v1',
              'fixtureSha256': hashlib.sha256(raw).hexdigest(), 'results': results,
              'rejectedControls': rejected, 'receiverAcceptance': False,
              'fabricationCertification': False}
    text = json.dumps(report, indent=2)+'\n'
    if args.report:
        args.report.write_text(text)
    print(text)


if __name__ == '__main__':
    main()
