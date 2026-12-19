"""SCENO-INT-13 (#593): MVR, GDTF and receiver receipt collector.

Usage (after `node --import tsx scripts/mvr/generate.ts <dir>`):
  python -I scripts/intelligence/domain/mvr/collect.py <dir> --out <receipt.json> [--revision <sha>]

Two receiver lanes, kept apart:
  * parser-library: pymvr and pygdtf, driven by the existing independent
    checks in scripts/mvr/verify.py (reused, not copied), run here on each rig.
    The checker (verify.py) and the receivers (the two libraries) are named
    separately, with their pinned versions and hashes.
  * software-application: dated records already committed under
    docs/receiving/ from BlenderDMX runs. They are read, digested and
    recounted from their rows; Blender is not re-run here. A mismatch or loss
    the application showed stays a finding; it is not turned into a pass.
Physical consoles, luminaires and DMX output are never claimed (notRun).

Adversarial controls mutate one generated file each and must be rejected by
verify.py. A control that is not rejected is reported as a checker gap and
fails the receipt.
"""
import argparse
import hashlib
import importlib.metadata
import json
import re
import sys
import tempfile
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[4]
sys.path.insert(0, str(ROOT / 'scripts' / 'mvr'))
import verify  # noqa: E402  (scripts/mvr/verify.py)

SCHEMA = 'scenographist.mvr-receiver/1'
CHECKER_FILES = [
    'scripts/mvr/verify.py',
    'scripts/intelligence/domain/mvr/collect.py',
    'scripts/intelligence/domain/mvr/validate.mjs',
]
APP_RECORDS = [
    'docs/receiving/2026-12-09-blenderdmx.json',
    'docs/receiving/2026-12-10-gdtf-modes.json',
    'docs/receiving/2026-12-10-mvr-identity.json',
]


def sha256_file(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def pinned(name):
    for line in (ROOT / 'scripts/mvr/requirements.txt').read_text().splitlines():
        m = re.match(r'^%s==(\S+)\s+--hash=sha256:([0-9a-f]{64})' % re.escape(name), line)
        if m:
            return m.group(1), m.group(2)
    return None, None


def parser_receivers():
    out = []
    for name in ('pymvr', 'pygdtf'):
        version, digest = pinned(name)
        out.append({'name': name, 'version': importlib.metadata.version(name), 'pinnedVersion': version,
                    'pinnedSha256': digest, 'receiverClass': 'parser-library'})
    return out


def rewrite(src, dst, mutate):
    with zipfile.ZipFile(src) as a:
        files = {n: a.read(n) for n in a.namelist()}
    mutate(files)
    with zipfile.ZipFile(dst, 'w', zipfile.ZIP_DEFLATED) as a:
        for n, data in files.items():
            a.writestr(n, data)


def xml_edit(edit):
    def mutate(files):
        root = ET.fromstring(files['GeneralSceneDescription.xml'])
        edit(root, files)
        files['GeneralSceneDescription.xml'] = ET.tostring(root, encoding='utf-8')
    return mutate


def _dup_uuid(root, files):
    fixtures = root.findall('.//Fixture')
    fixtures[1].set('uuid', fixtures[0].get('uuid'))


def _missing_gdtf(root, files):
    spec = root.find('.//Fixture').findtext('GDTFSpec')
    del files[spec]


def _unknown_mode(root, files):
    root.find('.//Fixture/GDTFMode').text = 'No such mode'


def _patch_shift(root, files):
    a = root.find('.//Fixture/Addresses/Address')
    a.text = str(int(a.text) + 1)


def _fixture_id(root, files):
    f = root.find('.//Fixture/FixtureID')
    f.text = str(int(f.text) + 100)


def _drop_fixture(root, files):
    for parent in root.iter():
        for child in list(parent):
            if child.tag == 'Fixture':
                parent.remove(child)
                return


def _gdtf_channels(root, files):
    # Remove one DMX channel from the profile the first fixture uses: channel count no longer matches the fixture type.
    spec = root.find('.//Fixture').findtext('GDTFSpec')
    with zipfile.ZipFile(__import__('io').BytesIO(files[spec])) as g:
        inner = {n: g.read(n) for n in g.namelist()}
    desc = ET.fromstring(inner['description.xml'])
    for mode in desc.findall('.//DMXMode'):
        chans = mode.find('DMXChannels')
        if len(chans) > 0:
            chans.remove(chans[-1])
    inner['description.xml'] = ET.tostring(desc, encoding='utf-8')
    buf = __import__('io').BytesIO()
    with zipfile.ZipFile(buf, 'w', zipfile.ZIP_DEFLATED) as g:
        for n, data in inner.items():
            g.writestr(n, data)
    files[spec] = buf.getvalue()


def _path_entry(files):
    files['../escape.txt'] = b'x'


# (id, what it breaks, rig, mutation). verify.py's own three --self-test controls are re-run too.
CONTROLS = [
    ('duplicate-uuid', 'two fixtures share one UUID', 'theatre', xml_edit(_dup_uuid)),
    ('missing-gdtf', 'a fixture names a GDTF file the archive does not contain', 'theatre', xml_edit(_missing_gdtf)),
    ('unknown-mode', 'a fixture names a DMX mode its profile lacks', 'concert', xml_edit(_unknown_mode)),
    ('patch-shift', 'DMX address moved by one', 'concert', xml_edit(_patch_shift)),
    ('fixture-id-change', 'fixture ID no longer matches the source channel', 'immersive', xml_edit(_fixture_id)),
    ('dropped-fixture', 'a visible source fixture is missing from the scene', 'theatre', xml_edit(_drop_fixture)),
    ('gdtf-channel-count', 'the profile mode has one channel fewer than the fixture type needs', 'concert', xml_edit(_gdtf_channels)),
    ('path-entry', 'an archive member with a directory component', 'theatre', _path_entry),
]


def run_controls(directory, rigs):
    by_id = {r['id']: r for r in rigs}
    rows = []
    with tempfile.TemporaryDirectory() as temp:
        for cid, what, rig, mutate in CONTROLS:
            broken = Path(temp) / ('%s.mvr' % cid)
            rewrite(directory / ('%s.mvr' % rig), broken, mutate)
            try:
                verify.verify(broken, by_id[rig])
                detected, reason = False, 'accepted by verify.py'
            except (AssertionError, KeyError, StopIteration, ValueError, zipfile.BadZipFile) as e:
                detected, reason = True, type(e).__name__
            rows.append({'id': cid, 'breaks': what, 'rig': rig, 'source': 'collect.py', 'detected': detected, 'how': reason})
        for kind, rig in (('orientation-loss', rigs[0]['id']), ('metres-as-millimetres', rigs[0]['id']), ('missing-group-childlist', 'architectural')):
            try:
                verify.negative_check(directory / ('%s.mvr' % rig), by_id[rig], kind)
                detected, reason = True, 'AssertionError'
            except AssertionError:
                detected, reason = False, 'accepted by verify.py'
            rows.append({'id': kind, 'breaks': 'verify.py --self-test control', 'rig': rig, 'source': 'scripts/mvr/verify.py', 'detected': detected, 'how': reason})
    return rows


def run_parser(directory, rigs):
    rows = []
    for rig in rigs:
        path = directory / ('%s.mvr' % rig['id'])
        try:
            r = verify.verify(path, rig)
            rows.append({'rig': rig['id'], 'mvrSha256': sha256_file(path), 'status': 'pass', 'objects': r['objects'],
                         'fixtures': r['fixtures'], 'gdtfProfiles': r['gdtf_profiles'], 'error': None})
        except Exception as e:  # a failing rig is recorded, not raised
            rows.append({'rig': rig['id'], 'mvrSha256': sha256_file(path) if path.exists() else None, 'status': 'fail',
                         'objects': 0, 'fixtures': 0, 'gdtfProfiles': 0, 'error': '%s: %s' % (type(e).__name__, str(e)[:200])})
    return rows


def app_records():
    out = []
    for rel in APP_RECORDS:
        d = json.loads((ROOT / rel).read_text())
        rec = d['receiver']
        entry = {
            'path': rel, 'sha256': sha256_file(ROOT / rel), 'date': d['date'],
            'receiver': {'name': rec['tool'], 'version': rec['toolVersion'], 'host': 'Blender %s (%s)' % (rec['blender'], rec['blenderBuildHash']),
                         'receiverClass': 'software-application'},
            'observation': 'recorded', 'counts': None, 'checks': None,
        }
        if 'rows' in d:
            counts = {}
            for row in d['rows']:
                counts[row['status']] = counts.get(row['status'], 0) + 1
            entry['counts'] = dict(sorted(counts.items()))
        elif 'summary' in d:
            ok = total = 0
            for v in d['summary'].values():
                a, b = v.split('/')
                ok, total = ok + int(a), total + int(b)
            entry['checks'] = {'passed': ok, 'total': total, 'recordOk': bool(d['ok'])}
        else:
            vals = [v for form in d['forms'].values() for v in form['rows'].values()]
            entry['checks'] = {'passed': sum(1 for v in vals if v is True), 'total': len(vals), 'recordOk': bool(d['ok'])}
        out.append(entry)
    return out


def build(directory, revision=None):
    rigs = json.loads((ROOT / 'tests/fixtures/mvr/rigs.json').read_text())
    parser_rows = run_parser(directory, rigs)
    controls = run_controls(directory, rigs)
    apps = app_records()
    verdict = 'pass' if all(r['status'] == 'pass' for r in parser_rows) and all(c['detected'] for c in controls) else 'fail'
    return {
        'schema': SCHEMA, 'domain': 'mvr-receiver', 'revision': revision,
        'source': {'path': 'tests/fixtures/mvr/rigs.json', 'sha256': sha256_file(ROOT / 'tests/fixtures/mvr/rigs.json')},
        'writer': {'path': 'shared/export/mvr.ts', 'sha256': sha256_file(ROOT / 'shared/export/mvr.ts')},
        'checker': [{'path': p, 'sha256': sha256_file(ROOT / p)} for p in CHECKER_FILES],
        'parserReceivers': parser_receivers(),
        'parserRows': parser_rows,
        'controls': controls,
        'applicationRecords': apps,
        'findings': [{'record': a['path'], 'status': s, 'count': n} for a in apps if a['counts'] for s, n in a['counts'].items() if s != 'ok'],
        'summary': {'rigs': len(parser_rows), 'rigsPassed': sum(1 for r in parser_rows if r['status'] == 'pass'),
                    'controls': len(controls), 'controlsDetected': sum(1 for c in controls if c['detected'])},
        'verdict': verdict,
        'notRun': [
            {'area': 'physical-console', 'reason': 'No lighting console (for example grandMA or Eos) imported these files; none is available or authorised.'},
            {'area': 'physical-fixture', 'reason': 'No luminaire was patched or addressed; no live equipment is used.'},
            {'area': 'dmx-output', 'reason': 'No DMX, Art-Net or sACN output was sent; the application records are local file imports only.'},
            {'area': 'mvr-xchange', 'reason': 'MVR-xchange network exchange is not implemented or tested.'},
            {'area': 'application-rerun', 'reason': 'BlenderDMX is not re-run by this collector; its committed dated records are read and recounted. The receiving-blender CI job re-runs it.'},
        ],
    }


if __name__ == '__main__':
    ap = argparse.ArgumentParser()
    ap.add_argument('directory', type=Path)
    ap.add_argument('--out', type=Path)
    ap.add_argument('--revision')
    args = ap.parse_args()
    receipt = build(args.directory, args.revision)
    text = json.dumps(receipt, indent=2) + '\n'
    if args.out:
        args.out.write_text(text)
        print('%s: %s, rigs %d/%d, controls %d/%d' % (args.out, receipt['verdict'], receipt['summary']['rigsPassed'], receipt['summary']['rigs'],
                                                      receipt['summary']['controlsDetected'], receipt['summary']['controls']))
    else:
        sys.stdout.write(text)
    sys.exit(0 if receipt['verdict'] == 'pass' else 1)
