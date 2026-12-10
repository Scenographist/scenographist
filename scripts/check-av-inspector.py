"""Independent stdlib triangle calculations and negative controls for #135.

Exit codes: 0 pass, 2 a case or result row is wrong (the JSON line names it),
3 the report cannot be read, 4 a negative control was accepted.
"""
import argparse
import copy
import json
import math
import sys

CASES = ('known', 'missing', 'generated', 'rolled', 'changed')
RESULT_ROWS = (
    'throwDistanceMinM', 'throwDistanceMaxM', 'lensNormalDistanceM', 'lensWithinThrowRange',
    'lensCeilingClearanceM', 'screenTopCeilingClearanceM', 'viewerDistanceM', 'viewerSide',
    'viewerIncidenceDeg', 'viewerHorizontalSpanDeg', 'viewerVerticalSpanDeg',
)
EXIT_FAILED, EXIT_UNREADABLE, EXIT_CONTROL_ACCEPTED = 2, 3, 4


class CheckFailed(Exception):
    """A named case/row failure. Carries ids and a fixed reason only, never report values."""

    def __init__(self, reason, case=None, row=None):
        super().__init__(reason)
        self.reason, self.case, self.row = reason, case, row

    def public(self):
        return {'case': self.case, 'row': self.row, 'reason': self.reason}


def require(ok, reason, case=None, row=None):
    if not ok:
        raise CheckFailed(reason, case, row)


def unique_by_id(items, case, kind):
    """Map id -> item, refusing repeated and unnamed ids instead of letting the last one win."""
    require(isinstance(items, list), f'{kind}s are not a list', case)
    out = {}
    for item in items:
        key = item.get('id') if isinstance(item, dict) else None
        require(isinstance(key, str), f'{kind} without an id', case)
        require(key not in out, f'duplicate {kind} id', case if kind == 'result row' else key, key if kind == 'result row' else None)
        out[key] = item
    return out


def near(rows, case, key, expected, tolerance):
    value = rows[key].get('value')
    require(isinstance(value, (int, float)) and not isinstance(value, bool) and abs(value - expected) <= tolerance,
            'value outside tolerance', case, key)


def check(data):
    require(isinstance(data, dict), 'report is not an object')
    require(data.get('providerCalls') == 0, 'provider calls recorded')
    require(data.get('mode') == 'authored offline fixtures', 'not the authored offline fixtures')
    cases = {name: case.get('report') for name, case in unique_by_id(data.get('cases'), None, 'case').items()}
    for name in CASES:
        require(name in cases, 'missing case', name)
    for name in cases:
        require(name in CASES, 'unexpected case', name)
    for name in CASES:
        report = cases[name]
        require(isinstance(report, dict), 'case has no report', name)
        require(report.get('units') == {'length': 'm', 'angle': 'degrees'}, 'units are not metres and degrees', name)
        inputs = report.get('inputs')
        require(isinstance(inputs, list) and len(inputs) == 7, 'expected 7 inputs', name)
        require(all(isinstance(i, dict) and i.get('state') in {'measured', 'assumed', 'missing'} for i in inputs), 'input state is not measured, assumed or missing', name)
        rows = unique_by_id(report.get('results'), name, 'result row')
        for key in RESULT_ROWS:
            require(key in rows, 'missing result row', name, key)
        for key, row in rows.items():
            require(key in RESULT_ROWS, 'unexpected result row', name, key)
            require(row.get('evidence') in {'measured', 'assumed', 'blocked'}, 'evidence is not measured, assumed or blocked', name, key)
            require(row.get('evidence') != 'blocked' or row.get('value') is None, 'blocked result has a value', name, key)
        if name == 'missing':
            for key in ['throwDistanceMinM', 'throwDistanceMaxM']:
                require(rows[key].get('value') is None and rows[key].get('missing') == ['lensThrowRatio'], 'missing lens must block the throw', name, key)
            require(any(isinstance(q, dict) and q.get('input') == 'lensThrowRatio' for q in report.get('unresolved') or []), 'missing lens has no unresolved question', name)
            continue
        width = 5 if name == 'changed' else 4
        for key, expected in {'throwDistanceMinM': width * 1.5, 'throwDistanceMaxM': width * 2}.items():
            near(rows, name, key, expected, .0005)
        clearance = 3.2 - 2 - (4 if name == 'rolled' else 2.25) / 2
        near(rows, name, 'screenTopCeilingClearanceM', clearance, .0005)
        require(rows['screenTopCeilingClearanceM']['evidence'] == 'assumed', 'ceiling clearance must stay assumed', name, 'screenTopCeilingClearanceM')
        if name in {'generated', 'changed'}:
            require(rows['throwDistanceMinM']['evidence'] == 'assumed', 'generated or changed geometry must stay assumed', name, 'throwDistanceMinM')
        if name == 'known':
            expected = {
                'viewerDistanceM': (math.hypot(6, .8), .0005),
                'viewerIncidenceDeg': (math.degrees(math.atan(.8 / 6)), .005),
                'viewerHorizontalSpanDeg': (math.degrees(2 * math.atan(2 / 6)), .005),
                'viewerVerticalSpanDeg': (math.degrees(math.atan(1.925 / 6) + math.atan(.325 / 6)), .005),
            }
            for key, (value, tolerance) in expected.items():
                near(rows, name, key, value, tolerance)
            require(rows['lensWithinThrowRange'].get('value') is True, 'lens must be within throw range', name, 'lensWithinThrowRange')
    return len(cases)


def _row(data, case, row):
    report = next(c for c in data['cases'] if c['id'] == case)['report']
    return next(r for r in report['results'] if r['id'] == row)


def _duplicate_case(d):
    good = copy.deepcopy(d['cases'][0])
    _row(d, 'known', 'throwDistanceMinM').update(value=99)
    d['cases'].append(good)  # a later valid copy must not hide the corrupted first one


def _duplicate_row(d):
    report = d['cases'][0]['report']
    good = copy.deepcopy(_row(d, 'known', 'throwDistanceMinM'))
    _row(d, 'known', 'throwDistanceMinM').update(value=99)
    report['results'].append(good)


def _drop_row(d, case, row):
    report = next(c for c in d['cases'] if c['id'] == case)['report']
    report['results'] = [r for r in report['results'] if r['id'] != row]


# (name, corruption, expected public failure). Each must fail with exactly this case/row/reason.
CONTROLS = [
    ('wrong throw', lambda d: _row(d, 'known', 'throwDistanceMinM').update(value=9), ('known', 'throwDistanceMinM', 'value outside tolerance')),
    ('blocked with value', lambda d: _row(d, 'missing', 'throwDistanceMinM').update(value=0), ('missing', 'throwDistanceMinM', 'blocked result has a value')),
    ('generated as measured', lambda d: _row(d, 'generated', 'throwDistanceMinM').update(evidence='measured'), ('generated', 'throwDistanceMinM', 'generated or changed geometry must stay assumed')),
    ('feet', lambda d: d['cases'][3]['report']['units'].update(length='ft'), ('rolled', None, 'units are not metres and degrees')),
    ('rolled clearance', lambda d: _row(d, 'rolled', 'screenTopCeilingClearanceM').update(value=.075), ('rolled', 'screenTopCeilingClearanceM', 'value outside tolerance')),
    ('duplicate case', _duplicate_case, ('known', None, 'duplicate case id')),
    ('duplicate result row', _duplicate_row, ('known', 'throwDistanceMinM', 'duplicate result row id')),
    ('missing case', lambda d: d.__setitem__('cases', [c for c in d['cases'] if c['id'] != 'changed']), ('changed', None, 'missing case')),
    ('missing checked row', lambda d: _drop_row(d, 'known', 'viewerDistanceM'), ('known', 'viewerDistanceM', 'missing result row')),
    ('missing unchecked row', lambda d: _drop_row(d, 'missing', 'viewerSide'), ('missing', 'viewerSide', 'missing result row')),
]


def self_test(data):
    for name, mutate, expected in CONTROLS:
        corrupted = copy.deepcopy(data)
        mutate(corrupted)
        try:
            check(corrupted)
        except CheckFailed as failure:
            got = (failure.case, failure.row, failure.reason)
            if got != expected:
                return {'control': name, 'expected': expected, 'got': got}
        else:
            return {'control': name, 'expected': expected, 'got': 'accepted'}
    return None


def main(argv):
    parser = argparse.ArgumentParser()
    parser.add_argument('report')
    parser.add_argument('--self-test', action='store_true')
    args = parser.parse_args(argv)
    try:
        with open(args.report, encoding='utf8') as source:
            data = json.load(source)
    except (OSError, ValueError):
        print(json.dumps({'status': 'unreadable', 'reason': 'report cannot be read as JSON'}))
        return EXIT_UNREADABLE
    try:
        count = check(data)
    except CheckFailed as failure:
        print(json.dumps({'status': 'failed', **failure.public()}))
        return EXIT_FAILED
    rejected = 0
    if args.self_test:
        problem = self_test(data)
        if problem:
            print(json.dumps({'status': 'control-accepted', **problem}))
            return EXIT_CONTROL_ACCEPTED
        rejected = len(CONTROLS)
    print(json.dumps({'status': 'passed', 'cases': count, 'resultRowsPerCase': len(RESULT_ROWS), 'failures': 0, 'rejectedControls': rejected,
                      'distanceToleranceM': .0005, 'angleToleranceDegrees': .005, 'providerCalls': 0}))
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
