// Check inventory (SCENO-INT-01, #581): positive and negative fixtures, the
// schema, the command line, and the committed inventory of the baseline.
// Run with `node --test scripts/intelligence/*.test.mjs` (no npm install needed).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CLAIMS_SCHEMA_PATH, ERROR_CODES, FINDING_CODES, InventoryError, REQUIRED_CHECK_CANDIDATES, SCHEMA_ID, SCHEMA_PATH, SCHEMA_VERSION, SETTINGS_SCHEMA_PATH,
  classifyUses, compareInventories, directoryTree, duplicateJsonKey, isIsoTime, generateInventory, gitObjectTree, memoryTree, overlayTree, parseArgs, readClaims, readSettings, readWrangler, run, serializeInventory, staticStringList,
} from './check-inventory.mjs';
import { checkSchema, validate } from './json-schema.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const fixtures = fileURLToPath(new URL('./fixtures/int-01/', import.meta.url));
const script = fileURLToPath(new URL('./check-inventory.mjs', import.meta.url));
const json = (path) => JSON.parse(readFileSync(path, 'utf8'));
const schema = json(join(root, SCHEMA_PATH));

const BASELINE = '9f0cde63ad632c58d2c03a0cfa8896b4de8438ce';
const COMMITTED = 'docs/intelligence/check-inventory.9f0cde6.json';
const COMMITTED_CLAIMS = 'docs/intelligence/check-inventory.9f0cde6.claims.json';
const FIXTURE_REVISION = '1111111111111111111111111111111111111111';

/** The positive tree: the files on disk plus the test files that are only held in memory. */
const positiveTree = () => overlayTree(directoryTree(join(fixtures, 'tree')), json(join(fixtures, 'overlay.json')).files);
const input = (name) => (name ? readFileSync(join(fixtures, name)) : null);
const positive = (extra = {}) => generateInventory({ tree: positiveTree(), revision: FIXTURE_REVISION, claims: input('inputs/claims.json'), generatedAt: '2026-12-19T00:00:00Z', ...extra });

/** A negative case's tree: the positive tree with its `set` and `replace` applied. */
function caseTree(item) {
  const base = positiveTree();
  const changes = { ...(item.set ?? {}) };
  for (const { path, find, with: replacement } of item.replace ?? []) {
    const text = changes[path] ?? base.read(path).toString('utf8');
    assert.equal(text.split(find).length, 2, `${item.name}: ${JSON.stringify(find)} must occur exactly once in ${path}`);
    changes[path] = text.replace(find, () => replacement);
  }
  return overlayTree(base, changes);
}

async function rejection(promise) {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  return null;
}

test('the schemas are closed and use only implemented keywords', () => {
  for (const path of [SCHEMA_PATH, CLAIMS_SCHEMA_PATH, SETTINGS_SCHEMA_PATH]) {
    const s = json(join(root, path));
    checkSchema(s);
    assert.match(s.$id, /^https:\/\/scenographist\.invalid\/intelligence\/[a-z-]+-v1$/, path);
    // An independent walk: every schema that can match an object says additionalProperties false.
    let objects = 0;
    const walk = (node) => {
      if (Array.isArray(node)) return node.forEach(walk);
      if (node === null || typeof node !== 'object') return;
      if (node.type === 'object' || (Array.isArray(node.type) && node.type.includes('object')) || 'properties' in node) {
        objects++;
        assert.equal(node.additionalProperties, false, `${path}: an object schema is open`);
      }
      Object.values(node).forEach(walk);
    };
    walk(s);
    assert.ok(objects > 0, path);
  }
  assert.equal(schema.$id, SCHEMA_ID);
  assert.deepEqual(schema.properties.schema.properties.version, { const: SCHEMA_VERSION });
  assert.deepEqual(schema.properties.findings.items.properties.code.enum, FINDING_CODES);
});

test('positive fixture: the inventory is exactly the committed expected file', async () => {
  const inventory = await positive();
  assert.equal(serializeInventory(inventory), readFileSync(join(fixtures, 'expected-inventory.json'), 'utf8'));
  assert.deepEqual(validate(schema, inventory), { valid: true, errors: [] });
  assert.deepEqual(inventory.findings, []);
});

test('positive fixture: each section says what the tree says', async () => {
  const inventory = await positive();
  assert.deepEqual(inventory.schema, { id: SCHEMA_ID, version: 1 });
  assert.deepEqual(inventory.revision, { sha: FIXTURE_REVISION, binding: 'asserted' });
  assert.equal(inventory.generatedAt, '2026-12-19T00:00:00Z');
  assert.deepEqual(inventory.workflows.map((w) => [w.path, w.name, w.pathFiltered, w.jobs.map((j) => j.id)]), [
    ['.github/workflows/ci.yml', 'CI', false, ['changes', 'ci-gate', 'lint', 'unit']],
    ['.github/workflows/design-acceptance.yml', 'Design acceptance contract', false, ['design-coverage']],
    ['.github/workflows/docs-preview.yml', 'Docs preview', true, ['preview']],
    ['.github/workflows/experience-geometry.yml', 'Experience geometry', false, ['experience-geometry']],
  ]);
  const [ci, , docs, geometry] = inventory.workflows;
  assert.deepEqual(ci.triggers.map((t) => [t.event, t.branches]), [['pull_request', []], ['push', ['main']]]);
  assert.deepEqual(ci.permissions, ['contents:read']);
  assert.deepEqual(ci.otherKeys, ['concurrency']);
  assert.deepEqual(geometry.triggers.map((t) => t.event), ['pull_request', 'push']);
  assert.deepEqual(geometry.permissions, ['*:read-all']);
  const unit = ci.jobs.find((j) => j.id === 'unit');
  assert.deepEqual(
    { name: unit.name, needs: unit.needs, if: unit.if, timeoutMinutes: unit.timeoutMinutes, runsOn: unit.runsOn, matrix: unit.matrix, steps: unit.steps, runSteps: unit.runSteps, routing: unit.routing },
    { name: 'Unit tests', needs: ['changes'], if: "needs.changes.outputs.full == 'true'", timeoutMinutes: 15, runsOn: ['ubuntu-latest'], matrix: true, steps: 3, runSteps: 2, routing: { workflowPathFiltered: false, conditional: true, routed: true, gateClass: 'routed' } },
  );
  assert.deepEqual(ci.jobs.map((j) => [j.id, j.routing.gateClass]), [['changes', 'always'], ['ci-gate', 'gate'], ['lint', 'always'], ['unit', 'routed']]);
  assert.deepEqual(ci.jobs.find((j) => j.id === 'ci-gate').needs, ['changes', 'lint', 'unit']);
  assert.deepEqual(ci.jobs.find((j) => j.id === 'changes').otherKeys, ['outputs']);
  // Trigger filters keep the order of the file; keys the entry does not carry are named.
  assert.deepEqual(docs.triggers, [
    { event: 'pull_request', branches: [], branchesIgnore: [], paths: ['docs/**', '!docs/private/**'], pathsIgnore: [], tags: [], tagsIgnore: [], types: [], cron: [], otherKeys: [] },
    { event: 'schedule', branches: [], branchesIgnore: [], paths: [], pathsIgnore: [], tags: [], tagsIgnore: [], types: [], cron: ['15 3 * * 1'], otherKeys: [] },
    { event: 'workflow_dispatch', branches: [], branchesIgnore: [], paths: [], pathsIgnore: [], tags: [], tagsIgnore: [], types: [], cron: [], otherKeys: ['inputs'] },
  ]);
  const preview = docs.jobs[0];
  assert.equal(preview.timeoutMinutes, "${{ fromJSON(vars.DOCS_TIMEOUT || '5') }}");
  assert.deepEqual(preview.permissions, ['contents:read', 'pull-requests:write']);
  assert.deepEqual(preview.routing, { workflowPathFiltered: true, conditional: false, routed: false, gateClass: 'not-applicable' });
  assert.deepEqual(preview.actions.map((a) => a.pin), ['local', 'sha', 'digest']);

  assert.deepEqual(inventory.actions.map((a) => [a.action, a.kind, a.pin, a.tag, a.references, a.workflows.length]), [
    ['./.github/actions/preview', 'local', 'local', null, 1, 1],
    ['actions/checkout', 'repository', 'sha', 'v1.2.3', 7, 4],
    ['actions/setup-node', 'repository', 'sha', 'v2.0.0', 1, 1],
    ['docker://example.invalid/tool', 'docker', 'digest', null, 1, 1],
  ]);

  const { inputDigest: gateDigest, ...gate } = inventory.gate;
  assert.match(gateDigest, /^[0-9a-f]{64}$/);
  assert.deepEqual({ ...gate, table: { ...gate.table, sha256: 'x' } }, {
    workflow: '.github/workflows/ci.yml', workflowPresent: true, job: 'ci-gate', jobPresent: true,
    table: { path: 'scripts/ci/gate.mjs', sha256: 'x', source: 'import', always: ['changes', 'lint'], routed: ['unit'] },
    needs: ['changes', 'lint', 'unit'], jobsNotInTable: [], tableJobsWithoutJob: [], needsNotInTable: [], tableJobsNotNeeded: [],
  });

  assert.deepEqual(inventory.tests.files, [
    { path: 'native/gap.test.ts', runByCi: false, declaredGap: true },
    { path: 'src/a/widget.test.ts', runByCi: true, declaredGap: false },
    { path: 'tools/shell/from-shell.test.mjs', runByCi: true, declaredGap: false },
    { path: 'tools/test_summary.py', runByCi: true, declaredGap: false },
    { path: 'tools/unit.test.mjs', runByCi: true, declaredGap: false },
  ]);
  assert.deepEqual([inventory.tests.total, inventory.tests.run, inventory.tests.notRun, inventory.tests.undeclaredNotRun, inventory.tests.staleGap], [5, 4, ['native/gap.test.ts'], [], []]);
  assert.deepEqual(inventory.tests.gap, { path: 'scripts/ci/test-discovery.mjs', source: 'import', declared: ['native/gap.test.ts'] });

  assert.deepEqual(inventory.migrations.d1.directories, ['migrations']);
  assert.deepEqual(inventory.migrations.d1.files.map((f) => [f.name, f.bytes]), [['0001_initial.sql', 46], ['0002_note.sql', 44]]);
  for (const file of inventory.migrations.d1.files) assert.equal(file.sha256, createHash('sha256').update(readFileSync(join(fixtures, 'tree', file.path))).digest('hex'));
  assert.deepEqual(inventory.migrations.durableObjects, [
    { environment: 'default', order: 1, tag: 'v1', classes: [{ kind: 'new_sqlite_classes', names: ['Alpha'] }] },
    { environment: 'default', order: 2, tag: 'v2', classes: [{ kind: 'deleted_classes', names: ['Alpha'] }, { kind: 'new_sqlite_classes', names: ['Beta', 'Gamma'] }] },
    { environment: 'preview', order: 1, tag: 'p1', classes: [{ kind: 'new_classes', names: ['Alpha'] }] },
  ]);

  // Claims come from the input file only, sorted by issue.
  assert.deepEqual(inventory.claims.items.map((c) => [c.issue, c.session, c.branch, c.baseSha]), [[901, 'Session A', 'sa/first', FIXTURE_REVISION], [902, 'Session B', 'sb/second', FIXTURE_REVISION]]);
  assert.equal(inventory.claims.source, 'input-file');
});

test('unknown stays unknown: without --settings no check is called required, and without --claims no claim is listed', async () => {
  const inventory = await positive({ claims: null });
  assert.deepEqual(inventory.requiredChecks.candidates.map((c) => c.check), REQUIRED_CHECK_CANDIDATES);
  for (const candidate of inventory.requiredChecks.candidates) {
    assert.equal(candidate.present, true);
    assert.equal(candidate.proposedBy, 457);
    assert.equal(candidate.enforcement.status, 'unknown');
    assert.match(candidate.enforcement.reason, /not in the repository tree/);
    assert.deepEqual(Object.keys(candidate.enforcement).sort(), ['reason', 'status']);
  }
  assert.equal(inventory.requiredChecks.settings.status, 'unknown');
  assert.deepEqual(inventory.claims, { source: 'none', sha256: null, reason: 'No --claims input was given. Claims are never fetched.', items: [] });
  // The schema itself refuses an enforcement claim without the owner-export basis.
  const forged = structuredClone(inventory);
  forged.requiredChecks.candidates[0].enforcement = { status: 'required', mechanism: 'ruleset' };
  assert.equal(validate(schema, forged).valid, false);
  forged.requiredChecks.candidates[0].enforcement = { status: 'unknown', reason: 'x', mechanism: 'ruleset' };
  assert.equal(validate(schema, forged).valid, false);
});

test('an owner export is recorded with its provenance; a check it does not list stays unknown', async () => {
  const inventory = await positive({ settings: input('inputs/settings.json') });
  const byCheck = Object.fromEntries(inventory.requiredChecks.candidates.map((c) => [c.check, c.enforcement]));
  assert.deepEqual(byCheck['ci-gate'], { status: 'required', mechanism: 'ruleset', basis: 'owner-export' });
  assert.deepEqual(byCheck['design-coverage'], { status: 'not-required', mechanism: 'none', basis: 'owner-export' });
  assert.deepEqual(byCheck['experience-geometry'], { status: 'unknown', reason: 'The owner export does not list this check.' });
  const { settings } = inventory.requiredChecks;
  assert.equal(settings.status, 'owner-supplied');
  assert.deepEqual(settings.provenance, { source: 'owner-export', exportedBy: 'repository owner', exportedAt: '2026-12-19T09:00:00Z', method: 'Synthetic fixture: typed by hand for the test' });
  assert.match(settings.sha256, /^[0-9a-f]{64}$/);
  assert.deepEqual(settings.requiredChecks.map((r) => r.check), ['ci-gate', 'design-coverage']);
  assert.equal(validate(schema, inventory).valid, true);
});

const cases = json(join(fixtures, 'cases.json')).cases;

test('the negative cases cover every case the issue names', () => {
  const names = cases.map((c) => c.name);
  assert.equal(new Set(names).size, names.length);
  for (const name of ['job missing from the gate table', 'unpinned action', 'test file not run', 'missing timeout', 'unparseable workflow: anchor', 'bad revision: abbreviated', 'settings claiming enforcement without provenance', 'duplicate claim for one issue'])
    assert.ok(names.includes(name), name);
  for (const item of cases) {
    if (item.expect.error) assert.ok(ERROR_CODES.includes(item.expect.error), item.name);
    else for (const f of item.expect.findings) assert.ok(FINDING_CODES.includes(f.code), item.name);
  }
});

for (const item of cases) {
  test(`negative fixture: ${item.name}`, async () => {
    const promise = generateInventory({ tree: caseTree(item), revision: item.revision ?? FIXTURE_REVISION, claims: input(item.claims), settings: input(item.settings), generatedAt: item.generatedAt ?? null });
    if (item.expect.error) {
      const error = await rejection(promise);
      assert.ok(error instanceof InventoryError, `${item.name}: expected ${item.expect.error}, got ${error ? error.stack : 'an inventory'}`);
      assert.equal(error.code, item.expect.error, error.message);
      assert.ok(error.message.startsWith(`${item.expect.error}: `));
      if (item.expect.yamlCode) assert.deepEqual([error.detail.yamlCode, error.detail.line], [item.expect.yamlCode, item.expect.line]);
      return;
    }
    const inventory = await promise;
    // Exactly the expected findings: nothing missing and nothing extra.
    assert.deepEqual(inventory.findings.map((f) => `${f.code} ${f.subject}`), item.expect.findings.map((f) => `${f.code} ${f.subject}`));
    for (const f of inventory.findings) assert.ok(f.message.length > 0);
    for (const [i, f] of item.expect.findings.entries()) if (f.messageIncludes) assert.ok(inventory.findings[i].message.includes(f.messageIncludes), `${item.name}: ${inventory.findings[i].message}`);
    assert.equal(validate(schema, inventory).valid, true);
  });
}

test('without importing: the gate table and the test gap are read from source text and agree', async () => {
  const imported = await positive();
  const fixed = await positive({ importModules: false });
  assert.equal(fixed.gate.table.source, 'static-parse');
  assert.equal(fixed.tests.gap.source, 'static-parse');
  fixed.gate.table.source = 'import';
  fixed.tests.gap.source = 'import';
  assert.deepEqual(fixed, imported);
  // The static reader refuses anything but a literal list of single-quoted strings.
  assert.deepEqual(staticStringList("export const A = [\n  // why\n  'x',\n  'y',\n];\n", 'A'), ['x', 'y']);
  assert.deepEqual(staticStringList('export const A = [];', 'A'), []);
  for (const source of ["export const A = ['x', other];", "export const A = ['x'].concat(B);", 'export const A = ["x"];', "const A = ['x'];", "export const A = [...B, 'x'];", "export const A = ['x' /* , 'y' */];"]) assert.equal(staticStringList(source, 'A'), null, source);
});

test('an import that disagrees with the source text is an error, not a choice', async () => {
  const tree = overlayTree(positiveTree(), { 'scripts/ci/gate.mjs': "export const ALWAYS = ['changes', 'lint'];\nexport const ROUTED = ['unit'];\nROUTED.push('late');\n" });
  const error = await rejection(generateInventory({ tree, revision: FIXTURE_REVISION }));
  assert.equal(error?.code, 'GATE_TABLE_MISMATCH');
});

test('deterministic: the same inputs give the same bytes, and input order does not matter', async () => {
  const first = serializeInventory(await positive());
  assert.equal(serializeInventory(await positive()), first);
  assert.ok(first.endsWith('}\n') && !first.includes('\r'));
  // A tree that lists the same files in another order.
  const base = positiveTree();
  const reversed = { kind: 'memory', paths: [...base.paths].reverse().sort(), read: base.read };
  assert.equal(serializeInventory(await positive({ tree: reversed })), first);
  // Keys are sorted at every depth.
  const sortedKeys = (node) => {
    if (Array.isArray(node)) return node.every(sortedKeys);
    if (node === null || typeof node !== 'object') return true;
    const keys = Object.keys(node);
    return keys.join('\0') === [...keys].sort().join('\0') && Object.values(node).every(sortedKeys);
  };
  assert.ok(sortedKeys(JSON.parse(first)));
  // No time unless one is passed in.
  assert.equal((await positive({ generatedAt: null })).generatedAt, null);
});

test('the schema rejects an altered inventory', async () => {
  const inventory = await positive();
  const altered = (change) => {
    const copy = structuredClone(inventory);
    change(copy);
    return validate(schema, copy).valid;
  };
  assert.equal(altered(() => {}), true);
  assert.equal(altered((i) => { i.extra = 1; }), false);
  assert.equal(altered((i) => { i.workflows[0].jobs[0].secret = 'x'; }), false);
  assert.equal(altered((i) => { i.revision.sha = 'main'; }), false);
  assert.equal(altered((i) => { i.schema.version = 2; }), false);
  assert.equal(altered((i) => { delete i.tests.notRun; }), false);
  assert.equal(altered((i) => { i.findings.push({ code: 'MADE_UP', subject: 'x', message: 'y' }); }), false);
  assert.equal(altered((i) => { i.migrations.d1.files[0].sha256 = 'abc'; }), false);
  assert.equal(altered((i) => { i.claims.items[0].baseSha = '1111111'; }), false);
  assert.equal(altered((i) => { i.claims = { source: 'none', sha256: null, reason: 'x', items: i.claims.items }; }), false);
  assert.equal(altered((i) => { i.generatedAt = 'today'; }), false);
  assert.equal(altered((i) => { i.gate.table.source = 'guess'; }), false);
});

test('inputs: readClaims, readSettings and readWrangler name what is wrong', () => {
  const code = (fn) => {
    try {
      fn();
    } catch (error) {
      return error.code;
    }
    return null;
  };
  assert.equal(code(() => readClaims('not json')), 'CLAIMS_UNREADABLE');
  assert.equal(code(() => readClaims('{"claims": [], "more": 1}')), 'CLAIMS_INVALID');
  assert.equal(code(() => readClaims('[]')), 'CLAIMS_INVALID');
  assert.deepEqual(readClaims('{"claims": []}').items, []);
  assert.equal(code(() => readSettings('not json')), 'SETTINGS_UNREADABLE');
  assert.equal(code(() => readSettings('[]')), 'SETTINGS_PROVENANCE_MISSING');
  const good = json(join(fixtures, 'inputs/settings.json'));
  const withChange = (change) => {
    const copy = structuredClone(good);
    change(copy);
    return code(() => readSettings(JSON.stringify(copy)));
  };
  assert.equal(withChange(() => {}), null);
  assert.equal(withChange((s) => { s.provenance.exportedBy = ' '; }), 'SETTINGS_PROVENANCE_MISSING');
  assert.equal(withChange((s) => { delete s.provenance.exportedAt; }), 'SETTINGS_PROVENANCE_MISSING');
  assert.equal(withChange((s) => { s.provenance = 'owner'; }), 'SETTINGS_PROVENANCE_MISSING');
  assert.equal(withChange((s) => { s.provenance.source = 'guess'; }), 'SETTINGS_INVALID');
  assert.equal(withChange((s) => { s.provenance.exportedAt = 'last week'; }), 'SETTINGS_INVALID');
  assert.equal(withChange((s) => { s.requiredChecks.push({ ...s.requiredChecks[0] }); }), 'SETTINGS_INVALID');
  assert.equal(withChange((s) => { s.requiredChecks[0] = { check: 'x', required: false, mechanism: 'ruleset' }; }), 'SETTINGS_INVALID');
  assert.equal(withChange((s) => { s.token = 'x'; }), 'SETTINGS_INVALID');

  assert.equal(withChange((s) => { s.provenance.exportedAt = '2026-99-99T99:99:99Z'; }), 'SETTINGS_INVALID');
  assert.equal(withChange((s) => { s.provenance.exportedAt = '2026-02-29T00:00:00Z'; }), 'SETTINGS_INVALID');
  assert.equal(withChange((s) => { s.provenance.exportedAt = '2028-02-29T23:59:59.5Z'; }), null);

  // Duplicate keys: JSON.parse would keep the last value; the input is refused instead.
  assert.equal(code(() => readClaims('{"claims": [{"issue": 1, "issue": 581, "session": "S", "baseSha": "' + 'a'.repeat(40) + '", "branch": "b", "scope": "s"}]}')), 'CLAIMS_INVALID');
  assert.equal(code(() => readClaims('{"claims": [], "claims": []}')), 'CLAIMS_INVALID');
  assert.equal(code(() => readSettings(readFileSync(join(fixtures, 'inputs/settings.json'), 'utf8').replace('"branch": "main"', '"branch": "develop", "branch": "main"'))), 'SETTINGS_INVALID');
  assert.equal(duplicateJsonKey('{"a": {"b": 1}, "b": [{"a": 1, "c": "a\\"b"}, {"a": 2}], "c": "\\"a\\""}'), null);
  assert.equal(duplicateJsonKey('{"a": [{"x": 1}], "b": {"x": 1, "y": {}, "x": 2}}'), 'x');
  assert.equal(duplicateJsonKey('{"a\\u0062": 1, "ab": 2}'), 'ab');

  assert.deepEqual(readWrangler('name = "x"\n'), { directories: [], durableObjects: [] });
  // Inline forms of the tables this reader reads, in the root or an [env.<name>] table, stop the run (regression: they were dropped).
  for (const source of [
    'name = "x"\nmigrations = [ { tag = "v1", new_sqlite_classes = ["A"] } ]\n',
    'name = "x"\nd1_databases = [ { binding = "DB", migrations_dir = "db" } ]\n',
    '"migrations" = [\n  { tag = "v1" },\n]\n',
    '[env.staging]\nname = "x"\nd1_databases = [ { binding = "DB" } ]\n',
    '[migrations]\ntag = "v1"\n',
    '[env.staging.d1_databases]\nbinding = "DB"\n',
    'env.staging.migrations = []\n',
    // Nested inline tables that wrangler reads as env.staging (regression: they were dropped with no error).
    'name = "x"\nenv = { staging = { migrations = [ { tag = "s1", new_classes = ["A"] } ] } }\n',
    'name = "x"\n[env]\nstaging = { d1_databases = [ { binding = "DB", migrations_dir = "db" } ] }\n',
    'env = { staging = { "migrations" = [] } }\n',
    "env = { 'staging' = { 'd1_databases' = [] } }\n",
    'env = { staging.migrations = [] }\n',
    'env = {\n  staging = {\n    migrations = [ { tag = "s1" } ]\n  }\n}\n',
    '[env]\nstaging = { name = "s", d1_databases = [] }\n',
    // Escaped spellings of the same keys (regression: \u escapes in a quoted key were blanked, not read).
    'env = { staging = { "migr\\u0061tions" = [ { tag = "v9", new_classes = ["X"] } ] } }\n',
    '[env]\nstaging = { "d1_databas\\u0065s" = [ { binding = "DB", migrations_dir = "other" } ] }\n',
    'env = { staging = { "migr\\U00000061tions" = [] } }\n',
    'env = { staging = { "migr\\x61tions" = [] } }\n',
    'env = { staging = { staging."d1\\u005fdatabases" = [] } }\n',
    // An escape TOML does not define, or a surrogate code point, is refused rather than guessed.
    'env = { staging = { "migr\\qations" = [] } }\n',
    'env = { staging = { "\\ud800" = [] } }\n',
    // TOML refuses a key set twice; a migrations_dir must stay inside the tree.
    '[[d1_databases]]\nbinding = "DB"\nmigrations_dir = "a"\nmigrations_dir = "b"\n',
    '[[d1_databases]]\nmigrations_dir = "../outside"\n',
    '[[d1_databases]]\nmigrations_dir = "/abs"\n',
    '[[d1_databases]]\nmigrations_dir = "db/../../x"\n',
    'name = "a"\nname = "b"\n',
  ]) assert.equal(code(() => readWrangler(source)), 'WRANGLER_UNREADABLE', source);
  // The key names inside a string, or an inline table without them, are not refused.
  // A \\xHH escape, which wrangler's smol-toml reads, is not refused in an ordinary value.
  assert.deepEqual(readWrangler('[vars]\nSEPARATOR = "\\x1f"\nA = { b = "\\x41" }\n'), { directories: [], durableObjects: [] });
  assert.deepEqual(readWrangler('name = "migrations = x"\n[vars]\nA = { b = "d1_databases" }\nenv_note = { migrations_note = 1 }\n'), { directories: [], durableObjects: [] });
  // A key may repeat in different tables, including two elements of one [[...]] list.
  assert.equal(readWrangler('[[migrations]]\ntag = "a"\n[[migrations]]\ntag = "b"\n').durableObjects.length, 2);
  // The same key names inside other tables are not migrations and are not read.
  assert.deepEqual(readWrangler('[[unsafe.bindings]]\nmigrations = "not wrangler migrations"\n'), { directories: [], durableObjects: [] });
  assert.deepEqual(readWrangler('[[d1_databases]]\nbinding = "DB"\n\n[[env.a.d1_databases]]\nmigrations_dir = "./db/migrations/"\n').directories, ['db/migrations', 'migrations']);
  for (const source of ['[[migrations]]\ntag = """v1"""\n', '[[migrations]]\ntag = v1\n', '[[migrations]]\ntag = "v1"\nnew_classes = "A"\n', '[[migrations]]\ntag = "v1"\nnew_classes = ["A"\n', 'not toml at all\n', '[[migrations]]\ntag = "a\\"b"\n', 'x = "open\n'])
    assert.equal(code(() => readWrangler(source)), 'WRANGLER_UNREADABLE', source);

  assert.deepEqual(classifyUses('actions/checkout@v4'), { kind: 'repository', action: 'actions/checkout', ref: 'v4', pin: 'tag' });
  assert.deepEqual(classifyUses('actions/checkout@main').pin, 'branch-or-other');
  assert.deepEqual(classifyUses('actions/checkout').pin, 'unpinned');
  assert.deepEqual(classifyUses('docker://alpine:3').pin, 'unpinned');
  assert.deepEqual(classifyUses(`owner/repo/path@${'a'.repeat(40)}`), { kind: 'repository', action: 'owner/repo/path', ref: 'a'.repeat(40), pin: 'sha' });
});

test('command line: arguments, exit status and output', async () => {
  const tree = join(fixtures, 'tree');
  const ok = await run([tree, '--revision', FIXTURE_REVISION, '--claims', join(fixtures, 'inputs/claims.json'), '--generated-at', '2026-12-19T00:00:00Z']);
  assert.equal(ok.status, 0);
  const inventory = JSON.parse(ok.stdout);
  assert.equal(inventory.revision.binding, 'asserted');
  // On disk the fixture tree has no test files, so its declared gap entry is stale: a finding, and still exit 0.
  assert.deepEqual(inventory.findings.map((f) => f.code), ['TEST_GAP_STALE']);
  assert.match(ok.stderr, /^check-inventory: 4 workflow\(s\), 7 job\(s\), 0 test file\(s\), 1 finding\(s\) at 1{40} \(asserted\)\n$/);
  const strict = await run([tree, '--revision', FIXTURE_REVISION, '--strict']);
  assert.equal(strict.status, 1);
  assert.match(strict.stderr, /TEST_GAP_STALE native\/gap\.test\.ts/);

  const status = async (...args) => {
    const result = await run(args);
    return [result.status, result.stdout, result.stderr.split(':')[1]?.trim()];
  };
  assert.deepEqual(await status(tree), [2, '', 'BAD_REVISION']);
  assert.deepEqual(await status(tree, '--revision', '1111111'), [2, '', 'BAD_REVISION']);
  assert.deepEqual(await status(tree, '--revision'), [2, '', 'USAGE']);
  assert.deepEqual(await status('--revision', FIXTURE_REVISION), [2, '', 'USAGE']);
  assert.deepEqual(await status(tree, '--revision', FIXTURE_REVISION, '--fetch-claims'), [2, '', 'USAGE']);
  assert.deepEqual(await status(tree, 'second', '--revision', FIXTURE_REVISION), [2, '', 'USAGE']);
  assert.deepEqual(await status(tree, '--revision', FIXTURE_REVISION, '--git-objects', '--asserted-revision'), [2, '', 'USAGE']);
  assert.deepEqual(await status(join(fixtures, 'no-such-tree'), '--revision', FIXTURE_REVISION), [2, '', 'TREE_UNREADABLE']);
  assert.deepEqual(await status(tree, '--revision', FIXTURE_REVISION, '--claims', join(fixtures, 'inputs/none.json')), [2, '', 'CLAIMS_UNREADABLE']);
  assert.deepEqual(await status(tree, '--revision', FIXTURE_REVISION, '--claims', join(fixtures, 'inputs/claims-duplicate.json')), [2, '', 'CLAIM_DUPLICATE_ISSUE']);
  assert.deepEqual(await status(tree, '--revision', FIXTURE_REVISION, '--settings', join(fixtures, 'inputs/settings-no-provenance.json')), [2, '', 'SETTINGS_PROVENANCE_MISSING']);
  assert.deepEqual(await status(tree, '--revision', FIXTURE_REVISION, '--generated-at', 'now'), [2, '', 'BAD_GENERATED_AT']);
  assert.equal(parseArgs([tree, '--revision', FIXTURE_REVISION, '--no-import']).importModules, false);
  // Importing runs the inspected tree's code: the default for --git-objects is not to.
  assert.equal(parseArgs([tree, '--revision', FIXTURE_REVISION]).importModules, true);
  assert.equal(parseArgs([tree, '--revision', FIXTURE_REVISION, '--git-objects']).importModules, false);
  assert.equal(parseArgs([tree, '--revision', FIXTURE_REVISION, '--git-objects', '--import']).importModules, true);
  assert.deepEqual(await status(tree, '--revision', FIXTURE_REVISION, '--import', '--no-import'), [2, '', 'USAGE']);
  assert.deepEqual(await status(tree, '--revision', FIXTURE_REVISION, '--generated-at', '2026-13-45T25:61:61Z'), [2, '', 'BAD_GENERATED_AT']);

  // As a process: stdout is the inventory alone, and --out writes the same bytes.
  const dir = mkdtempSync(join(tmpdir(), 'check-inventory-'));
  try {
    const out = join(dir, 'inventory.json');
    const child = spawnSync(process.execPath, [script, tree, '--revision', FIXTURE_REVISION, '--out', out], { encoding: 'utf8' });
    assert.deepEqual([child.status, child.stdout], [0, '']);
    const piped = spawnSync(process.execPath, [script, tree, '--revision', FIXTURE_REVISION], { encoding: 'utf8' });
    assert.equal(piped.stdout, readFileSync(out, 'utf8'));
    const failed = spawnSync(process.execPath, [script, tree, '--revision', 'HEAD'], { encoding: 'utf8' });
    assert.deepEqual([failed.status, failed.stdout], [2, '']);
    assert.match(failed.stderr, /^check-inventory: BAD_REVISION: /);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('revision binding: Git objects, a verified work tree, and a work tree that is not the revision', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'check-inventory-git-'));
  const env = { ...process.env, GIT_AUTHOR_NAME: 'fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid', GIT_COMMITTER_NAME: 'fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid', GIT_AUTHOR_DATE: '2026-01-01T00:00:00Z', GIT_COMMITTER_DATE: '2026-01-01T00:00:00Z', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
  const git = (...args) => execFileSync('git', args, { cwd: dir, env, encoding: 'utf8' }).trim();
  try {
    cpSync(join(fixtures, 'tree'), dir, { recursive: true });
    for (const [path, body] of Object.entries(json(join(fixtures, 'overlay.json')).files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), body);
    }
    git('init', '--quiet', '--initial-branch=main');
    git('add', '--all');
    git('commit', '--quiet', '--no-gpg-sign', '-m', 'fixture');
    const head = git('rev-parse', 'HEAD');
    const expected = serializeInventory(await generateInventory({ tree: positiveTree(), revision: head, binding: 'git-objects' }));

    const fromObjects = await run([dir, '--revision', head, '--git-objects', '--import']);
    assert.equal(fromObjects.status, 0, fromObjects.stderr);
    assert.equal(fromObjects.stdout, expected);
    // Without --import, a commit read from Git objects runs none of its own code: the lists come from source text.
    const notImported = await run([dir, '--revision', head, '--git-objects']);
    assert.equal(notImported.stdout, expected.replaceAll('"source": "import"', '"source": "static-parse"'));
    const verified = await run([dir, '--revision', head]);
    assert.equal(JSON.parse(verified.stdout).revision.binding, 'worktree-verified');
    assert.equal(verified.stdout, expected.replace('"binding": "git-objects"', '"binding": "worktree-verified"'));

    // Another revision, or a changed tracked file: the work tree is not what --revision says.
    const other = await run([dir, '--revision', FIXTURE_REVISION]);
    assert.deepEqual([other.status, other.stdout], [2, '']);
    assert.match(other.stderr, /REVISION_MISMATCH: the work tree is at /);
    const missing = await run([dir, '--revision', FIXTURE_REVISION, '--git-objects']);
    assert.match(missing.stderr, /TREE_UNREADABLE: commit 1{40} cannot be read/);
    writeFileSync(join(dir, 'migrations/0002_note.sql'), 'ALTER TABLE fixture_a ADD COLUMN changed TEXT;\n');
    const dirty = await run([dir, '--revision', head]);
    assert.equal(dirty.status, 2);
    assert.match(dirty.stderr, /REVISION_MISMATCH: the work tree has 1 changed tracked file/);
    // Git objects ignore the work tree: still the committed bytes.
    assert.equal((await run([dir, '--revision', head, '--git-objects', '--import'])).stdout, expected);
    // Saying so explicitly reads the changed file and records that nothing checked the revision.
    const asserted = JSON.parse((await run([dir, '--revision', head, '--asserted-revision'])).stdout);
    assert.equal(asserted.revision.binding, 'asserted');
    assert.notEqual(asserted.migrations.d1.files[1].sha256, JSON.parse(expected).migrations.d1.files[1].sha256);
    assert.throws(() => gitObjectTree(dir, 'main'), { code: 'BAD_REVISION' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('compareInventories compares a part only when its inputs are the same bytes', async () => {
  const committed = await positive();
  assert.deepEqual(compareInventories(committed, await positive()).differences, []);
  assert.deepEqual(compareInventories(committed, await positive()).skipped, []);
  // A new migration: that section is skipped, the rest is still compared and equal.
  const moved = await positive({ tree: overlayTree(positiveTree(), { 'migrations/0003_more.sql': 'SELECT 1;\n' }) });
  const result = compareInventories(committed, moved);
  // The findings are compared only when nothing was skipped.
  assert.deepEqual([result.skipped, result.differences], [['findings', 'migrations'], []]);
  assert.ok(result.compared.includes('gate') && result.compared.includes('workflows:.github/workflows/ci.yml'));
  // The same inputs with a different answer is a difference, wherever it is.
  for (const [name, change] of [
    ['gate', (i) => { i.gate.table.always.push('x'); }],
    ['tests', (i) => { i.tests.files[0].runByCi = true; }],
    ['migrations', (i) => { i.migrations.d1.count = 9; }],
    ['workflows:.github/workflows/ci.yml', (i) => { i.workflows[0].jobs[0].timeoutMinutes = 99; }],
    ['requiredChecks', (i) => { i.requiredChecks.candidates[0].enforcement = { status: 'required', mechanism: 'ruleset', basis: 'owner-export' }; }],
    ['actions', (i) => { i.actions[1].pin = 'tag'; }],
    ['claims', (i) => { i.claims.items.pop(); }],
    ['revision.sha', (i) => { i.revision.sha = 'f'.repeat(40); }],
    ['findings', (i) => { i.findings.push({ code: 'TEST_NOT_RUN', subject: 'x', message: 'y' }); }],
  ]) {
    const altered = structuredClone(committed);
    change(altered);
    assert.deepEqual(compareInventories(altered, committed).differences, [name]);
  }
  // A changed workflow file: its entry and what is derived from all workflows are skipped.
  const edited = await positive({ tree: caseTree({ name: 'edit', replace: [{ path: '.github/workflows/docs-preview.yml', find: 'name: Docs preview', with: 'name: Docs' }] }) });
  assert.deepEqual(compareInventories(committed, edited).skipped, ['actions', 'findings', 'requiredChecks', 'tests', 'workflows:.github/workflows/docs-preview.yml']);
});

test('the committed baseline inventory is canonical, valid and bound to the baseline', () => {
  const text = readFileSync(join(root, COMMITTED), 'utf8');
  const committed = JSON.parse(text);
  assert.equal(serializeInventory(committed), text);
  assert.deepEqual(validate(schema, committed), { valid: true, errors: [] });
  assert.deepEqual(committed.revision, { sha: BASELINE, binding: 'git-objects' });
  assert.ok(COMMITTED.includes(BASELINE.slice(0, 7)));
  assert.equal(committed.generatedAt, null);
  assert.deepEqual(committed.claims.items.map((c) => [c.issue, c.session, c.baseSha, c.branch]), [
    [581, 'Session 01', BASELINE, 's01/int-01-check-inventory'],
    [582, 'Session 01', BASELINE, 's01/int-02-threat-authority'],
    [583, 'Session 01', BASELINE, 's01/int-03-closed-schemas'],
    [598, 'Session 01', BASELINE, 's01/int-18-resource-plan'],
  ]);
  assert.deepEqual(readClaims(readFileSync(join(root, COMMITTED_CLAIMS))), committed.claims);
  // Settings were not readable, so nothing is called required.
  assert.equal(committed.requiredChecks.settings.status, 'unknown');
  assert.deepEqual(committed.requiredChecks.candidates.map((c) => [c.check, c.present, c.enforcement.status]), REQUIRED_CHECK_CANDIDATES.map((check) => [check, true, 'unknown']));
  assert.deepEqual(committed.findings, []);
  assert.equal(committed.gate.table.always.length + committed.gate.table.routed.length, 16);
  assert.equal(committed.migrations.d1.count, 30);
});

test('the committed baseline inventory still matches every part of this tree whose inputs are unchanged', async () => {
  const committed = json(join(root, COMMITTED));
  const current = await generateInventory({ tree: directoryTree(root), revision: BASELINE, claims: readFileSync(join(root, COMMITTED_CLAIMS)) });
  assert.equal(validate(schema, current).valid, true);
  const { compared, differences } = compareInventories(committed, current);
  assert.deepEqual(differences, []);
  for (const always of ['schema', 'generatedAt', 'claims', 'revision.sha']) assert.ok(compared.includes(always), always);
});

test('the committed baseline inventory is byte for byte what the generator reads from the baseline commit', async (t) => {
  let tree;
  try {
    tree = gitObjectTree(root, BASELINE);
  } catch (error) {
    if (error.code !== 'TREE_UNREADABLE') throw error;
    // A shallow clone (CI fetches two commits) or an export without Git objects.
    t.skip(`the baseline commit ${BASELINE} is not in this clone's Git objects`);
    return;
  }
  const regenerated = await generateInventory({ tree, revision: BASELINE, binding: 'git-objects', importModules: true, claims: readFileSync(join(root, COMMITTED_CLAIMS)) });
  assert.equal(serializeInventory(regenerated), readFileSync(join(root, COMMITTED), 'utf8'));
});

test('timeout-minutes: a positive number or one expression; anything else stops the run (regression: "30m", -5 and 0 were accepted)', async () => {
  const withTimeout = (value) => generateInventory({ tree: caseTree({ name: 't', replace: [{ path: '.github/workflows/experience-geometry.yml', find: 'timeout-minutes: 5', with: `timeout-minutes: ${value}` }] }), revision: FIXTURE_REVISION });
  for (const value of ['30m', '-5', '0', '0.0', 'true', "'10'", '"${{ a }} ${{ b }}"', '"x ${{ a }}"', '"${{ }}"', '"${{}}"', '"${{   }}"']) {
    const error = await rejection(withTimeout(value));
    assert.equal(error?.code, 'WORKFLOW_SHAPE', `timeout-minutes: ${value} must be refused, got ${error ? error.message : 'an inventory'}`);
    assert.match(error.message, /timeout-minutes must be a positive number of minutes or one \$\{\{ \}\} expression/);
  }
  // Infinity is not even read by the YAML subset.
  assert.equal((await rejection(withTimeout('.inf')))?.code, 'WORKFLOW_UNPARSEABLE');
  for (const [value, recorded] of [['10', 10], ['0.5', 0.5], ['"${{ inputs.minutes }}"', '${{ inputs.minutes }}']]) {
    const inventory = await withTimeout(value);
    assert.equal(inventory.workflows.find((w) => w.path.endsWith('experience-geometry.yml')).jobs[0].timeoutMinutes, recorded, value);
  }
  // The schema says the same, so an inventory edited after the fact is refused too.
  const inventory = await positive();
  for (const bad of [0, -5, '30m', true, '${{ }}', '${{}}']) {
    const copy = structuredClone(inventory);
    copy.workflows[0].jobs[0].timeoutMinutes = bad;
    assert.equal(validate(schema, copy).valid, false, JSON.stringify(bad));
  }
});

test('ISO times must name a real instant', () => {
  // Years 0000-0099 are real years too (regression: Date.UTC read them as 1900-1999 and refused them).
  for (const ok of ['2026-12-19T00:00:00Z', '2028-02-29T23:59:59.999Z', '0050-06-01T00:00:00Z', '0004-02-29T00:00:00Z', '0000-01-01T00:00:00Z']) assert.equal(isIsoTime(ok), true, ok);
  assert.equal(isIsoTime('0099-02-29T00:00:00Z'), false);
  for (const bad of ['2026-99-99T99:99:99Z', '2026-13-45T25:61:61Z', '2026-02-29T00:00:00Z', '2026-12-19T24:00:00Z', '2026-12-19 00:00:00Z', '2026-12-19T00:00:00+01:00', null]) assert.equal(isIsoTime(bad), false, String(bad));
});

test('an owner export for another branch decides nothing about the candidates', async () => {
  const exported = json(join(fixtures, 'inputs/settings.json'));
  exported.branch = 'develop';
  const inventory = await positive({ settings: JSON.stringify(exported) });
  assert.equal(inventory.requiredChecks.settings.branch, 'develop');
  for (const candidate of inventory.requiredChecks.candidates) assert.deepEqual(candidate.enforcement, { status: 'unknown', reason: 'The owner export is for branch develop, not main.' }, candidate.check);
});

test('fixtures are synthetic and the fixture tree holds no file with a test name', () => {
  // scripts/ci/test-discovery.test.mjs counts tracked test-named files; the fixture's test files live in overlay.json.
  const listed = directoryTree(join(fixtures, 'tree')).paths;
  assert.deepEqual(listed.filter((p) => /\.test\.|(^|\/)test_[^/]+\.py$|_test\.py$/.test(p)), []);
  assert.deepEqual(readdirSync(fixtures).sort(), ['cases.json', 'expected-inventory.json', 'inputs', 'overlay.json', 'tree']);
  assert.equal(memoryTree({ 'a/b.txt': 'x' }).read('a/b.txt').toString(), 'x');
  assert.equal(memoryTree({}).read('missing'), null);
});
