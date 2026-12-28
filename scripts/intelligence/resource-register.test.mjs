// The resource register (#613) over made-up archives. No row here is real research, and nothing is admitted.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildRegister, main, RegisterError, REVIEWS_SCHEMA, USES, validateReviews } from './resource-register.mjs';
import { canonicalJson } from './schemas.mjs';

const importer = fileURLToPath(new URL('./research-catalogue.py', import.meta.url));
const id = (n) => `SCENO-CHATGPT2-LOCAL-INTEL-${String(n).padStart(3, '0')}`;
const NOW = Date.parse('2026-12-27T00:00:00Z');
const HEX = (c) => c.repeat(64);

// Resources 1 and 2 give the same address in other words. 3 is revised later. 999 is named, but never supplied.
const MINT = String.raw`
import csv, io, pathlib, runpy, sys, zipfile
script, target = sys.argv[1:]
profile = runpy.run_path(script)
r = lambda n: profile["PREFIX"] + f"{n:03d}"
urls = {1: "https://www.example.invalid/paper/", 2: "http://example.invalid/paper#part", 4: "not an address"}
for wave, members in profile["SOURCES"].items():
    with zipfile.ZipFile(pathlib.Path(target) / f"SCENO-CHATGPT2-LOCAL-INTEL-Wave{wave:02d}-Bundle.zip", "w") as z:
        for member, kind in members:
            header, rows = ["Entry ID", "Official URL", "Licence note"], []
            if kind == "original": rows = [[r(n), urls.get(n, f"https://example.invalid/{n}"), "says it is free – \u00e9 \U0001f600" if n == 1 else ""] for n in range((wave - 1) * 20 + 1, wave * 20 + 1)]
            elif kind == "revision" and member.startswith("consolidated"): rows = [[r(3), "https://example.invalid/3", "now says CC BY"]]
            elif kind == "evidence" and wave == 2: header, rows = ["Entry ID", "Official URL"], [[r(1), "x"], [r(1), "y"], [r(999), "z"]]
            text = io.StringIO(newline="")
            writer = csv.writer(text, delimiter="\t")
            writer.writerow(header); writer.writerows(rows)
            z.writestr(member, text.getvalue())
`;
let root;
let crosswalk;
before(() => {
  root = mkdtempSync(join(tmpdir(), 'resource-register-'));
  mkdirSync(join(root, 'input'));
  const minted = spawnSync('python3', ['-I', '-c', MINT, importer, join(root, 'input')], { encoding: 'utf8' });
  assert.equal(minted.status, 0, minted.stderr);
  const made = spawnSync('python3', ['-I', importer, '--source', join(root, 'input'), '--out', join(root, 'catalogue.json')], { encoding: 'utf8' });
  assert.equal(made.status, 0, made.stderr);
  crosswalk = JSON.parse(readFileSync(join(root, 'catalogue.json'), 'utf8'));
});
after(() => rmSync(root, { recursive: true, force: true }));

const review = (n, over = {}) => ({ id: id(n), reviewer: 'reviewer-a', reviewedAt: '2026-12-01T00:00:00.000Z', expiresAt: '2027-06-01T00:00:00.000Z', contentSha256: HEX('a'),
  licence: { name: 'CC-BY-4.0', textSha256: HEX('b') }, access: 'public', uses: ['read', 'retrieval'], duplicateOf: null, tests: [], revokedAt: null, ...over });
const reviewed = (...reviews) => ({ schema: REVIEWS_SCHEMA, crosswalk: crosswalk.digest, collectedBy: 'collector', reviews });
const of = (register, n) => register.resources.find((r) => r.id === id(n));
const uses = (register, n) => Object.fromEntries(USES.map((use) => [use, of(register, n).uses[use].state === 'eligible']));

test('every resource has every field, and without a review nothing may be used, not even read', () => {
  const register = buildRegister(crosswalk, null, NOW);
  assert.equal(register.resources.length, 140);
  for (const r of register.resources) {
    assert.deepEqual(Object.keys(r).sort(), ['access', 'contentSha256', 'duplicates', 'id', 'licence', 'origin', 'provenance', 'retention', 'testCoverage', 'uses', 'verification']);
    assert.ok(USES.every((use) => r.uses[use].state === 'denied' && r.uses[use].reasons.includes('not-reviewed')));
    assert.equal(r.access, 'unknown');
    assert.match(r.provenance.original.archiveSha256, /^[0-9a-f]{64}$/);
  }
  const one = of(register, 1);
  assert.deepEqual(one.licence.claims.map((c) => c.text), ['says it is free – é 😀']);
  assert.equal(one.licence.verified, null, 'what a source says about itself is a claim');
  assert.equal(one.testCoverage.evidenceRows, 2);
  assert.equal(of(register, 3).origin, 'original, later revised by its source');
  assert.deepEqual(of(register, 3).licence.claims.map((c) => c.text), ['now says CC BY']);
  assert.deepEqual(register.missingOriginals, [id(999)]);
  assert.deepEqual([register.counts.unresolvedEvidence, register.counts.missingOriginals, register.counts.admitted, register.counts.sharingASource], [1, 1, 0, 2]);
});

test('reading and putting to work are separate, and training is never eligible', () => {
  const only = buildRegister(crosswalk, reviewed(review(5, { uses: ['read'], licence: null })), NOW);
  assert.deepEqual(uses(only, 5), { read: true, retrieval: false, evaluation: false, 'repair-guidance': false, training: false });
  assert.deepEqual(of(only, 5).uses.retrieval.reasons, ['use-not-granted', 'licence-not-verified']);
  const all = buildRegister(crosswalk, reviewed(review(5, { uses: [...USES] })), NOW);
  assert.deepEqual(uses(all, 5), { read: true, retrieval: true, evaluation: true, 'repair-guidance': true, training: false });
  assert.deepEqual(of(all, 5).uses.training.reasons, ['training-is-held-by-the-owner']);
  assert.equal(all.counts.admitted, 0, 'eligible is not admitted');
});

test('a review that ended, was withdrawn, or names no bytes allows nothing', () => {
  for (const [over, reason] of [[{ expiresAt: '2026-12-26T00:00:00.000Z' }, 'review-expired'], [{ revokedAt: '2026-12-26T00:00:00.000Z' }, 'review-withdrawn'], [{ reviewedAt: '2026-12-28T00:00:00.000Z' }, 'review-in-the-future'], [{ contentSha256: null }, 'content-not-identified']]) {
    const register = buildRegister(crosswalk, reviewed(review(5, over)), NOW);
    assert.ok(Object.values(uses(register, 5)).every((ok) => !ok), reason);
    assert.ok(of(register, 5).uses.read.reasons.includes(reason));
  }
  const later = buildRegister(crosswalk, reviewed(review(5, { revokedAt: '2026-12-28T00:00:00.000Z' })), NOW);
  assert.equal(uses(later, 5).read, true, 'a withdrawal counts from its date');
});

test('the same source under two IDs has to be settled first', () => {
  const plain = buildRegister(crosswalk, null, NOW);
  assert.deepEqual([of(plain, 1).duplicates.sameSource, of(plain, 2).duplicates.sameSource, of(plain, 4).duplicates.sameSource], [[id(2)], [id(1)], []]);
  const open = buildRegister(crosswalk, reviewed(review(1)), NOW);
  assert.ok(of(open, 1).uses.read.reasons.includes('duplicate-not-settled'));
  const settled = buildRegister(crosswalk, reviewed(review(1), review(2, { duplicateOf: id(1) })), NOW);
  assert.equal(uses(settled, 1).retrieval, true);
  assert.deepEqual(of(settled, 2).uses.read.reasons, ['a-copy-of-another']);
  // Only a current review settles it.
  for (const over of [{ revokedAt: '2026-12-26T00:00:00.000Z' }, { expiresAt: '2026-12-26T00:00:00.000Z' }, { reviewedAt: '2026-12-28T00:00:00.000Z' }]) {
    const lapsed = buildRegister(crosswalk, reviewed(review(1), review(2, { duplicateOf: id(1), ...over })), NOW);
    assert.deepEqual(of(lapsed, 1).uses.retrieval, { state: 'denied', reasons: ['duplicate-not-settled'] });
  }
  // The same bytes are found too, whatever the address says.
  const bytes = buildRegister(crosswalk, reviewed(review(7), review(8)), NOW);
  assert.deepEqual(of(bytes, 7).duplicates.sameSource, [id(8)]);
  assert.equal(uses(bytes, 7).read, false);
});

test('one address written in many ways is one, and the address of a licence is none', () => {
  /** The crosswalk with other cells for resources 5 and 6: address, then licence note. */
  const twins = (a, b, note = '') => {
    const { digest: _, ...copy } = structuredClone(crosswalk);
    for (const [n, cell] of [[5, a], [6, b]]) { const at = copy.catalogue.find((entry) => entry.id === id(n)).original; copy.records.find((row) => `${row.source}:${row.line}` === at).cells = [id(n), cell, note]; }
    const doc = { ...copy, digest: createHash('sha256').update(canonicalJson(copy)).digest('hex') };
    return of(buildRegister(doc, null, NOW), 5).duplicates.sameSource.length === 1;
  };
  for (const [a, b] of [['https://e.invalid/%7Ebob', 'https://e.invalid/~bob'], ['e.invalid/a', 'https://e.invalid/a'], ['www.e.invalid', 'http://e.invalid/'], ['<https://e.invalid/a>', 'https://e.invalid/a'], ['https://e.invalid/a; https://e.invalid/b', 'https://e.invalid/b'],
    ['https://dx.doi.org/10.1/AB', 'https://doi.org/10.1/ab'], ['doi:10.1/ab', 'https://doi.org/10.1/ab'], ['https://e.invalid./a', 'https://e.invalid/a'], ['https://e.invalid/a?x=1&y=2', 'https://e.invalid/a?y=2&x=1'], ['http://e.invalid:443/a', 'https://e.invalid/a']]) assert.ok(twins(a, b), `${a} ${b}`);
  for (const [a, b] of [['https://e.invalid/a', 'https://e.invalid/b'], ['https://e.invalid/a?x=1', 'https://e.invalid/a?x=2'], ['https://e.invalid:8080/a', 'https://e.invalid/a'], ['see notes', 'see notes']]) assert.ok(!twins(a, b), `${a} ${b}`);
  assert.ok(!twins('https://e.invalid/a', 'https://e.invalid/b', 'https://creativecommons.org/licenses/by/4.0/'));
});

test('reviews are refused when they are incomplete, for something else, or by whoever collected it', () => {
  const problems = (...reviews) => validateReviews(reviewed(...reviews), crosswalk).join('; ');
  assert.equal(problems(review(1)), '');
  for (const [r, message] of [[review(5, { reviewer: 'Collector' }), /collected it/], [review(999), /not in the catalogue/], [{ ...review(5), note: 'x' }, /fields/], [review(5, { access: 'free' }), /access/], [review(5, { uses: ['read', 'read'] }), /uses/], [review(5, { uses: ['publish'] }), /uses/],
    [review(5, { duplicateOf: id(5) }), /duplicateOf/], [review(5, { expiresAt: '2028-12-01T00:00:00.000Z' }), /366 days/], [review(5, { expiresAt: null }), /366 days/], [review(5, { licence: { name: 'MIT' } }), /licence/], [review(5, { tests: ['../x.test.ts'] }), /test files/], [review(5, { contentSha256: 'abc' }), /contentSha256/]]) assert.match(problems(r), message);
  for (const over of [{ reviewer: ['x'] }, { contentSha256: [HEX('a')] }, { licence: { name: 'MIT', textSha256: [HEX('b')] } }, { licence: { name: ' ', textSha256: HEX('b') } }, { licence: { name: 'Unknown', textSha256: HEX('b') } }, { tests: ['scripts/intelligence/missing.test.mjs'] }]) assert.ok(problems(review(5, over)), JSON.stringify(over));
  assert.equal(problems(review(5, { tests: ['scripts/intelligence/resource-register.test.mjs'] })), '');
  assert.ok(!problems(review(5, { id: 'PRIVATE TEXT', duplicateOf: 'also private' }), review(6, { id: 'also private', duplicateOf: 'x' })).toLowerCase().includes('private'));
  assert.match(problems(review(5), review(5)), /twice/);
  assert.match(problems(review(1, { duplicateOf: id(2) }), review(2, { duplicateOf: id(3) })), /itself a duplicate/);
  assert.match(validateReviews({ ...reviewed(), crosswalk: HEX('c') }, crosswalk).join(), /another crosswalk/);
});

test('a crosswalk that was edited is refused', () => {
  const copy = structuredClone(crosswalk);
  copy.catalogue[0].rightsVerification = 'verified';
  assert.throws(() => buildRegister(copy, null, NOW), (error) => error instanceof RegisterError && /changed/.test(error.message));
});

test('the command writes one private file, prints only counts, and stays out of the repository', (t) => {
  const said = [];
  t.mock.method(console, 'log', (line) => said.push(line));
  t.mock.method(console, 'error', (line) => said.push(line));
  const out = join(root, 'register.json');
  const args = ['--crosswalk', join(root, 'catalogue.json'), '--out', out];
  assert.equal(main(args, NOW), 1, 'written, and nothing is eligible');
  assert.equal(statSync(out).mode & 0o777, 0o600);
  assert.ok(!said.join().includes('example.invalid') && !said.join().includes('free'));
  assert.equal(JSON.parse(readFileSync(out, 'utf8')).resources.length, 140);
  assert.equal(main(args, NOW), 2, 'an earlier register is never replaced');
  writeFileSync(join(root, 'reviews.json'), JSON.stringify(reviewed(review(5))));
  assert.equal(main([...args.slice(0, 3), join(root, 'second.json'), '--reviews', join(root, 'reviews.json')], NOW), 0);
  // Another working copy is no better. A worktree has a .git file, a clone a folder.
  mkdirSync(join(root, 'worktree', 'deep'), { recursive: true });
  writeFileSync(join(root, 'worktree', '.git'), 'gitdir: elsewhere');
  assert.equal(main([...args.slice(0, 3), join(root, 'worktree', 'deep', 'x.json')], NOW), 2);
  const inside = fileURLToPath(new URL('../../register.json', import.meta.url));
  assert.equal(main([...args.slice(0, 3), inside], NOW), 2);
  assert.ok(!existsSync(inside));
  assert.match(said.at(-1), /outside every repository/);
  assert.equal(main(['--crosswalk', join(root, 'none.json'), '--out', join(root, 'x.json')], NOW), 2);
  assert.ok(!said.at(-1).includes(root), 'no private path in the message');
});

test('the access request names what is missing, and reads no row', () => {
  const ask = (dir) => { const out = spawnSync('python3', ['-I', importer, '--source', dir, '--request'], { encoding: 'utf8' }); return { status: out.status, archives: JSON.parse(out.stdout).archives }; };
  const whole = ask(join(root, 'input'));
  assert.equal(whole.status, 0);
  assert.ok(whole.archives.length === 7 && whole.archives.every((a) => a.state === 'present' && !a.membersMissing.length && /^[0-9a-f]{64}$/.test(a.sha256)));
  const part = join(root, 'part');
  mkdirSync(part);
  writeFileSync(join(part, whole.archives[0].archive), readFileSync(join(root, 'input', whole.archives[0].archive)));
  writeFileSync(join(part, whole.archives[1].archive), 'not an archive');
  writeFileSync(join(part, whole.archives[2].archive), readFileSync(join(root, 'input', whole.archives[0].archive))); // the wrong bundle under this name
  const some = ask(part);
  assert.equal(some.status, 1);
  assert.deepEqual(some.archives.map((a) => a.state), ['present', 'unreadable', 'incomplete', 'missing', 'missing', 'missing', 'missing']);
  assert.ok(some.archives[2].membersMissing.includes('evidence.tsv'));
  // Damage that the zip reader reports in other ways, and tables that the import would refuse.
  const bytes = readFileSync(join(root, 'input', whole.archives[0].archive));
  const entry = bytes.indexOf(Buffer.from('PK\x01\x02'));
  for (const [edit, state] of [[(b) => b.writeUInt16LE(99, entry + 6), 'unreadable'], [(b) => b.writeUInt16LE(b.readUInt16LE(entry + 8) | 1, entry + 8), 'incomplete'], [(b) => b.writeUInt32LE(0, entry + 24), 'incomplete']]) {
    const copy = Buffer.from(bytes);
    edit(copy);
    writeFileSync(join(part, whole.archives[0].archive), copy);
    assert.equal(ask(part).archives[0].state, state);
  }
});
