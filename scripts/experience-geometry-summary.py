"""Public CI summary for the Experience geometry and AV self-tests (#133, #135).

Reads only the checkers' one-line JSON results and the step outcomes, and copies
allowlisted counts, ids and fixed reason strings. Nothing else from the
generated files reaches the summary. Usage:

  python scripts/experience-geometry-summary.py <results-dir> \
      --stage geometry-evaluate=<outcome> --stage geometry-check=<outcome> \
      --stage av-evaluate=<outcome> --stage av-check=<outcome> \
      --stage mutation-controls=<outcome> [--markdown]
"""
import argparse
import json
import re
from pathlib import Path

STAGES = ('geometry-evaluate', 'geometry-check', 'av-evaluate', 'av-check', 'mutation-controls')
OUTCOMES = {'success', 'failure', 'cancelled', 'skipped'}
GEOMETRY_KEYS = ('fixtures', 'materialFixtures', 'files', 'failures', 'rejectedNegativeControls', 'routesCompared', 'equipmentRowsJoined')
AV_KEYS = ('status', 'cases', 'resultRowsPerCase', 'failures', 'rejectedControls', 'derivedFromInputs', 'providerCalls', 'distanceToleranceM', 'angleToleranceDegrees')
AV_INPUTS = {'screenWidthM', 'screenHeightM', 'screenPlacement', 'lensThrowRatio', 'lensPosition', 'viewerEye', 'ceilingHeightM'}
MUTATION_KEYS = ('mutations', 'rejected', 'acceptedByAuthoredOraclesAlone', 'extraMutations', 'extraRejected')
AV_IDS = {'known', 'missing', 'generated', 'rolled', 'changed', 'throwDistanceMinM', 'throwDistanceMaxM', 'lensNormalDistanceM',
          'lensWithinThrowRange', 'lensCeilingClearanceM', 'screenTopCeilingClearanceM', 'viewerDistanceM', 'viewerSide',
          'viewerIncidenceDeg', 'viewerHorizontalSpanDeg', 'viewerVerticalSpanDeg'}
GEOMETRY_FIXTURES = {'authored-museum', 'authored-immersive-installation', 'authored-exhibition', 'authored-festival',
                     'authored-experiential-retail', 'authored-material-assembly'}
GEOMETRY_FILES = {'geometry-analysis.json', 'exhibition-layout.json', 'graphics.csv', 'av-equipment.csv', 'installation-components.csv',
                  'experience-zones.csv', 'visitor-routes.csv', 'material-assignments.csv', 'README.txt'}
GEOMETRY_ERRORS = {'AssertionError', 'ValueError', 'KeyError', 'FileNotFoundError', 'Error', 'Mismatch', 'IndexError', 'TypeError'}
REASON = re.compile(r'^[a-z][a-z ,]{0,79}$')
AV_STATUS = {'passed', 'failed', 'unreadable', 'control-accepted'}

PROVED = [
    'Five authored offline layouts (museum, immersive installation, exhibition, festival, experiential retail) and one material hierarchy, recomputed by an independent stdlib reader: route lengths, zone and venue areas in metres and square metres, CSV row counts, unknown power kept unknown, visual-only provenance and material inheritance.',
    'Five authored AV cases recomputed from triangle geometry: throw range, ceiling clearance and viewer angles within the stated tolerances; a missing lens blocks its results; generated or changed geometry stays assumed; every case and result row is present exactly once.',
    'Each checker rejects its negative controls (wrong area, units, invented power, missing file, wrong inheritance or provenance; wrong throw, blocked value, measured-as-generated, feet, wrong clearance, duplicate or missing case or row).',
    'A second comparison works every answer out again from its source: each AV value, evidence label and input list from the seven inputs of its case; each ordered waypoint, route distance and below-target width flag from the authored journey and scene; each equipment row joined to the installation and material schedules and to its scene object. The mutation controls alter the passing outputs 146 ways (changed values and labels, duplicated inputs, a missing lens labelled measured, reversed routes, inverted flags, equipment edits, a wrong route distance) and require every one to be rejected; the rejected count is taken from what the checkers did with each copy.',
]
NOT_PROVED = [
    'No provider, device, receiving application or site survey is used (0 provider calls). Values are authored fixtures, not measurements.',
    'Geometry is not a fire, egress, crowd, accessibility or structural assessment.',
    'Real venue dimensions, lens data and AV placement still need human site measurement and owner sign-off.',
]


def first_json_line(path):
    try:
        for line in Path(path).read_text(encoding='utf8').splitlines():
            line = line.strip()
            if line.startswith('{'):
                value = json.loads(line)
                return value if isinstance(value, dict) else None
    except (OSError, ValueError):
        return None
    return None


def scalar(value):
    return value if isinstance(value, (int, float, bool)) or value is None else None


def build(results, stages):
    geometry = first_json_line(results / 'geometry-check.json') or {}
    av = first_json_line(results / 'av-check.json') or {}
    summary = {'stages': {name: stages[name] if stages.get(name) in OUTCOMES else 'not reported' for name in STAGES},
               'geometry': {key: scalar(geometry.get(key)) for key in GEOMETRY_KEYS if key in geometry},
               'av': {key: scalar(av.get(key)) for key in AV_KEYS if key in av and key != 'status'}}
    if geometry.get('status') in AV_STATUS:
        summary['geometry']['status'] = geometry['status']
    if geometry.get('fixture') in GEOMETRY_FIXTURES:
        summary['geometry']['fixture'] = geometry['fixture']
    if geometry.get('file') in GEOMETRY_FILES:
        summary['geometry']['file'] = geometry['file']
    if isinstance(geometry.get('checkLine'), int) and not isinstance(geometry.get('checkLine'), bool):
        summary['geometry']['checkLine'] = geometry['checkLine']
    if geometry.get('error') in GEOMETRY_ERRORS:
        summary['geometry']['error'] = geometry['error']
    if isinstance(geometry.get('reason'), str) and REASON.match(geometry['reason']):
        summary['geometry']['reason'] = geometry['reason']
    if isinstance(geometry.get('control'), str) and REASON.match(geometry['control']):
        summary['geometry']['control'] = geometry['control']
    if av.get('status') in AV_STATUS:
        summary['av']['status'] = av['status']
    for key in ('case', 'row'):
        if av.get(key) in AV_IDS:
            summary['av'][key] = av[key]
    if av.get('input') in AV_INPUTS:
        summary['av']['input'] = av['input']
    if isinstance(av.get('reason'), str) and REASON.match(av['reason']):
        summary['av']['reason'] = av['reason']
    if isinstance(av.get('control'), str) and REASON.match(av['control']):
        summary['av']['control'] = av['control']
    mutation = first_json_line(results / 'mutation-controls.json') or {}
    summary['mutationControls'] = {key: mutation[key] for key in MUTATION_KEYS
                                   if isinstance(mutation.get(key), int) and not isinstance(mutation.get(key), bool)}
    if mutation.get('status') in AV_STATUS:
        summary['mutationControls']['status'] = mutation['status']
    summary['passed'] = (all(summary['stages'][s] == 'success' for s in STAGES)
                         and summary['geometry'].get('status') == 'passed' and summary['av'].get('status') == 'passed'
                         and summary['mutationControls'].get('status') == 'passed'
                         # The counts are measured per altered copy; a passed status with a copy accepted is not a pass.
                         and summary['mutationControls'].get('rejected') == summary['mutationControls'].get('mutations')
                         and summary['mutationControls'].get('extraRejected') == summary['mutationControls'].get('extraMutations'))
    return summary


def markdown(summary):
    s, g, a = summary['stages'], summary['geometry'], summary['av']
    lines = ['## Experience geometry and AV self-tests', '',
             '**Result: ' + ('passed' if summary['passed'] else 'failed') + '**', '',
             '| Stage | Outcome |', '| --- | --- |']
    lines += [f'| {name} | {s[name]} |' for name in STAGES]
    lines += ['', '| Check | Value |', '| --- | --- |']
    if g.get('status') in ('failed', 'control-accepted'):
        where = ' / '.join(str(g[k]) for k in ('fixture', 'file') if g.get(k)) or 'all fixtures'
        detail = f"check at scripts/check-experience-geometry.py:{g['checkLine']} ({g.get('error')})" if g.get('checkLine') else g.get('control') or 'see log'
        if g.get('reason'):
            detail = g['reason'] + '; ' + detail
        lines.append(f"| Geometry {g['status']} | {where}: {detail} |")
    elif g.get('status') == 'passed':
        lines.append(f"| Geometry fixtures / files | {g.get('fixtures')} + {g.get('materialFixtures')} material / {g.get('files')} |")
        lines.append(f"| Geometry negative controls rejected | {g.get('rejectedNegativeControls')} |")
        lines.append(f"| Routes / equipment rows compared with the source scene | {g.get('routesCompared')} / {g.get('equipmentRowsJoined')} |")
    else:
        lines.append('| Geometry readback | no result |')
    if a.get('status') == 'passed':
        lines.append(f"| AV cases x result rows | {a.get('cases')} x {a.get('resultRowsPerCase')} |")
        lines.append(f"| AV negative controls rejected | {a.get('rejectedControls')} |")
        lines.append(f"| AV answers derived again from inputs | {a.get('derivedFromInputs')} |")
        lines.append(f"| Tolerance | {a.get('distanceToleranceM')} m, {a.get('angleToleranceDegrees')} deg |")
        lines.append(f"| Provider calls | {a.get('providerCalls')} |")
    elif a:
        where = ' / '.join(str(a[k]) for k in ('case', 'row', 'input') if a.get(k)) or 'report'
        lines.append(f"| AV {a.get('status', 'result')} | {where}: {a.get('reason') or a.get('control') or 'see log'} |")
    else:
        lines.append('| AV readback | no result |')
    m = summary['mutationControls']
    if m.get('status') == 'passed' and summary['passed']:
        lines.append(f"| Altered copies rejected | {m.get('rejected')} of {m.get('mutations')} ({m.get('acceptedByAuthoredOraclesAlone')} would pass the authored totals alone) |")
    elif m:
        lines.append(f"| Altered copies {m.get('status', 'result') if m.get('status') != 'passed' else 'result'} | {m.get('rejected')} of {m.get('mutations')} rejected; see log |")
    if 'extraMutations' in m:
        lines.append(f"| Further altered copies rejected (units, labels, input sources, inputs edited with results, conflict lists, route names, shared errors) | {m.get('extraRejected')} of {m.get('extraMutations')} |")
    else:
        lines.append('| Altered copies | no result |')
    lines += ['', '**What this run proved**', ''] + [f'- {x}' for x in PROVED]
    lines += ['', '**What it does not prove (needs human or device evidence)**', ''] + [f'- {x}' for x in NOT_PROVED]
    if not summary['passed']:
        lines += ['', 'Reproduce locally: `npm ci`, then the five commands in `.github/workflows/experience-geometry.yml`.',
                  'Each checker prints one JSON line: the geometry checker names the fixture, file and check line, the AV checker the case and row. The AV stages run even when the geometry stages fail.']
    return '\n'.join(lines) + '\n'


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('results')
    parser.add_argument('--stage', action='append', default=[])
    parser.add_argument('--markdown', action='store_true')
    args = parser.parse_args()
    stages = {}
    for item in args.stage:
        name, _, outcome = item.partition('=')
        stages[name] = outcome
    result = build(Path(args.results), stages)
    print(markdown(result) if args.markdown else json.dumps(result, indent=2))
