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
verify.py for the reason the control was built to trigger. One that is accepted,
or rejected for some other reason, is reported as a checker gap and fails the
receipt. Archive controls must be refused by preflight() before anything is
inflated. The verdict covers the parser lane only; what the application records
show is stated separately in applicationOutcome.
"""
import argparse
import hashlib
import importlib.metadata
import io
import json
import re
import sys
import tempfile
import traceback
import warnings
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[4]
sys.path.insert(0, str(ROOT / 'scripts' / 'mvr'))
import verify  # noqa: E402  (scripts/mvr/verify.py)

SCHEMA = 'scenographist.mvr-receiver/2'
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


# Limits checked from the archive directory before any member is inflated. The generated rigs are about
# 5 kB with a handful of members, so these are far above real use and far below harm.
MAX_ARCHIVE_BYTES = 16 * 1024 * 1024
MAX_MEMBERS = 256
MAX_MEMBER_BYTES = 16 * 1024 * 1024
MAX_TOTAL_BYTES = 32 * 1024 * 1024
MAX_RATIO = 200  # applied above 64 kB, because tiny repetitive files compress very well


class ArchiveRefused(Exception):
    """An archive outside the limits. The message starts with a stable code."""


def read_members(data, budget=None, nested=True):
    """Every member of a ZIP held in memory, refused before inflating if it breaks a limit.

    A nested .gdtf is itself a ZIP: it is checked too and counts against the same total.
    """
    budget = budget if budget is not None else {'left': MAX_TOTAL_BYTES, 'members': MAX_MEMBERS}
    if len(data) > MAX_ARCHIVE_BYTES:
        raise ArchiveRefused('archive-size')
    with zipfile.ZipFile(io.BytesIO(data)) as a:
        infos, seen = a.infolist(), set()
        budget['members'] -= len(infos)
        if budget['members'] < 0:
            raise ArchiveRefused('member-count')
        for i in infos:
            if i.filename in seen:
                raise ArchiveRefused('duplicate-member')
            seen.add(i.filename)
            if '/' in i.filename or '\\' in i.filename or i.filename in ('', '.', '..'):
                raise ArchiveRefused('member-path')
            if (i.external_attr >> 16) & 0o170000 == 0o120000:
                raise ArchiveRefused('symlink-member')
            if i.file_size > MAX_MEMBER_BYTES:
                raise ArchiveRefused('member-size')
            if i.file_size > 65536 and i.file_size > MAX_RATIO * max(1, i.compress_size):
                raise ArchiveRefused('compression-ratio')
            budget['left'] -= i.file_size
            if budget['left'] < 0:
                raise ArchiveRefused('total-size')
        files = {}
        for i in infos:
            with a.open(i) as m:
                body = m.read(i.file_size + 1)
            if len(body) != i.file_size:
                raise ArchiveRefused('size-mismatch')
            files[i.filename] = body
    for name, body in files.items():
        if name.lower().endswith('.xml') and re.search(rb'<!(DOCTYPE|ENTITY)', body.replace(b'\0', b''), re.I):
            raise ArchiveRefused('xml-doctype')
        if nested and name.lower().endswith('.gdtf'):
            read_members(body, budget, nested=False)
    return files


def preflight(path):
    if Path(path).stat().st_size > MAX_ARCHIVE_BYTES:
        raise ArchiveRefused('archive-size')
    return read_members(Path(path).read_bytes())


def rewrite(src, dst, mutate):
    files = preflight(src)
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
    inner = read_members(files[spec])
    desc = ET.fromstring(inner['description.xml'])
    for mode in desc.findall('.//DMXMode'):
        chans = mode.find('DMXChannels')
        if len(chans) > 0:
            chans.remove(chans[-1])
    inner['description.xml'] = ET.tostring(desc, encoding='utf-8')
    buf = io.BytesIO()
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

# The check in verify.py each control must trip, as text of the failing line. An unrelated crash is not a detection.
EXPECTED_CHECK = {
    'duplicate-uuid': 'len(set(ids)) == len(ids)',
    'missing-gdtf': 'node.gdtf_spec in archive.namelist()',
    'unknown-mode': 'mode.name == node.gdtf_mode',
    'patch-shift': './Addresses/Address',
    'fixture-id-change': "fxml.findtext('FixtureID') == str(p['channel'])",
    'dropped-fixture': 'fixture_ids == {',
    'gdtf-channel-count': 'len(mode.dmx_channels) ==',
    'path-entry': "'/' not in info.filename",
    'orientation-loss': 'abs(actual[i][j]-expected[i][j])',
    'metres-as-millimetres': 'abs(actual[i][j]-expected[i][j])',
    'missing-group-childlist': "group.find('ChildList') is not None",
}


def failing_line(error):
    """Source text of the deepest verify.py line in the traceback."""
    lines = [f.line for f in traceback.extract_tb(error.__traceback__) if Path(f.filename).name == 'verify.py']
    return lines[-1] if lines else ''


def judge(cid, error):
    """(detected, how) for a control, from the exception verify.py raised or None."""
    if error is None:
        return False, 'accepted by verify.py'
    line = failing_line(error)
    if EXPECTED_CHECK[cid] in line:
        return True, '%s at: %s' % (type(error).__name__, line)
    return False, 'rejected for another reason: %s at: %s' % (type(error).__name__, line)


def _zip(members):
    buf = io.BytesIO()
    with warnings.catch_warnings():
        warnings.simplefilter('ignore')  # zipfile warns about the duplicate name we want
        with zipfile.ZipFile(buf, 'w', zipfile.ZIP_DEFLATED) as z:
            for name, body in members:
                z.writestr(name, body)
    return buf.getvalue()


def _symlink():
    info = zipfile.ZipInfo('link.xml')
    info.external_attr = 0o120777 << 16
    return _zip([(info, '/etc/hostname')])


# (id, what it breaks, expected code, bytes). Synthetic archives; preflight() must refuse each one with its own code.
ARCHIVE_CONTROLS = [
    ('archive-bomb', 'a small member that inflates to megabytes', 'compression-ratio', lambda: _zip([('a.bin', bytes(4 * 1024 * 1024))])),
    ('archive-nested-bomb', 'the same, inside a GDTF inside the MVR', 'compression-ratio', lambda: _zip([('p.gdtf', _zip([('a.bin', bytes(4 * 1024 * 1024))]))])),
    ('archive-many-members', 'more members than the limit', 'member-count', lambda: _zip([('f%d' % i, b'') for i in range(MAX_MEMBERS + 1)])),
    ('archive-duplicate-member', 'two members with one name', 'duplicate-member', lambda: _zip([('a.xml', b'<a/>'), ('a.xml', b'<b/>')])),
    ('archive-traversal', 'a member that climbs out of the archive', 'member-path', lambda: _zip([('../escape.txt', b'x')])),
    ('archive-symlink', 'a member stored as a symbolic link', 'symlink-member', _symlink),
    ('archive-xml-entity', 'XML that declares entities', 'xml-doctype', lambda: _zip([('a.xml', b'<!DOCTYPE a [<!ENTITY b "c">]><a>&b;</a>')])),
]


def run_controls(directory, rigs):
    by_id = {r['id']: r for r in rigs}
    rows = []
    with tempfile.TemporaryDirectory() as temp:
        for cid, what, rig, mutate in CONTROLS:
            broken = Path(temp) / ('%s.mvr' % cid)
            rewrite(directory / ('%s.mvr' % rig), broken, mutate)
            error = None
            try:
                verify.verify(broken, by_id[rig])
            except Exception as e:  # judged below by where it was raised, not by its type
                error = e
            detected, how = judge(cid, error)
            rows.append({'id': cid, 'breaks': what, 'rig': rig, 'source': 'collect.py', 'detected': detected, 'how': how})
        original = verify.verify
        for kind, rig in (('orientation-loss', rigs[0]['id']), ('metres-as-millimetres', rigs[0]['id']), ('missing-group-childlist', 'architectural')):
            caught = []

            def recording(path, source):
                try:
                    return original(path, source)
                except Exception as e:
                    caught.append(e)
                    raise
            verify.verify = recording  # negative_check() swallows the reason, so record it on the way through
            try:
                verify.negative_check(directory / ('%s.mvr' % rig), by_id[rig], kind)
            except Exception:
                pass  # accepted, or failed in another way: judge() reports which
            finally:
                verify.verify = original
            detected, how = judge(kind, caught[0] if caught else None)
            rows.append({'id': kind, 'breaks': 'verify.py --self-test control', 'rig': rig, 'source': 'scripts/mvr/verify.py', 'detected': detected, 'how': how})
    for cid, what, code, make in ARCHIVE_CONTROLS:
        try:
            read_members(make())
            how = 'accepted by preflight'
        except Exception as e:
            how = 'refused by preflight: %s' % (e if isinstance(e, ArchiveRefused) else type(e).__name__)
        rows.append({'id': cid, 'breaks': what, 'rig': None, 'source': 'collect.py preflight', 'detected': how == 'refused by preflight: %s' % code, 'how': how})
    return rows


def run_parser(directory, rigs):
    rows = []
    for rig in rigs:
        path = directory / ('%s.mvr' % rig['id'])
        try:
            preflight(path)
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
        'verdictScope': 'parser-library-only',
        'applicationOutcome': 'findings' if any(s != 'ok' and n for a in apps for s, n in (a['counts'] or {}).items()) or any(a['checks'] and (a['checks']['passed'] != a['checks']['total'] or not a['checks']['recordOk']) for a in apps) else 'clean',
        'notRun': [
            {'area': 'physical-console', 'reason': 'No lighting console (for example grandMA or Eos) imported these files; none is available or authorised.'},
            {'area': 'physical-fixture', 'reason': 'No luminaire was patched or addressed; no live equipment is used.'},
            {'area': 'dmx-output', 'reason': 'No DMX, Art-Net or sACN output was sent; the application records are local file imports only.'},
            {'area': 'mvr-xchange', 'reason': 'MVR-xchange network exchange is not implemented or tested.'},
            {'area': 'application-rerun', 'reason': 'BlenderDMX is not re-run by this collector; its committed dated records are read and recounted. The receiving-blender CI job re-runs it.'},
            {'area': 'envelope-binding', 'reason': 'This payload is not yet written as a sceno.intelligence.domain-receipt/v1 record (#583).'},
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
