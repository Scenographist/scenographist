import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./research-catalogue.py', import.meta.url));
const prefix = 'SCENO-CHATGPT2-LOCAL-INTEL-';
const MINT = String.raw`
import csv, io, pathlib, runpy, sys, zipfile
script, target, mode = sys.argv[1:]
profile = runpy.run_path(script)
sources, prefix = profile["SOURCES"], profile["PREFIX"]

def r(n): return prefix + f"{n:03d}"

for wave, members in sources.items():
    path = pathlib.Path(target) / f"SCENO-CHATGPT2-LOCAL-INTEL-Wave{wave:02d}-Bundle.zip"
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        for member, kind in members:
            header, rows = ["Entry ID", "License"], []
            if kind == "original":
                rows = [[r(n), 'unchecked claim: "permission"'] for n in range((wave - 1) * 20 + 1, wave * 20 + 1)]
                if mode == "duplicate" and wave == 1: rows.append(rows[0])
                if mode == "missing" and wave == 1: rows.pop(0)
                if wave == 7 and mode in ("later", "later-changed"): rows.append([r(141), mode])
                if wave == 7 and mode == "later-short": rows.append([prefix + "0141", mode])
                if wave == 7 and mode == "later-lower": rows.append([r(141).lower(), mode])
                if wave == 7 and mode == "later-space": rows.append([r(141) + " ", mode])
                if wave == 7 and mode == "later-blank": rows.append(["", mode])
                if wave == 7 and mode == "duplicate-space": rows.append([r(1) + " ", mode])
            elif kind == "revision" and wave == 7 and member.startswith("consolidated"):
                rows = [[r(1), "new unreviewed rights claim"]]
            elif kind == "damaged":
                rows = [["preserve", "malformed order", "extra"]]
            elif kind == "evidence" and wave == 2:
                header = ["Entry ID", "Official URL"]
                rows = [["E009", "https://example.invalid/shared"], ["E012", "https://example.invalid/unlinked"],
                        [r(999), "https://example.invalid/dangling"]]
            elif kind == "association" and wave == 5:
                header = ["Historical evidence ID", "Resource Entry ID"]
                rows = [["E009:", r(1)], ["E012", r(2)]]
            elif kind == "association" and wave == 6:
                header = ["Historical evidence ID", "Resource Entry ID"]
                rows = [["E012", r(3)]]
            text = io.StringIO(newline="")
            writer = csv.writer(text, delimiter="\t")
            writer.writerow(header)
            writer.writerows(rows)
            z.writestr(member, text.getvalue())
        z.writestr("ignored.sh", "Should never be read or run.")
        if mode == "archive-duplicate" and wave == 1: z.writestr(members[0][0], "duplicate")
    if mode == "corrupt" and wave == 1:
        with zipfile.ZipFile(path) as z:
            info = z.getinfo(members[0][0])
        data = bytearray(path.read_bytes())
        start = info.header_offset + 30 + len(info.filename)
        data[start:start + 8] = b"\xff" * 8
        path.write_bytes(bytes(data))
`;

function setup(t, mode = 'normal') {
  const root = mkdtempSync(join(tmpdir(), 'research-catalogue-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = join(root, 'input');
  mkdirSync(source);
  const mint = (as) => {
    const generate = spawnSync('python3', ['-I', '-c', MINT, script, source, as], { encoding: 'utf8' });
    assert.equal(generate.status, 0, generate.stderr);
  };
  mint(mode);
  const path = join(root, 'report.json');
  const invoke = (flag, ...more) => spawnSync('python3', ['-I', script, '--source', source, flag, path, ...more], { encoding: 'utf8' });
  return { path, invoke, mint };
}

test('catalogue IDs and both source versions survive idempotent private import and readback', (t) => {
  const { path, invoke } = setup(t);
  const first = invoke('--out');
  assert.equal(first.status, 0, first.stderr);
  assert.equal(statSync(path).mode & 0o777, 0o600);
  const bytes = readFileSync(path);
  assert.equal(invoke('--out').status, 0);
  assert.equal(invoke('--verify').status, 0);
  assert.deepEqual(readFileSync(path), bytes);
  const report = JSON.parse(bytes);
  assert.equal(report.catalogue.length, 140);
  assert.equal(report.catalogue[0].id, prefix + '001');
  assert.equal(report.catalogue.at(-1).id, prefix + '140');
  assert.ok(report.catalogue[0].original.startsWith('01/'));
  assert.ok(report.catalogue[0].latest.startsWith('07/'));
  assert.ok(report.catalogue.every((item) => item.status === 'staged' && item.rightsVerification === 'unverified' &&
    Object.values(item.effectiveRights).every((right) => right === 'denied')));
  assert.equal(report.status.admitted, 0);
  assert.ok(report.records.some((row) => row.cells.includes('extra') && row.resourceId === null));
  assert.ok(report.archives.every((source) => /^[a-f0-9]{64}$/.test(source.sha256)));
  assert.ok(!first.stdout.includes('unchecked') && !first.stdout.includes('https://'));
  assert.ok(!bytes.includes(Buffer.from('ignored.sh')));
});

test('retains explicit evidence links, conflicting corrections, and dangling source IDs', (t) => {
  const { invoke, path } = setup(t);
  assert.equal(invoke('--out').status, 0);
  const report = JSON.parse(readFileSync(path));
  const original = report.records.find((r) => r.originalId === 'E009');
  assert.equal(original.linkedResourceId, prefix + '001');
  assert.equal(original.association, 'source-asserted');
  assert.equal(report.records.find((r) => r.originalId === 'E012').association, 'conflicting');
  assert.equal(report.records.find((r) => r.originalId === prefix + '999').association, 'unresolved');
  assert.equal(report.status.independentlyRightsVerified, 0);
});

test('refuses a changed report, missing or duplicated original ID, and ambiguous ZIP members', (t) => {
  const { invoke, path } = setup(t);
  assert.equal(invoke('--out').status, 0);
  writeFileSync(path, '{"status":{"admitted":1}}\n');
  assert.match(invoke('--verify').stderr, /does not match source readback/);
  assert.match(invoke('--out').stderr, /already names different bytes/);
  for (const [mode, message] of [
    ['missing', /missing original catalogue/],
    ['duplicate', /duplicate original catalogue/],
    ['archive-duplicate', /ambiguous archive/],
  ]) {
    const fixture = setup(t, mode);
    const result = fixture.invoke('--out');
    assert.equal(result.status, 2);
    assert.match(result.stderr, message);
  }
});

test('a later original never disappears: an ID it cannot read, or another number of IDs, is refused', (t) => {
  const good = setup(t, 'later');
  assert.equal(good.invoke('--out', '--ids', '141').status, 0);
  assert.equal(JSON.parse(readFileSync(good.path)).catalogue.at(-1).id, prefix + '141');
  assert.equal(good.invoke('--verify', '--ids', '141').status, 0);
  for (const mode of ['later-short', 'later-lower', 'later-space', 'later-blank', 'duplicate-space']) {
    const { invoke, path } = setup(t, mode);
    const result = invoke('--out');
    assert.equal(result.status, 2, mode);
    assert.match(result.stderr, /no catalogue ID in the original row 07\/resources_new\.tsv:22/, mode);
    assert.ok(!existsSync(path), mode);
  }
  const dropped = setup(t).invoke('--out', '--ids', '141');
  assert.equal(dropped.status, 2);
  assert.match(dropped.stderr, /140 original catalogue IDs, expected 141/);
});

test('a source that changed is refused, and the first report stays', (t) => {
  const { path, invoke, mint } = setup(t, 'later');
  assert.equal(invoke('--out').status, 0);
  const bytes = readFileSync(path);
  mint('later-changed');
  assert.match(invoke('--out').stderr, /already names different bytes/);
  assert.match(invoke('--verify').stderr, /does not match source readback/);
  assert.deepEqual(readFileSync(path), bytes);
});

test('a damaged archive is refused without a traceback', (t) => {
  const { path, invoke } = setup(t, 'corrupt');
  const result = invoke('--out');
  assert.equal(result.status, 2);
  assert.equal(result.stderr, 'reconciliation refused: unavailable or invalid source\n');
  assert.ok(!existsSync(path));
});
