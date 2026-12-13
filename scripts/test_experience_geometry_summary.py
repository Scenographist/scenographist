"""The public geometry/AV summary copies allowlisted fields only (#133, #135)."""
import importlib.util
import json
import tempfile
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location('summary', Path(__file__).with_name('experience-geometry-summary.py'))
summary = importlib.util.module_from_spec(spec)
spec.loader.exec_module(summary)

INJECTED = 'PRIVATE-NOT-FOR-PUBLIC https://claude.ai/chat/secret#artboard-x'
STAGES = {name: 'success' for name in summary.STAGES}


MUTATIONS = {'status': 'passed', 'mutations': 146, 'rejected': 146, 'acceptedByAuthoredOraclesAlone': 118}


def run(geometry, av, stages=STAGES, mutations=MUTATIONS):
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        for name, value in [('geometry-check.json', geometry), ('av-check.json', av), ('mutation-controls.json', mutations)]:
            if value is not None:
                (root / name).write_text(value if isinstance(value, str) else json.dumps(value) + '\n')
        result = summary.build(root, stages)
        return result, summary.markdown(result)


class PublicSummary(unittest.TestCase):
    def test_passing_run_reports_counts(self):
        result, text = run({'status': 'passed', 'fixtures': 5, 'materialFixtures': 1, 'files': 53, 'failures': 0, 'rejectedNegativeControls': 6},
                           {'status': 'passed', 'cases': 5, 'resultRowsPerCase': 11, 'failures': 0, 'rejectedControls': 10, 'providerCalls': 0,
                            'distanceToleranceM': .0005, 'angleToleranceDegrees': .005})
        self.assertTrue(result['passed'])
        self.assertIn('| AV cases x result rows | 5 x 11 |', text)
        self.assertIn('What it does not prove (needs human or device evidence)', text)

    def test_failure_names_known_ids_only(self):
        result, text = run({'status': 'failed', 'fixture': 'authored-museum', 'file': 'graphics.csv', 'checkLine': 40, 'error': 'AssertionError'},
                           {'status': 'failed', 'case': 'known', 'row': 'viewerSide', 'reason': 'missing result row'})
        self.assertFalse(result['passed'])
        self.assertIn('known / viewerSide: missing result row', text)
        self.assertIn('authored-museum / graphics.csv: check at scripts/check-experience-geometry.py:40', text)

    def test_unlisted_or_injected_content_never_reaches_the_summary(self):
        geometry = {'status': INJECTED, 'fixture': INJECTED, 'file': INJECTED, 'checkLine': INJECTED, 'error': INJECTED, 'fixtures': INJECTED, 'extra': INJECTED}
        av = {'status': 'failed', 'case': INJECTED, 'row': INJECTED, 'reason': INJECTED, 'control': INJECTED, 'cases': [INJECTED], 'value': INJECTED}
        stages = {name: INJECTED for name in summary.STAGES}
        for g, a in [(geometry, av), (INJECTED, INJECTED), ('{"status": "' + INJECTED + '"', None)]:
            result, text = run(g, a, stages)
            self.assertNotIn('PRIVATE', json.dumps(result) + text)
            self.assertNotIn('claude.ai', json.dumps(result) + text)
            self.assertFalse(result['passed'])

    def test_source_comparison_failures_are_reported_with_their_fixed_reason(self):
        result, text = run({'status': 'failed', 'fixture': 'authored-museum', 'file': 'av-equipment.csv', 'checkLine': 200, 'error': 'Mismatch',
                            'reason': 'equipment size differs from the source scene'},
                           {'status': 'failed', 'case': 'known', 'row': None, 'input': 'screenWidthM', 'reason': 'duplicate input id'},
                           {**STAGES, 'geometry-check': 'failure', 'av-check': 'failure'})
        self.assertFalse(result['passed'])
        self.assertIn('**Result: failed**', text)
        self.assertIn('authored-museum / av-equipment.csv: equipment size differs from the source scene; check at', text)
        self.assertIn('(Mismatch)', text)
        self.assertIn('| AV failed | known / screenWidthM: duplicate input id |', text)

    def test_mutation_controls_must_pass_and_report_counts(self):
        good = ({'status': 'passed', 'fixtures': 5}, {'status': 'passed', 'cases': 5})
        result, text = run(*good)
        self.assertTrue(result['passed'])
        self.assertIn('| Altered copies rejected | 146 of 146 (118 would pass the authored totals alone) |', text)
        for mutations, stages in [({'status': 'failed', 'mutations': 146, 'rejected': 145}, {**STAGES, 'mutation-controls': 'failure'}),
                                  ({'status': 'failed', 'mutations': 146, 'rejected': 145}, STAGES), (None, STAGES),
                                  ({'status': INJECTED, 'mutations': INJECTED}, STAGES)]:
            result, text = run(*good, stages, mutations)
            self.assertFalse(result['passed'])
            self.assertIn('**Result: failed**', text)
            self.assertNotIn('PRIVATE', text)

    def test_mutation_counts_are_checked_not_trusted_from_the_status(self):
        good = ({'status': 'passed', 'fixtures': 5}, {'status': 'passed', 'cases': 5})
        counted = {**MUTATIONS, 'extraMutations': 433, 'extraRejected': 433}
        result, text = run(*good, STAGES, counted)
        self.assertTrue(result['passed'])
        self.assertIn('| 433 of 433 |', text)
        for wrong in ({**counted, 'rejected': 116}, {**counted, 'extraRejected': 358}):
            result, text = run(*good, STAGES, wrong)  # status says passed, the counts do not
            self.assertFalse(result['passed'])
            self.assertIn('**Result: failed**', text)
            self.assertNotIn('| Altered copies rejected | 116 of 146', text)
        self.assertIn('| Altered copies result | 116 of 146 rejected; see log |', run(*good, STAGES, {**counted, 'rejected': 116})[1])

    def test_missing_results_and_skipped_stages_are_reported_not_guessed(self):
        result, text = run(None, None, {'geometry-evaluate': 'failure', 'geometry-check': 'skipped'})
        self.assertEqual(result['stages']['av-check'], 'not reported')
        self.assertIn('| Geometry readback | no result |', text)
        self.assertIn('Reproduce locally', text)


if __name__ == '__main__':
    unittest.main()
