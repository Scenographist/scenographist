"""Independent stdlib triangle calculations and negative controls for #135.

Exit codes: 0 pass, 2 a case or result row is wrong (the JSON line names it),
3 the report cannot be read, 4 a negative control was accepted.

Two comparisons run, in this order, and both must pass:
1. `check`: authored oracles for the five named cases (unchanged).
2. `check_derived` (#495): every answer, evidence label, dependency list and
   blocked/missing list is derived again from the seven input rows of the same
   case by the code below, which shares nothing with the TypeScript inspector.
   Each row's label and unit must be the one in the fixed tables below, and a
   measured input needs a survey, manufacturer or drawing source and a reference.
3. `check_inputs`: the seven input rows of each case against the authored
   fixture (tests/fixtures/experience/av.ts and script/evaluate-av-inspector.ts),
   written out again here, so an input cannot be edited together with the
   results that follow from it.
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
INPUT_IDS = ('screenWidthM', 'screenHeightM', 'screenPlacement', 'lensThrowRatio', 'lensPosition', 'viewerEye', 'ceilingHeightM')
_PROJECTION = ('screenWidthM', 'screenHeightM', 'screenPlacement', 'lensThrowRatio', 'lensPosition')
_VIEW = ('screenWidthM', 'screenHeightM', 'screenPlacement', 'viewerEye')
# The inputs each answer is made from. Written out here, not read from the report.
DEPENDS = {
    'throwDistanceMinM': ('screenWidthM', 'lensThrowRatio'),
    'throwDistanceMaxM': ('screenWidthM', 'lensThrowRatio'),
    'lensNormalDistanceM': _PROJECTION,
    'lensWithinThrowRange': _PROJECTION,
    'lensCeilingClearanceM': ('ceilingHeightM', 'lensPosition'),
    'screenTopCeilingClearanceM': ('ceilingHeightM', 'screenWidthM', 'screenHeightM', 'screenPlacement'),
    'viewerDistanceM': _VIEW,
    'viewerSide': _VIEW,
    'viewerIncidenceDeg': _VIEW,
    'viewerHorizontalSpanDeg': _VIEW,
    'viewerVerticalSpanDeg': _VIEW,
}
# Fixed text of every row: id -> (label, unit). A relabelled or re-united row is a changed answer.
RESULT_TEXT = {
    'throwDistanceMinM': ('Throw distance, shortest', 'm'),
    'throwDistanceMaxM': ('Throw distance, longest', 'm'),
    'lensNormalDistanceM': ('Lens to screen plane', 'm'),
    'lensWithinThrowRange': ('Lens within throw range', 'yes/no'),
    'lensCeilingClearanceM': ('Ceiling above lens', 'm'),
    'screenTopCeilingClearanceM': ('Ceiling above screen top', 'm'),
    'viewerDistanceM': ('Viewer to screen centre', 'm'),
    'viewerSide': ('Viewer side of screen', 'front/back/coplanar'),
    'viewerIncidenceDeg': ('Viewing angle off the screen axis', 'degrees'),
    'viewerHorizontalSpanDeg': ('Horizontal angle the screen fills', 'degrees'),
    'viewerVerticalSpanDeg': ('Vertical angle the screen fills', 'degrees'),
}
INPUT_TEXT = {
    'screenWidthM': ('Screen width', 'm'),
    'screenHeightM': ('Screen height', 'm'),
    'screenPlacement': ('Screen placement', 'm, degrees'),
    'lensThrowRatio': ('Lens throw ratio', 'ratio'),
    'lensPosition': ('Lens position', 'm'),
    'viewerEye': ('Viewer eye position', 'm'),
    'ceilingHeightM': ('Ceiling height', 'm'),
}
ASSUMED_SOURCES = {'survey', 'manufacturer', 'drawing', 'estimate', 'generated'}
MEASURED_SOURCES = {'survey', 'manufacturer', 'drawing'}  # an estimate or generated value is never a measurement


def _placement(roll=0):
    return {'position': {'x': 0, 'y': 2, 'z': 0}, 'rotationDegrees': {'x': 0, 'y': 0, 'z': roll}}


# The authored inputs of each case: id -> (state, source, value). Written out
# from the fixture, not read from the report or imported from the application.
_AUTHORED = {
    'screenWidthM': ('measured', 'survey', 4),
    'screenHeightM': ('measured', 'survey', 2.25),
    'screenPlacement': ('measured', 'survey', _placement()),
    'lensThrowRatio': ('measured', 'manufacturer', {'min': 1.5, 'max': 2}),
    'lensPosition': ('measured', 'survey', {'x': 0, 'y': 2, 'z': 7}),
    'viewerEye': ('measured', 'survey', {'x': 0, 'y': 1.2, 'z': 6}),
    'ceilingHeightM': ('assumed', 'estimate', 3.2),
}
AUTHORED_INPUTS = {
    'known': _AUTHORED,
    'missing': _AUTHORED | {'lensThrowRatio': ('missing', None, None)},
    # A visual-only screen object: its size and placement are generated, so never measured.
    'generated': _AUTHORED | {'screenWidthM': ('assumed', 'generated', 4), 'screenHeightM': ('assumed', 'generated', 2.25),
                              'screenPlacement': ('assumed', 'generated', _placement())},
    'rolled': _AUTHORED | {'screenPlacement': ('measured', 'survey', _placement(90))},
    # The scene screen was widened to 5 m after the 4 m measurement, so the width is a drawing value.
    'changed': _AUTHORED | {'screenWidthM': ('assumed', 'drawing', 5)},
}
ANGLE_ROWS = {'viewerIncidenceDeg', 'viewerHorizontalSpanDeg', 'viewerVerticalSpanDeg'}
DISTANCE_TOLERANCE_M, ANGLE_TOLERANCE_DEG, RANGE_TOLERANCE_M, ON_AXIS_TOLERANCE_M = .0005, .005, 1e-9, 1e-8


class CheckFailed(Exception):
    """A named case/row failure. Carries ids and a fixed reason only, never report values."""

    def __init__(self, reason, case=None, row=None, input_id=None):
        super().__init__(reason)
        self.reason, self.case, self.row, self.input = reason, case, row, input_id

    def public(self):
        out = {'case': self.case, 'row': self.row, 'reason': self.reason}
        if self.input is not None:
            out['input'] = self.input
        return out


def require(ok, reason, case=None, row=None, input_id=None):
    if not ok:
        raise CheckFailed(reason, case, row, input_id)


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


def _number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def _vector(value, keys=('x', 'y', 'z')):
    return isinstance(value, dict) and set(value) == set(keys) and all(_number(value[k]) for k in keys)


def _input_value_ok(key, value):
    if key in ('screenWidthM', 'screenHeightM', 'ceilingHeightM'):
        return _number(value) and value > 0
    if key == 'lensThrowRatio':
        return _vector(value, ('min', 'max')) and 0 < value['min'] <= value['max']
    if key == 'screenPlacement':
        return isinstance(value, dict) and set(value) == {'position', 'rotationDegrees'} and _vector(value['position']) and _vector(value['rotationDegrees'])
    return _vector(value)


def _world_to_screen(point, placement):
    """A world point in the screen's own axes (x right, y up, z out of the front).

    The scene turns a local vector about X, then Y, then Z, so the columns of
    that matrix are the screen axes in the world, and the local coordinate of a
    point is its offset from the screen centre measured along each axis.
    """
    a, b, c = (math.radians(placement['rotationDegrees'][k]) for k in ('x', 'y', 'z'))
    ca, sa, cb, sb, cc, sc = math.cos(a), math.sin(a), math.cos(b), math.sin(b), math.cos(c), math.sin(c)
    axes = ((cc * cb, sc * cb, -sb),
            (cc * sb * sa - sc * ca, sc * sb * sa + cc * ca, cb * sa),
            (cc * sb * ca + sc * sa, sc * sb * ca - cc * sa, cb * ca))
    offset = [point[k] - placement['position'][k] for k in ('x', 'y', 'z')]
    return tuple(sum(o * e for o, e in zip(offset, axis)) for axis in axes), axes


def _span(offset, half, depth):
    return math.degrees(abs(math.atan2(half - offset, depth) - math.atan2(-half - offset, depth)))


def derive(row, v):
    """One answer from the input values `v` (id -> value); every input the row needs is present."""
    if row in ('throwDistanceMinM', 'throwDistanceMaxM'):
        return v['screenWidthM'] * v['lensThrowRatio']['min' if row == 'throwDistanceMinM' else 'max']
    if row == 'lensCeilingClearanceM':
        return v['ceilingHeightM'] - v['lensPosition']['y']
    width, height, placement = v['screenWidthM'], v['screenHeightM'], v['screenPlacement']
    if row == 'screenTopCeilingClearanceM':
        _, (right, up, _front) = _world_to_screen(placement['position'], placement)
        top = placement['position']['y'] + abs(right[1]) * width / 2 + abs(up[1]) * height / 2
        return v['ceilingHeightM'] - top
    if row in ('lensNormalDistanceM', 'lensWithinThrowRange'):
        (x, y, z), _ = _world_to_screen(v['lensPosition'], placement)
        if row == 'lensNormalDistanceM':
            return abs(z)
        if math.hypot(x, y) > ON_AXIS_TOLERANCE_M or z == 0:
            return None  # off the screen axis: the simple ratio does not apply
        ratio = v['lensThrowRatio']
        return width * ratio['min'] - RANGE_TOLERANCE_M <= abs(z) <= width * ratio['max'] + RANGE_TOLERANCE_M
    (x, y, z), _ = _world_to_screen(v['viewerEye'], placement)
    distance = math.sqrt(x * x + y * y + z * z)
    if row == 'viewerDistanceM':
        return distance
    if row == 'viewerSide':
        return 'front' if z > 0 else 'back' if z < 0 else 'coplanar'
    if row == 'viewerIncidenceDeg':
        return math.degrees(math.acos(max(-1, min(1, z / distance)))) if distance else None
    if z == 0:
        return None
    return _span(x, width / 2, abs(z)) if row == 'viewerHorizontalSpanDeg' else _span(y, height / 2, abs(z))


def _same(row, reported, derived):
    if derived is None or isinstance(derived, (bool, str)):
        return type(reported) is type(derived) and reported == derived
    return _number(reported) and abs(reported - derived) <= (ANGLE_TOLERANCE_DEG if row in ANGLE_ROWS else DISTANCE_TOLERANCE_M)


def check_derived(data):
    """#495: derive each case's answers from its own inputs and compare every row."""
    require(isinstance(data, dict) and isinstance(data.get('cases'), list), 'report is not an object')
    for case in data['cases']:
        name, report = (case.get('id'), case.get('report')) if isinstance(case, dict) else (None, None)
        require(isinstance(report, dict), 'case has no report', name)
        inputs = {}
        for item in report.get('inputs') if isinstance(report.get('inputs'), list) else []:
            key = item.get('id') if isinstance(item, dict) else None
            require(key in INPUT_IDS, 'unexpected input id', name)
            require(key not in inputs, 'duplicate input id', name, None, key)
            inputs[key] = item
        for key in INPUT_IDS:
            require(key in inputs, 'missing input id', name, None, key)
            item = inputs[key]
            state = item.get('state')
            require(state in {'measured', 'assumed', 'missing'}, 'input state is not measured, assumed or missing', name, None, key)
            require((item.get('label'), item.get('unit')) == INPUT_TEXT[key], 'input label or unit differs from the fixed table', name, None, key)
            if state == 'missing':
                require(item.get('value') is None, 'missing input has a value', name, None, key)
                require(item.get('source') is None and item.get('reference') is None, 'missing input has a source or reference', name, None, key)
            else:
                require(_input_value_ok(key, item.get('value')), 'input value is not usable', name, None, key)
                source = item.get('source')
                require(not (state == 'measured' and source in {'generated', 'estimate'}),
                        'generated or estimated input labelled measured', name, None, key)
                require(isinstance(source, str) and source in (MEASURED_SOURCES if state == 'measured' else ASSUMED_SOURCES),
                        'measured input without a measured source' if state == 'measured' else 'input source is not a known source', name, None, key)
                reference = item.get('reference')
                require(isinstance(reference, str) and reference.strip() != '', 'input has no reference', name, None, key)
        values = {key: item.get('value') for key, item in inputs.items()}
        results = report.get('results')
        require(isinstance(results, list), 'result rows are not a list', name)
        seen = set()
        for row in results:
            key = row.get('id') if isinstance(row, dict) else None
            require(key in DEPENDS, 'unexpected result row', name, key if isinstance(key, str) else None)
            require(key not in seen, 'duplicate result row id', name, key)
            seen.add(key)
            require((row.get('label'), row.get('unit')) == RESULT_TEXT[key], 'result label or unit differs from the fixed table', name, key)
            needs = DEPENDS[key]
            # Dependencies first: everything below is judged against the inputs the row must use.
            require(row.get('inputs') == list(needs), 'result does not depend on its required inputs', name, key)
            absent = [i for i in needs if inputs[i]['state'] == 'missing']
            if absent:
                require(row.get('evidence') == 'blocked' and row.get('value') is None, 'required input is missing so the result must be blocked', name, key)
                require(row.get('missing') == absent, 'blocked result does not name its missing inputs', name, key)
                continue
            require(row.get('missing') == [], 'result names a missing input that is present', name, key)
            all_measured = all(inputs[i]['state'] == 'measured' for i in needs)
            require(row.get('evidence') != 'measured' or all_measured, 'measured result without measured inputs', name, key)
            require(row.get('evidence') == ('measured' if all_measured else 'assumed'), 'evidence label does not follow the inputs', name, key)
            require(_same(key, row.get('value'), derive(key, values)), 'value differs from the answer derived from the inputs', name, key)
        for key in DEPENDS:
            require(key in seen, 'missing result row', name, key)
        blocked = {i: [k for k in DEPENDS if i in DEPENDS[k]] for i in INPUT_IDS if inputs[i]['state'] == 'missing'}
        listed = report.get('unresolved')
        require(isinstance(listed, list) and all(isinstance(q, dict) for q in listed)
                and [(q.get('input'), q.get('blocks')) for q in listed] == [(i, blocks) for i, blocks in blocked.items()],
                'unresolved questions do not match the missing inputs', name)
    return len(data['cases']) * len(DEPENDS)


def _same_input(reported, authored):
    if isinstance(authored, dict):
        return isinstance(reported, dict) and set(reported) == set(authored) and all(_same_input(reported[k], authored[k]) for k in authored)
    if authored is None:
        return reported is None
    return _number(reported) and abs(reported - authored) <= RANGE_TOLERANCE_M


def check_inputs(data):
    """The seven inputs of each case against the authored fixture, so inputs and results cannot be edited together."""
    require(isinstance(data, dict) and isinstance(data.get('cases'), list), 'report is not an object')
    compared = 0
    for case in data['cases']:
        name, report = (case.get('id'), case.get('report')) if isinstance(case, dict) else (None, None)
        require(isinstance(name, str) and name in AUTHORED_INPUTS, 'unexpected case', name if isinstance(name, str) else None)
        rows = report.get('inputs') if isinstance(report, dict) else None
        require(isinstance(rows, list) and all(isinstance(i, dict) for i in rows), 'expected 7 inputs', name)
        require([i.get('id') for i in rows] == list(INPUT_IDS), 'inputs are not the seven authored inputs in order', name)
        for item in rows:
            state, source, value = AUTHORED_INPUTS[name][item['id']]
            require((item.get('state'), item.get('source')) == (state, source), 'input state or source differs from the authored case', name, None, item['id'])
            require(_same_input(item.get('value'), value), 'input value differs from the authored case', name, None, item['id'])
            compared += 1
    return compared


def check_all(data):
    """All comparisons; the authored oracles first, then the derivation from inputs, then the inputs themselves."""
    count = check(data)
    check_derived(data)
    check_inputs(data)
    return count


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


def _duplicate_input(d):
    inputs = d['cases'][0]['report']['inputs']
    inputs[-1] = copy.deepcopy(inputs[0])  # still seven rows, but the ceiling is gone and the width is twice


def _move_viewer_with_results(d):
    """The viewer moved 1 m sideways and the five viewer rows worked out again: consistent, but not the authored case."""
    report = next(c for c in d['cases'] if c['id'] == 'rolled')['report']
    values = {i['id']: i['value'] for i in report['inputs']}
    values['viewerEye']['x'] += 1
    for row in report['results']:
        if 'viewerEye' in DEPENDS[row['id']]:
            row['value'] = derive(row['id'], values)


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
    # #495: these were accepted before each answer was derived from its inputs.
    ('out of range lens reported in range', lambda d: _row(d, 'changed', 'lensWithinThrowRange').update(value=True),
     ('changed', 'lensWithinThrowRange', 'value differs from the answer derived from the inputs')),
    ('unchecked value changed', lambda d: _row(d, 'rolled', 'viewerVerticalSpanDeg').update(value=20.888),
     ('rolled', 'viewerVerticalSpanDeg', 'value differs from the answer derived from the inputs')),
    ('assumed input reported measured', lambda d: _row(d, 'known', 'lensCeilingClearanceM').update(evidence='measured'),
     ('known', 'lensCeilingClearanceM', 'measured result without measured inputs')),
    ('measured inputs reported assumed', lambda d: _row(d, 'known', 'viewerSide').update(evidence='assumed'),
     ('known', 'viewerSide', 'evidence label does not follow the inputs')),
    ('duplicated input', _duplicate_input, ('known', None, 'duplicate input id')),
    ('missing lens reported measured', lambda d: _row(d, 'missing', 'lensWithinThrowRange').update(value=True, evidence='measured'),
     ('missing', 'lensWithinThrowRange', 'required input is missing so the result must be blocked')),
    ('wrong dependency', lambda d: _row(d, 'known', 'throwDistanceMinM').update(inputs=['screenHeightM', 'lensThrowRatio']),
     ('known', 'throwDistanceMinM', 'result does not depend on its required inputs')),
    ('generated input reported measured', lambda d: d['cases'][2]['report']['inputs'][0].update(state='measured'),
     ('generated', None, 'generated or estimated input labelled measured')),
    # Review of #495: a changed unit or label, a measured input without a measured source, and inputs edited with their results.
    ('metres reported as feet', lambda d: _row(d, 'known', 'viewerDistanceM').update(unit='ft'),
     ('known', 'viewerDistanceM', 'result label or unit differs from the fixed table')),
    ('shortest throw labelled longest', lambda d: _row(d, 'rolled', 'throwDistanceMinM').update(label='Throw distance, longest'),
     ('rolled', 'throwDistanceMinM', 'result label or unit differs from the fixed table')),
    ('measured input with an unknown source', lambda d: d['cases'][0]['report']['inputs'][0].update(source='bogus'),
     ('known', None, 'measured input without a measured source')),
    ('measured input without a reference', lambda d: d['cases'][4]['report']['inputs'][5].update(reference=None),
     ('changed', None, 'input has no reference')),
    ('assumed ceiling relabelled measured', lambda d: d['cases'][2]['report']['inputs'][6].update(state='measured', source='survey'),
     ('generated', 'lensCeilingClearanceM', 'evidence label does not follow the inputs')),
    ('input and its results edited together', _move_viewer_with_results, ('rolled', None, 'input value differs from the authored case')),
]


def self_test(data):
    for name, mutate, expected in CONTROLS:
        corrupted = copy.deepcopy(data)
        mutate(corrupted)
        try:
            check_all(corrupted)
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
        count = check_all(data)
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
                      'derivedFromInputs': count * len(DEPENDS),
                      'distanceToleranceM': .0005, 'angleToleranceDegrees': .005, 'providerCalls': 0}))
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
