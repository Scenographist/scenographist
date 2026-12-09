"""Independent stdlib triangle calculations and negative controls for #135."""
import argparse
import copy
import json
import math


def check(data):
    assert data['providerCalls'] == 0 and data['mode'] == 'authored offline fixtures'
    cases = {row['id']: row['report'] for row in data['cases']}
    assert set(cases) == {'known', 'missing', 'generated', 'rolled', 'changed'}
    for name, report in cases.items():
        assert report['units'] == {'length': 'm', 'angle': 'degrees'}
        assert len(report['inputs']) == 7 and all(i['state'] in {'measured', 'assumed', 'missing'} for i in report['inputs'])
        rows = {r['id']: r for r in report['results']}
        assert all(r['evidence'] in {'measured', 'assumed', 'blocked'} for r in rows.values())
        assert all(r['value'] is None for r in rows.values() if r['evidence'] == 'blocked')
        if name == 'missing':
            for key in ['throwDistanceMinM', 'throwDistanceMaxM']:
                assert rows[key]['value'] is None and rows[key]['missing'] == ['lensThrowRatio']
            assert any(q['input'] == 'lensThrowRatio' for q in report['unresolved'])
            continue
        width = 5 if name == 'changed' else 4
        for key, expected in {'throwDistanceMinM': width * 1.5, 'throwDistanceMaxM': width * 2}.items():
            assert abs(rows[key]['value'] - expected) <= .0005
        clearance = 3.2 - 2 - (4 if name == 'rolled' else 2.25) / 2
        assert abs(rows['screenTopCeilingClearanceM']['value'] - clearance) <= .0005
        assert rows['screenTopCeilingClearanceM']['evidence'] == 'assumed'
        if name in {'generated', 'changed'}:
            assert rows['throwDistanceMinM']['evidence'] == 'assumed'
        if name == 'known':
            expected = {
                'viewerDistanceM': (math.hypot(6, .8), .0005),
                'viewerIncidenceDeg': (math.degrees(math.atan(.8 / 6)), .005),
                'viewerHorizontalSpanDeg': (math.degrees(2 * math.atan(2 / 6)), .005),
                'viewerVerticalSpanDeg': (math.degrees(math.atan(1.925 / 6) + math.atan(.325 / 6)), .005),
            }
            for key, (value, tolerance) in expected.items():
                assert abs(rows[key]['value'] - value) <= tolerance
            assert rows['lensWithinThrowRange']['value'] is True
    return len(cases)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('report')
    parser.add_argument('--self-test', action='store_true')
    args = parser.parse_args()
    with open(args.report, encoding='utf8') as source:
        data = json.load(source)
    count = check(data)
    rejected = 0
    if args.self_test:
        for mutate in [
            lambda d: d['cases'][0]['report']['results'][0].update(value=9),
            lambda d: d['cases'][1]['report']['results'][0].update(value=0),
            lambda d: d['cases'][2]['report']['results'][0].update(evidence='measured'),
            lambda d: d['cases'][3]['report']['units'].update(length='ft'),
            lambda d: next(r for r in d['cases'][3]['report']['results'] if r['id'] == 'screenTopCeilingClearanceM').update(value=.075),
        ]:
            corrupted = copy.deepcopy(data)
            mutate(corrupted)
            try:
                check(corrupted)
            except AssertionError:
                rejected += 1
            else:
                raise AssertionError('Negative control was not rejected')
    print(json.dumps({'cases': count, 'failures': 0, 'rejectedControls': rejected, 'distanceToleranceM': .0005, 'angleToleranceDegrees': .005, 'providerCalls': 0}))
