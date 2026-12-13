"""Mutation controls for the A/V and geometry checkers (#495, #496).

Takes the passing outputs the workflow has just produced, alters them 146 ways
and requires every altered copy to be rejected with its named reason:

  A/V report   55 changed values, 55 changed evidence labels, 5 duplicated
               inputs, 1 missing lens labelled measured
  layouts      7 reversed routes, 7 inverted width flags, 15 equipment edits,
               1 wrong museum route distance

It also counts how many altered copies the authored oracles alone accept
(`check` with its ten original controls, and `verify`: the whole of each
checker before these issues), and prints one JSON line with the totals. Synthetic authored fixtures only; no network.

`rejected` is counted, one altered copy at a time, from what the checkers did:
a copy counts only when the whole checker refuses it and the comparison under
test names the expected reason. Further classes outside the 146 (units and
labels, input sources, inputs edited with their results, conflict lists, route
names, errors shared by every schedule) are counted the same way under
`extraMutations` / `extraRejected`, and all of them must be rejected too.

  python -I scripts/test_experience_checkers.py <results-dir>

<results-dir> holds av-inspector.json and the authored-* folders written by
script/evaluate-av-inspector.ts and script/evaluate-experience-geometry.ts.
Without it the two evaluators are run into a temporary folder.
"""
import contextlib
import copy
import csv
import importlib.util
import io
import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve().parent


def load(filename):
    spec = importlib.util.spec_from_file_location(filename.replace('-', '_').removesuffix('.py'), HERE / filename)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


av = load('check-av-inspector.py')
geometry = load('check-experience-geometry.py')
summary = load('experience-geometry-summary.py')

RESULTS = None  # set in __main__ or built on demand
TOTALS = {'mutations': 0, 'rejected': 0, 'acceptedByAuthoredOraclesAlone': 0, 'extraMutations': 0, 'extraRejected': 0, 'classes': {}}
ISSUE_MUTATIONS = 146
FIXTURES = ['museum', 'immersive-installation', 'exhibition', 'festival', 'experiential-retail']

VALUE = 'value differs from the answer derived from the inputs'
BLOCK = 'required input is missing so the result must be blocked'
NOT_MEASURED = 'measured result without measured inputs'
LABEL = 'evidence label does not follow the inputs'
DUPLICATE = 'duplicate input id'
DEPENDENCY = 'result does not depend on its required inputs'
ACCEPTED_CONSISTENT_EDITS = 17  # of 34: what the authored oracles in `check` accept, the derivation accepting all 34
WAYPOINTS = 'ordered waypoints differ from the authored journey'
FLAG = 'below target flag does not follow the available width'
DISTANCE = 'route distance differs from the authored journey'
SIZE = 'equipment size differs from the source scene'
STALE = 'equipment id is not in the installation and material schedules'
PROXY = 'exact or visual proxy label differs from the source scene'
RESULT_TEXT = 'result label or unit differs from the fixed table'
INPUT_TEXT = 'input label or unit differs from the fixed table'
MEASURED_SOURCE = 'measured input without a measured source'
UNKNOWN_SOURCE = 'input source is not a known source'
NO_REFERENCE = 'input has no reference'
AUTHORED_STATE = 'input state or source differs from the authored case'
AUTHORED_VALUE = 'input value differs from the authored case'
CONFLICTS = 'route conflicts differ from the source scene'
NAME = 'route name differs from the authored journey'


def results():
    global RESULTS
    if RESULTS is None:
        RESULTS = Path(tempfile.mkdtemp(prefix='experience-baseline-'))
        repo = HERE.parent
        subprocess.run(['node', '--import', 'tsx', 'script/evaluate-experience-geometry.ts', str(RESULTS)], cwd=repo, check=True, stdout=subprocess.DEVNULL)
        with (RESULTS / 'av-inspector.json').open('w') as out:
            subprocess.run(['node', '--import', 'tsx', 'script/evaluate-av-inspector.ts'], cwd=repo, check=True, stdout=out)
    return RESULTS


def record(name, total, rejected, accepted_before, extra=False, totals=None):
    """Add one class to the totals. `rejected` is the number the checkers refused, counted by the caller."""
    totals = TOTALS if totals is None else totals
    if extra:
        totals['extraMutations'] += total
        totals['extraRejected'] += rejected
    else:
        totals['mutations'] += total
        totals['rejected'] += rejected
        totals['acceptedByAuthoredOraclesAlone'] += accepted_before
    totals['classes'][name] = {'mutations': total, 'rejected': rejected, 'acceptedByAuthoredOraclesAlone': accepted_before}


def complete(totals, successful):
    """Passed only when every test passed and every altered copy, of the 146 and of the extra classes, was rejected."""
    return bool(successful and totals['mutations'] == ISSUE_MUTATIONS and totals['rejected'] == ISSUE_MUTATIONS
                and totals['extraMutations'] > 0 and totals['extraRejected'] == totals['extraMutations'])


# ---- A/V report mutations ---------------------------------------------------

def av_rows(data):
    for case in data['cases']:
        for row in case['report']['results']:
            yield case['id'], row['id']


def av_row(data, case, row):
    report = next(c for c in data['cases'] if c['id'] == case)['report']
    return next(r for r in report['results'] if r['id'] == row)


def changed_values(base):
    """Every reported answer replaced by a different one of the same kind (a blocked answer gains one)."""
    for case, row in av_rows(base):
        data = copy.deepcopy(base)
        target = av_row(data, case, row)
        old = target['value']
        if old is None:
            target['value'], reason = (True if row == 'lensWithinThrowRange' else 0), BLOCK
        elif isinstance(old, bool):
            target['value'], reason = not old, VALUE
        elif isinstance(old, str):
            target['value'], reason = ('back' if old == 'front' else 'front'), VALUE
        else:
            target['value'], reason = old + 1, VALUE
        yield f'{case}/{row}', data, reason


def changed_evidence(base):
    """Every evidence label replaced: measured -> assumed, assumed or blocked -> measured."""
    for case, row in av_rows(base):
        data = copy.deepcopy(base)
        target = av_row(data, case, row)
        old = target['evidence']
        target['evidence'] = 'assumed' if old == 'measured' else 'measured'
        yield f'{case}/{row}', data, {'measured': LABEL, 'assumed': NOT_MEASURED, 'blocked': BLOCK}[old]


def duplicated_inputs(base):
    """One input row per case replaced by a copy of another: still seven rows, one id twice."""
    for index, case in enumerate(base['cases']):
        data = copy.deepcopy(base)
        inputs = data['cases'][index]['report']['inputs']
        inputs[(index + 3) % 7] = copy.deepcopy(inputs[(index + 5) % 7])
        yield case['id'], data, DUPLICATE


def missing_lens_measured(base):
    data = copy.deepcopy(base)
    av_row(data, 'missing', 'lensWithinThrowRange').update(value=True, evidence='measured')
    yield 'missing/lensWithinThrowRange', data, BLOCK


def changed_dependencies(base):
    """Extra to the 116: each result's input list loses its last id."""
    for case, row in av_rows(base):
        data = copy.deepcopy(base)
        av_row(data, case, row)['inputs'].pop()
        yield f'{case}/{row}', data, DEPENDENCY


def changed_units_and_labels(base):
    """Every result row once with another unit and once with the next row's label: 2 x 55."""
    for case, row in av_rows(base):
        data = copy.deepcopy(base)
        target = av_row(data, case, row)
        target['unit'] = 'ft' if target['unit'] == 'm' else 'm'
        yield f'{case}/{row} unit', data, RESULT_TEXT
        data = copy.deepcopy(base)
        rows = next(c for c in data['cases'] if c['id'] == case)['report']['results']
        index = next(i for i, r in enumerate(rows) if r['id'] == row)
        rows[index]['label'] = next(c for c in base['cases'] if c['id'] == case)['report']['results'][(index + 1) % len(rows)]['label']
        yield f'{case}/{row} label', data, RESULT_TEXT


def changed_input_text(base):
    """Every input row once with another unit and once with the next input's label: 2 x 35."""
    for c, case in enumerate(base['cases']):
        for i, item in enumerate(case['report']['inputs']):
            data = copy.deepcopy(base)
            data['cases'][c]['report']['inputs'][i]['unit'] = 'ft' if item['unit'] == 'm' else 'm'
            yield f"{case['id']}/{item['id']} unit", data, INPUT_TEXT
            data = copy.deepcopy(base)
            data['cases'][c]['report']['inputs'][i]['label'] = case['report']['inputs'][(i + 1) % 7]['label']
            yield f"{case['id']}/{item['id']} label", data, INPUT_TEXT


def unsourced_inputs(base):
    """Each measured input with an unknown source, with no source or reference, and with no reference; each assumed input with an unknown source."""
    for c, case in enumerate(base['cases']):
        for i, item in enumerate(case['report']['inputs']):
            edits = {'measured': [({'source': 'bogus'}, MEASURED_SOURCE), ({'source': None, 'reference': None}, MEASURED_SOURCE), ({'reference': None}, NO_REFERENCE)],
                     'assumed': [({'source': 'bogus'}, UNKNOWN_SOURCE)], 'missing': []}[item['state']]
            for change, reason in edits:
                data = copy.deepcopy(base)
                data['cases'][c]['report']['inputs'][i].update(change)
                yield f"{case['id']}/{item['id']} {'+'.join(change)}", data, reason


def _relabel_evidence(report):
    """Evidence of every unblocked result made to follow the (edited) input states, so the report stays self-consistent."""
    states = {i['id']: i['state'] for i in report['inputs']}
    for row in report['results']:
        if row['evidence'] != 'blocked':
            row['evidence'] = 'measured' if all(states[i] == 'measured' for i in row['inputs']) else 'assumed'


def ceiling_relabelled_measured(base):
    """The assumed ceiling height called a survey measurement, with the results that depend on it relabelled to match."""
    for c, case in enumerate(base['cases']):
        data = copy.deepcopy(base)
        report = data['cases'][c]['report']
        next(i for i in report['inputs'] if i['id'] == 'ceilingHeightM').update(state='measured', source='survey')
        _relabel_evidence(report)
        yield f"{case['id']}/ceilingHeightM", data, AUTHORED_STATE


def _nudge(key, value):
    if key in ('screenWidthM', 'screenHeightM', 'ceilingHeightM'):
        return value + 1
    if key == 'lensThrowRatio':
        return value | {'max': value['max'] + 1}
    if key == 'screenPlacement':
        return value | {'position': value['position'] | {'x': value['position']['x'] + 1}}
    return value | ({'z': value['z'] + 1} if key == 'lensPosition' else {'x': value['x'] + 1})


def inputs_edited_with_results(base):
    """Each present input moved by 1 and every result that depends on it worked out again: a consistent report of another case."""
    for c, case in enumerate(base['cases']):
        for i, item in enumerate(case['report']['inputs']):
            if item['state'] == 'missing':
                continue
            data = copy.deepcopy(base)
            report = data['cases'][c]['report']
            report['inputs'][i]['value'] = _nudge(item['id'], item['value'])
            values = {x['id']: x['value'] for x in report['inputs']}
            for row in report['results']:
                if item['id'] in row['inputs'] and row['evidence'] != 'blocked':
                    row['value'] = av.derive(row['id'], values)
            yield f"{case['id']}/{item['id']}", data, AUTHORED_VALUE


def av_outcome(function, data):
    try:
        function(data)
    except av.CheckFailed as failure:
        return failure
    return None


def old_command_accepts(data):
    """The command line as it was before #495: the authored oracles, then its ten controls run through them."""
    if av_outcome(av.check, data) is not None:
        return False
    for _, mutate, expected in av.CONTROLS[:10]:
        corrupted = copy.deepcopy(data)
        mutate(corrupted)
        failure = av_outcome(av.check, corrupted)
        if failure is None or (failure.case, failure.row, failure.reason) != expected:
            return False  # exit 4: a control was not rejected as expected
    return True


def av_rejected(data, reason, named_by='check_derived'):
    """Whether the checker as it stands refuses this copy and the comparison under test names the expected reason."""
    named = av_outcome(getattr(av, named_by), data)
    return av_outcome(av.check_all, data) is not None and named is not None and named.reason == reason


class AvInspector(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.base = json.loads((results() / 'av-inspector.json').read_text())

    def run_class(self, name, generator, count, accepted_before=None, named_by='check_derived', record_as=None, extra=False):
        """Returns (rejected, accepted by the pre-#495 command line), both counted copy by copy."""
        mutations = list(generator(self.base))
        self.assertEqual(len(mutations), count)
        self.assertEqual(len({json.dumps(data, sort_keys=True) for _, data, _ in mutations}), count, 'mutations are not distinct')
        accepted = rejected = 0
        for label, data, reason in mutations:
            accepted += old_command_accepts(data)
            rejected += av_rejected(data, reason, named_by)
            with self.subTest(mutation=f'{name}: {label}'):
                self.assertNotEqual(data, self.base)
                self.assertIsNotNone(av_outcome(av.check_all, data), 'altered copy passed')
                derived = av_outcome(getattr(av, named_by), data)
                self.assertIsNotNone(derived, 'altered copy passed the comparison under test')
                self.assertEqual(derived.reason, reason)
                self.assertEqual(derived.case, label.split('/')[0])
        if record_as:
            record(record_as, count, rejected, accepted, extra)
        self.assertEqual(rejected, count, 'not every altered copy was rejected')
        if accepted_before is not None:
            self.assertEqual(accepted, accepted_before, 'the authored oracles alone accept a different number than recorded')
        return rejected, accepted

    def test_baseline_passes(self):
        self.assertEqual(av.check(self.base), 5)
        self.assertEqual(av.check_derived(self.base), 55)
        self.assertEqual(av.check_all(self.base), 5)
        self.assertEqual(av.check_inputs(self.base), 35)
        self.assertIsNone(av.self_test(self.base))
        self.assertEqual(len(av.CONTROLS), 24)

    def test_55_changed_values_fail(self):
        self.run_class('value', changed_values, 55, accepted_before=34, record_as='av changed values')

    def test_55_changed_evidence_labels_fail(self):
        self.run_class('evidence', changed_evidence, 55, accepted_before=48, record_as='av changed evidence labels')

    def test_5_duplicated_inputs_fail(self):
        self.run_class('duplicate', duplicated_inputs, 5, accepted_before=5, record_as='av duplicated inputs')

    def test_missing_lens_labelled_measured_fails(self):
        self.run_class('missing lens', missing_lens_measured, 1, accepted_before=1, record_as='av missing lens labelled measured')

    def test_changed_dependency_ids_fail(self):
        self.assertEqual(self.run_class('dependency', changed_dependencies, 55, record_as='av changed dependency ids', extra=True), (55, 55))

    def test_110_changed_result_units_and_labels_fail(self):
        self.run_class('unit or label', changed_units_and_labels, 110, accepted_before=110, record_as='av changed result units and labels', extra=True)

    def test_70_changed_input_units_and_labels_fail(self):
        self.run_class('input unit or label', changed_input_text, 70, accepted_before=70, record_as='av changed input units and labels', extra=True)

    def test_measured_inputs_need_a_measured_source_and_a_reference(self):
        states = [i['state'] for case in self.base['cases'] for i in case['report']['inputs']]
        self.assertEqual((states.count('measured'), states.count('assumed'), states.count('missing')), (25, 9, 1))
        self.run_class('source', unsourced_inputs, 25 * 3 + 9, accepted_before=84, record_as='av inputs without a usable source or reference', extra=True)

    def test_ceiling_relabelled_measured_with_its_results_fails(self):
        mutations = list(ceiling_relabelled_measured(self.base))
        # Self-consistent: the derivation from the edited inputs accepts all five, and the authored oracle pins only two.
        self.assertEqual([av_outcome(av.check_derived, data) for _, data, _ in mutations], [None] * 5)
        self.assertEqual([av_outcome(av.check, data) is None for _, data, _ in mutations], [False, True, True, False, True])
        self.run_class('ceiling', ceiling_relabelled_measured, 5, named_by='check_inputs', record_as='av ceiling relabelled measured with its results', extra=True)

    def test_inputs_edited_together_with_their_results_fail(self):
        mutations = list(inputs_edited_with_results(self.base))
        # Self-consistent, so the derivation alone accepts every one; only the authored inputs refuse them.
        self.assertEqual([av_outcome(av.check_derived, data) for _, data, _ in mutations], [None] * 34)
        before = sum(av_outcome(av.check, data) is None for _, data, _ in mutations)
        self.assertEqual(before, ACCEPTED_CONSISTENT_EDITS)
        self.run_class('consistent', inputs_edited_with_results, 34, named_by='check_inputs', record_as='av inputs edited with their results', extra=True)

    def test_rejected_count_is_measured_not_assumed(self):
        # With the derivation switched off, nothing may be counted as rejected, and the run may not be reported as passed.
        with mock.patch.object(av, 'check_derived', lambda data: 55):
            counted = sum(av_rejected(data, reason) for _, data, reason in changed_values(self.base))
        self.assertEqual(counted, 0)
        self.assertEqual(sum(av_rejected(data, reason) for _, data, reason in changed_values(self.base)), 55)
        totals = {'mutations': 0, 'rejected': 0, 'acceptedByAuthoredOraclesAlone': 0, 'extraMutations': 0, 'extraRejected': 0, 'classes': {}}
        record('a', 146, 116, 118, totals=totals)
        record('b', 10, 10, 0, extra=True, totals=totals)
        self.assertEqual((totals['mutations'], totals['rejected'], totals['classes']['a']['rejected']), (146, 116, 116))
        self.assertFalse(complete(totals, True))
        totals['rejected'] = 146
        self.assertTrue(complete(totals, True))
        self.assertFalse(complete(totals, False))
        self.assertFalse(complete(totals | {'extraRejected': 9}, True))

    def test_issue_example_five_metre_screen_at_seven_metres(self):
        # 5 m x ratios 1.5 to 2 needs 7.5 to 10 m; the lens is at 7 m, so "in range" is wrong.
        inputs = {i['id']: i['value'] for i in next(c for c in self.base['cases'] if c['id'] == 'changed')['report']['inputs']}
        self.assertEqual((inputs['screenWidthM'], inputs['lensThrowRatio'], inputs['lensPosition']['z']), (5, {'min': 1.5, 'max': 2}, 7))
        self.assertEqual([av.derive(r, inputs) for r in ('throwDistanceMinM', 'throwDistanceMaxM', 'lensNormalDistanceM', 'lensWithinThrowRange')], [7.5, 10, 7, False])
        data = copy.deepcopy(self.base)
        av_row(data, 'changed', 'lensWithinThrowRange')['value'] = True
        self.assertTrue(old_command_accepts(data))
        failure = av_outcome(av.check_all, data)
        self.assertEqual((failure.case, failure.row, failure.reason), ('changed', 'lensWithinThrowRange', VALUE))

    def test_derivation_is_checked_against_hand_worked_answers(self):
        # Worked by hand, not read from the report: a screen yawed 90 degrees faces +X.
        v = {'screenWidthM': 2, 'screenHeightM': 1, 'ceilingHeightM': 3, 'lensThrowRatio': {'min': 1, 'max': 2},
             'screenPlacement': {'position': {'x': 1, 'y': 1.5, 'z': 0}, 'rotationDegrees': {'x': 0, 'y': 90, 'z': 0}},
             'lensPosition': {'x': 4, 'y': 1.5, 'z': 0}, 'viewerEye': {'x': 1 + 3 ** .5, 'y': 1.5, 'z': -1}}
        self.assertAlmostEqual(av.derive('lensNormalDistanceM', v), 3)
        self.assertIs(av.derive('lensWithinThrowRange', v), True)
        self.assertAlmostEqual(av.derive('screenTopCeilingClearanceM', v), 1)
        self.assertAlmostEqual(av.derive('viewerDistanceM', v), 2)
        self.assertAlmostEqual(av.derive('viewerIncidenceDeg', v), 30)
        self.assertEqual(av.derive('viewerSide', v), 'front')
        v['lensPosition'] = {'x': 4, 'y': 1.6, 'z': 0}
        self.assertIsNone(av.derive('lensWithinThrowRange', v))
        v['viewerEye'] = {'x': -1, 'y': 1.5, 'z': 0}
        self.assertEqual(av.derive('viewerSide', v), 'back')

    def test_command_line_exits_non_zero_and_summary_reports_the_failure(self):
        script = HERE / 'check-av-inspector.py'
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            _, data, _ = next(duplicated_inputs(self.base))
            (root / 'av-inspector.json').write_text(json.dumps(data))
            done = subprocess.run([sys.executable, '-I', str(script), str(root / 'av-inspector.json'), '--self-test'], capture_output=True, text=True)
            self.assertEqual(done.returncode, 2)
            line = json.loads(done.stdout)
            self.assertEqual((line['status'], line['case'], line['reason']), ('failed', 'known', DUPLICATE))
            (root / 'av-check.json').write_text(done.stdout)
            stages = {name: 'success' for name in summary.STAGES} | {'av-check': 'failure'}
            text = summary.markdown(summary.build(root, stages))
            self.assertIn('**Result: failed**', text)
            self.assertIn('| av-check | failure |', text)
            self.assertIn(DUPLICATE, text)
        good = subprocess.run([sys.executable, '-I', str(script), str(results() / 'av-inspector.json'), '--self-test'], capture_output=True, text=True)
        self.assertEqual(good.returncode, 0)
        self.assertEqual(json.loads(good.stdout)['status'], 'passed')


# ---- layout mutations -------------------------------------------------------

def edit_json(path, change):
    data = json.loads(path.read_text())
    change(data)
    path.write_text(json.dumps(data, indent=2) + '\n')


def edit_csv(path, change):
    """Rewrite in the schedule writer's own format: every cell quoted, CRLF rows."""
    with path.open(newline='') as stream:
        reader = csv.DictReader(stream, strict=True)
        fields, rows = reader.fieldnames, list(reader)
    change(rows)
    with path.open('w', newline='') as stream:
        writer = csv.DictWriter(stream, fieldnames=fields, quoting=csv.QUOTE_ALL, lineterminator='\r\n')
        writer.writeheader()
        writer.writerows(rows)


def routes_of(name):
    return json.loads((results() / f'authored-{name}' / 'exhibition-layout.json').read_text())['routes']


def reverse_layout(index):
    return lambda d: edit_json(d / 'exhibition-layout.json', lambda j: j['routes'][index]['points'].reverse())


def reverse_analysis(index):
    def change(j):
        waypoints = j['journeys']['routes'][index]['waypoints']
        for waypoint, position in zip(waypoints, [w['position'] for w in reversed(waypoints)]):
            waypoint['position'] = position  # index and chainage stay, so the length is unchanged
    return lambda d: edit_json(d / 'geometry-analysis.json', change)


def both(*changes):
    return lambda d: [change(d) for change in changes]


def reversed_routes():
    for name in FIXTURES:
        for index, route in enumerate(routes_of(name)):
            yield name, route['id'], both(reverse_layout(index), reverse_analysis(index)), WAYPOINTS


def reversed_in_one_file():
    """Extra to the 30: the reversal in the layout only, and in the analysis only."""
    for name in FIXTURES:
        for index, route in enumerate(routes_of(name)):
            yield name, route['id'] + ' layout', reverse_layout(index), WAYPOINTS
            yield name, route['id'] + ' analysis', reverse_analysis(index), WAYPOINTS


def inverted_width_flags():
    for name in FIXTURES:
        for index, route in enumerate(routes_of(name)):
            yield name, route['id'], (lambda d, i=index: edit_json(d / 'exhibition-layout.json', lambda j: j['routes'][i].update(underTarget=not j['routes'][i]['underTarget']))), FLAG


def screen(rows):
    return next(row for row in rows if row['Object ID'] == 'screen')


def equipment_edits():
    """Per layout: the 3 m screen becomes 30 m, its id goes stale, its visual proxy is relabelled exact."""
    for name in FIXTURES:
        yield name, 'screen 3 m to 30 m', lambda d: edit_csv(d / 'av-equipment.csv', lambda rows: screen(rows).update({'Width (m)': '30'})), SIZE
        yield name, 'stale id', lambda d: edit_csv(d / 'av-equipment.csv', lambda rows: screen(rows).update({'ID': 'e-screen-previous'})), STALE
        yield name, 'visual proxy as exact', lambda d: edit_csv(d / 'av-equipment.csv', lambda rows: screen(rows).update({'Provenance': 'exact'})), PROXY


def wrong_museum_distance():
    yield 'museum', 'route-0 18 m as 19 m', lambda d: edit_json(d / 'exhibition-layout.json', lambda j: j['routes'][0].update(lengthM=19)), DISTANCE


def shared_errors():
    """Extra to the 30: the same wrong value written to every schedule, so the schedules agree with each other."""
    def everywhere(column, value, material_column=None):
        def change(d):
            for filename in ('av-equipment.csv', 'installation-components.csv'):
                edit_csv(d / filename, lambda rows: screen(rows).update({column: value}))
            if material_column:
                edit_csv(d / 'material-assignments.csv', lambda rows: screen(rows).update({material_column: value}))
        return change
    for name in FIXTURES:
        yield name, 'size in every schedule', everywhere('Width (m)', '30'), SIZE
        yield name, 'object id in every schedule', everywhere('Object ID', 'screen-previous', 'Object ID'), 'equipment object id differs from the authored plan'
        yield name, 'equipment id in every schedule', everywhere('ID', 'e-screen-previous', 'Equipment ID'), 'installation schedule does not list the authored equipment'
        yield name, 'target width in the layout', lambda d: edit_json(d / 'exhibition-layout.json', lambda j: j['routes'][0].update(targetWidthM=0.5, underTarget=j['routes'][0]['centredCorridorWidthM'] < 0.5)), 'target width differs from the authored journey'
        yield name, 'available width in layout and schedule', both(
            lambda d: edit_json(d / 'exhibition-layout.json', lambda j: j['routes'][0].update(clearanceM=5, centredCorridorWidthM=10, underTarget=False)),
            lambda d: edit_csv(d / 'visitor-routes.csv', lambda rows: rows[0].update({'Centreline clearance (m)': '5', 'Centred corridor width (m)': '10'}))), 'available width differs from the source scene'
    assembly = ('graphics.csv', 'installation-components.csv')
    yield 'material-assembly', 'size in every schedule', lambda d: [edit_csv(d / f, lambda rows: rows[0].update({'Width (m)': '30'})) for f in assembly], SIZE
    yield 'material-assembly', 'item name in every schedule', lambda d: [edit_csv(d / f, lambda rows: rows[3].update({'Item': 'Another graphic'})) for f in assembly + ('material-assignments.csv',)], 'equipment row differs from the authored plan and scene'
    yield 'material-assembly', 'material key in the installation schedule only', lambda d: edit_csv(d / 'installation-components.csv', lambda rows: rows[0].update({'Material': 'root-wood'})), 'equipment row differs from the material schedule'


def edit_route(index, change):
    return lambda d: edit_json(d / 'geometry-analysis.json', lambda j: change(j['journeys']['routes'][index]))


def conflict_edits():
    """The per-object width evidence of each journey: widened, dropped, relabelled, or invented where there is none."""
    invented = {'objectId': 'stand', 'clearanceM': 0.5, 'corridorIntersects': True, 'centrelineIntersects': False, 'approximation': 'yaw box', 'provenance': 'exact'}
    for name in FIXTURES:
        analysis = json.loads((results() / f'authored-{name}' / 'geometry-analysis.json').read_text())
        for index, route in enumerate(analysis['journeys']['routes']):
            if not route['conflicts']:
                yield name, route['id'] + ' invented conflict', edit_route(index, lambda r: r['conflicts'].append(dict(invented))), CONFLICTS
                continue
            yield name, route['id'] + ' clear of every object', edit_route(index, lambda r: [c.update(clearanceM=9, corridorIntersects=False) for c in r['conflicts']]), CONFLICTS
            yield name, route['id'] + ' corridor flag inverted', edit_route(index, lambda r: r['conflicts'][0].update(corridorIntersects=not r['conflicts'][0]['corridorIntersects'])), CONFLICTS
            yield name, route['id'] + ' conflicts dropped', edit_route(index, lambda r: r['conflicts'].clear()), CONFLICTS
            yield name, route['id'] + ' provenance relabelled', edit_route(index, lambda r: r['conflicts'][0].update(provenance='visual only' if r['conflicts'][0]['provenance'] == 'exact' else 'exact')), CONFLICTS


def route_name_edits():
    for name in FIXTURES:
        for index, route in enumerate(routes_of(name)):
            yield name, route['id'] + ' layout', (lambda d, i=index: edit_json(d / 'exhibition-layout.json', lambda j: j['routes'][i].update(name='Another route'))), NAME
            yield name, route['id'] + ' schedule', (lambda d, i=index: edit_csv(d / 'visitor-routes.csv', lambda rows: rows[i].update({'Name': 'Another route'}))), NAME


def geometry_rejected(root, fixture, reason):
    """Whether the checker as it stands refuses this folder and the source comparison names the expected reason for this fixture."""
    named = geometry_outcome(geometry.verify_source, root)
    return (geometry_outcome(geometry.verify_all, root) is not None and named is not None and isinstance(named[0], geometry.Mismatch)
            and named[0].reason == reason and named[1]['fixture'] == f'authored-{fixture}')


def geometry_outcome(function, root):
    """None when accepted, else (exception, public failure line)."""
    try:
        function(root)
    except (AssertionError, ValueError, KeyError, IndexError, TypeError, FileNotFoundError, csv.Error) as error:
        return error, geometry.failure(error)
    return None


class ExperienceGeometry(unittest.TestCase):
    def run_class(self, name, generator, count, accepted_before=None, record_as=None, extra=False):
        """Returns (rejected, accepted by the authored totals alone), both counted copy by copy."""
        mutations = list(generator())
        self.assertEqual(len(mutations), count)
        accepted = rejected = 0
        for fixture, label, corrupt, reason in mutations:
            with self.subTest(mutation=f'{name}: {fixture} {label}'), tempfile.TemporaryDirectory(prefix='experience-mutation-') as temp:
                root = Path(temp) / 'results'
                shutil.copytree(results(), root, ignore=shutil.ignore_patterns('*-check.json', 'mutation-controls.json', 'public-summary.json'))
                (root / 'av-inspector.json').unlink(missing_ok=True)  # the readback counts the layout files only
                before = {p: p.read_bytes() for p in sorted(root.glob('*/*'))}
                corrupt(root / f'authored-{fixture}')
                self.assertNotEqual(before, {p: p.read_bytes() for p in sorted(root.glob('*/*'))}, 'the mutation changed nothing')
                accepted += geometry_outcome(geometry.verify, root) is None
                rejected += geometry_rejected(root, fixture, reason)
                self.assertIsNotNone(geometry_outcome(geometry.verify_all, root), 'altered copy passed')
                source = geometry_outcome(geometry.verify_source, root)
                self.assertIsNotNone(source, 'altered copy passed the source comparison')
                error, line = source
                self.assertIsInstance(error, geometry.Mismatch)
                self.assertEqual(error.reason, reason)
                self.assertEqual((line['status'], line['fixture'], line['reason']), ('failed', f'authored-{fixture}', reason))
                out = io.StringIO()
                with contextlib.redirect_stdout(out):
                    code = geometry.main([str(root), '--self-test'])
                self.assertEqual(code, 2)
                self.assertEqual(json.loads(out.getvalue())['status'], 'failed')
        if record_as:
            record(record_as, count, rejected, accepted, extra)
        self.assertEqual(rejected, count, 'not every altered copy was rejected')
        if accepted_before is not None:
            self.assertEqual(accepted, accepted_before, 'the authored totals alone accept a different number than recorded')
        return rejected, accepted

    def layouts(self):
        temp = tempfile.TemporaryDirectory(prefix='experience-baseline-copy-')
        self.addCleanup(temp.cleanup)
        root = Path(temp.name) / 'results'
        shutil.copytree(results(), root, ignore=lambda directory, names: [n for n in names if Path(directory) == results() and not n.startswith('authored-')])
        return root

    def test_baseline_passes(self):
        root = self.layouts()
        self.assertEqual(geometry.verify(root)['files'], 53)
        self.assertEqual(geometry.verify_source(root), {'routesCompared': 7, 'equipmentRowsJoined': 43})
        self.assertEqual(geometry.self_test(root), 15)

    def test_7_reversed_routes_fail(self):
        self.run_class('reversed', reversed_routes, 7, accepted_before=7, record_as='layout reversed routes')

    def test_7_inverted_width_flags_fail(self):
        self.run_class('flag', inverted_width_flags, 7, accepted_before=7, record_as='layout inverted width flags')

    def test_15_equipment_edits_fail(self):
        self.run_class('equipment', equipment_edits, 15, accepted_before=15, record_as='layout equipment edits')

    def test_wrong_museum_route_distance_fails(self):
        self.run_class('distance', wrong_museum_distance, 1, accepted_before=1, record_as='layout wrong museum route distance')

    def test_reversal_in_either_file_alone_fails(self):
        self.assertEqual(self.run_class('reversed one file', reversed_in_one_file, 14, record_as='layout reversal in one file', extra=True), (14, 14))

    def test_errors_shared_by_every_output_fail_against_the_source_scene(self):
        self.run_class('shared', shared_errors, 28, record_as='layout errors shared by every output', extra=True)

    def test_19_conflict_list_edits_fail(self):
        self.run_class('conflicts', conflict_edits, 19, accepted_before=19, record_as='layout conflict list edits', extra=True)

    def test_14_route_name_edits_fail(self):
        self.run_class('route name', route_name_edits, 14, accepted_before=14, record_as='layout route name edits', extra=True)

    def test_assembly_source_is_written_out_not_read_from_the_outputs(self):
        equipment, objects = geometry.assembly_source(geometry.SOURCE)
        self.assertEqual(list(equipment), ['item-0', 'item-1', 'item-2', 'item-3'])
        self.assertEqual([(e['objectId'], e['kind'], e['zoneId'], e['ratedWatts'], e['powerSource']) for e in equipment.values()],
                         [(key, 'graphics', None, None, 'unknown') for key in ('panel', 'inherited-panel', 'root-inherited', 'authored-child')])
        self.assertEqual([(o['name'], o['provenance'], o['material'], o['size']) for o in objects.values()],
                         [('panel', 'visual only', 'panel-finish', {'width': 2, 'depth': 0.05, 'height': 2.4}),
                          ('inherited-panel', 'visual only', 'panel-finish', {'width': 2, 'depth': 0.05, 'height': 2.4}),
                          ('root-inherited', 'visual only', 'root-wood', {'width': 2, 'depth': 0.05, 'height': 2.4}),
                          ('Arrival graphic', 'exact', None, {'width': 2, 'depth': 0.05, 'height': 2.4})])

    def test_conflicts_are_worked_out_from_the_scene_not_read_from_the_output(self):
        def box(key, z, provenance='exact', **more):
            return {'id': key, 'group': 'set', 'kind': 'box', 'visible': True, 'position': {'x': 0, 'y': 0, 'z': z}, 'rotation': {'x': 0, 'y': 0, 'z': 0},
                    'size': {'width': 2, 'depth': 2, 'height': 1}, 'provenance': provenance} | more
        route = [{'x': -5, 'z': 0}, {'x': 5, 'z': 0}]
        scene = [box('far', 3), box('near', 1.5, 'visual only'), box('edge', -2), box('across', 0.5), box('crowd', 0, group='people')]
        found = geometry.source_conflicts(route, 2, scene)  # half width 1 m: far is 2 m away, edge exactly 1 m
        self.assertEqual([(c['objectId'], c['corridorIntersects'], c['centrelineIntersects'], c['provenance']) for c in found],
                         [('near', True, False, 'visual only'), ('edge', False, False, 'exact'), ('across', True, True, 'exact')])
        self.assertEqual([c['clearanceM'] for c in found], [0.5, 1, 0])
        self.assertTrue(geometry.same_conflicts(json.loads(json.dumps(found)), found))
        self.assertFalse(geometry.same_conflicts(found[:2], found))
        self.assertFalse(geometry.same_conflicts([c | {'corridorIntersects': 1} for c in found], found))

    def test_rejected_count_is_measured_not_assumed(self):
        # With the source comparison switched off, no layout copy may be counted as rejected.
        counted = {}
        for label, patched in (('off', True), ('on', False)):
            counted[label] = 0
            for fixture, _, corrupt, reason in inverted_width_flags():
                with tempfile.TemporaryDirectory(prefix='experience-mutation-') as temp:
                    root = Path(temp) / 'results'
                    shutil.copytree(self.layouts(), root)
                    corrupt(root / f'authored-{fixture}')
                    if patched:
                        with mock.patch.object(geometry, 'verify_source', lambda root, source=None: {'routesCompared': 7, 'equipmentRowsJoined': 43}):
                            counted[label] += geometry_rejected(root, fixture, reason)
                    else:
                        counted[label] += geometry_rejected(root, fixture, reason)
        self.assertEqual(counted, {'off': 0, 'on': 7})

    def test_clearance_is_worked_out_from_the_scene_not_read_from_the_output(self):
        box = {'group': 'set', 'kind': 'box', 'visible': True, 'position': {'x': 0, 'y': 0, 'z': 3}, 'rotation': {'x': 0, 'y': 0, 'z': 0},
               'size': {'width': 2, 'depth': 2, 'height': 1}}
        route = [{'x': -5, 'z': 0}, {'x': 5, 'z': 0}]
        self.assertAlmostEqual(geometry.source_clearance(route, [box]), 2)
        self.assertEqual(geometry.source_clearance(route, [box | {'position': {'x': 0, 'y': 0, 'z': 0.5}}]), 0)
        turned = box | {'rotation': {'x': 0, 'y': 45, 'z': 0}}
        self.assertAlmostEqual(geometry.source_clearance(route, [turned]), 3 - 2 ** .5)
        self.assertIsNone(geometry.source_clearance(route, [box | {'group': 'people'}]))
        with self.assertRaises(geometry.Mismatch):
            geometry.source_clearance(route, [box | {'rotation': {'x': 10, 'y': 0, 'z': 0}}])

    def test_command_line_exits_non_zero_and_summary_reports_the_failure(self):
        script = HERE / 'check-experience-geometry.py'
        root = self.layouts()
        good = subprocess.run([sys.executable, '-I', str(script), str(root), '--self-test'], capture_output=True, text=True)
        self.assertEqual((good.returncode, json.loads(good.stdout)['status']), (0, 'passed'))
        edit_csv(root / 'authored-festival' / 'av-equipment.csv', lambda rows: screen(rows).update({'Width (m)': '30'}))
        done = subprocess.run([sys.executable, '-I', str(script), str(root), '--self-test'], capture_output=True, text=True)
        self.assertEqual(done.returncode, 2)
        (root / 'geometry-check.json').write_text(done.stdout)
        stages = {name: 'success' for name in summary.STAGES} | {'geometry-check': 'failure'}
        text = summary.markdown(summary.build(root, stages))
        self.assertIn('**Result: failed**', text)
        self.assertIn('| geometry-check | failure |', text)
        self.assertIn('authored-festival / av-equipment.csv: ' + SIZE, text)


if __name__ == '__main__':
    arguments = [a for a in sys.argv[1:] if not a.startswith('-')]
    if arguments:
        RESULTS = Path(arguments[0]).resolve()
        sys.argv.remove(arguments[0])
    program = unittest.main(exit=False)
    passed = complete(TOTALS, program.result.wasSuccessful())
    print(json.dumps({'status': 'passed' if passed else 'failed', **TOTALS}))
    sys.exit(0 if passed else 1)
