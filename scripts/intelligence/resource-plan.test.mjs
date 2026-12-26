// Private resource plan and cost review (SCENO-INT-18, #598): the committed
// plan and its schema, the production names read from this tree, adversarial
// plan mutations and example-file edits with their exact findings, and the
// command line.
// Run with `node --test scripts/intelligence/*.test.mjs` (no npm install needed).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { committedMatrix } from './authority.mjs';
import { checkSchema, validate } from './json-schema.mjs';
import {
  DAILY_CRON_INTERVAL_DAYS, ERROR_CODES, EXAMPLE_PATH, FINDING_CODES, MATRIX_PATH, METRICS_EXAMPLE_PATH, MAX_DLQ_RETENTION_DAYS, MAX_KEY_CACHE_SECONDS, MAX_RETRIES, OWNER_ALERT_PLACEHOLDER, PLAN_CONTRACT, PLAN_PATH, PLAN_SCHEMA_ID, PLAN_SCHEMA_PATH, PRICE_SOURCE_DIR, PRODUCTION_SOURCES,
  checkCommittedPlan, checkPlan, checkPlanInTree, expectedExamplePairs, expectedMetricsExamplePairs, findWranglerConfigs, isBoundedCron, isDailyCron, isRepositoryPath, isSafePlaceholder, isUtcTime,
  ResourcePlanError, readDotenvKeys, readEnvInterface, readProductionSources, readWranglerEntries, readWranglerPairs, run,
} from './resource-plan.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const fixtures = fileURLToPath(new URL('./fixtures/int-18/', import.meta.url));
const json = (path) => JSON.parse(readFileSync(path, 'utf8'));
const readText = (path) => readFileSync(join(root, path), 'utf8');
const BASELINE = '9f0cde63ad632c58d2c03a0cfa8896b4de8438ce';
const plan = json(join(root, PLAN_PATH));
const matrix = committedMatrix();
const production = readProductionSources(readText, PRODUCTION_SOURCES);
const exampleSource = readText(EXAMPLE_PATH);
const metricsExampleSource = readText(METRICS_EXAMPLE_PATH);
const exists = (path) => existsSync(join(root, path));
/** Fixture cases may cite the synthetic price file; cases with checkerDefaults use the checker's own price directory. */
const FIXTURE_PRICE_DIR = 'scripts/intelligence/fixtures/int-18/';
const contextFor = (m) => (m.checkerDefaults ? { production, matrix, exists } : { production, matrix, exists, priceSourceDir: FIXTURE_PRICE_DIR });
const mutations = json(join(fixtures, 'plan-mutations.json'));
const exampleEdits = json(join(fixtures, 'example-edits.json'));
const codes = (result) => [...new Set(result.findings.map((f) => f.code))].sort();

function applyOps(doc, ops) {
  const out = structuredClone(doc);
  for (const { op, path, value } of ops) {
    const segs = path.split('/').slice(1);
    const resolve = (container, seg) => {
      const m = /^\[(.+)\]$/.exec(seg);
      if (!m) return seg;
      const index = container.findIndex((e) => [e.id, e.name, e.expression, e.resource].includes(m[1]));
      assert.ok(index >= 0, `${path}: nothing matches ${seg}`);
      return index;
    };
    let parent = out;
    for (const seg of segs.slice(0, -1)) {
      const key = resolve(parent, seg);
      assert.ok(key in parent, `${path}: ${seg} does not exist`);
      parent = parent[key];
    }
    const last = segs.at(-1);
    if (op === 'add' && last === '-') parent.push(value);
    else {
      const key = resolve(parent, last);
      if (op === 'add') parent[key] = value;
      else if (op === 'replace') {
        assert.ok(key in parent, `${path} does not exist`);
        parent[key] = value;
      } else if (op === 'remove') {
        assert.ok(key in parent, `${path} does not exist`);
        if (Array.isArray(parent)) parent.splice(key, 1);
        else delete parent[key];
      } else assert.fail(`unknown op ${op}`);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// The schema and the committed plan.

test('the schema is closed, uses only implemented keywords and carries the v1 id', () => {
  const schema = json(join(root, PLAN_SCHEMA_PATH));
  checkSchema(schema);
  assert.equal(schema.$id, PLAN_SCHEMA_ID);
  assert.equal(schema.properties.contract.const, PLAN_CONTRACT);
  assert.equal(PLAN_CONTRACT, 'scenographist.intelligence.resource-plan/1');
  let objects = 0;
  const walk = (node) => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (node === null || typeof node !== 'object') return;
    if (node.type === 'object' || (Array.isArray(node.type) && node.type.includes('object')) || 'properties' in node) {
      objects++;
      assert.equal(node.additionalProperties, false, 'an object schema is open');
    }
    Object.values(node).forEach(walk);
  };
  walk(schema);
  assert.ok(objects > 10);
});

test('the committed plan matches its schema, has no finding and is bound to the baseline revision', () => {
  const schema = json(join(root, PLAN_SCHEMA_PATH));
  assert.deepEqual(validate(schema, plan), { valid: true, errors: [] });
  const result = checkCommittedPlan(root);
  assert.deepEqual(result.findings, []);
  assert.equal(result.ok, true);
  assert.equal(plan.revision, BASELINE);
  assert.deepEqual(plan.schema, { id: PLAN_SCHEMA_ID, version: 1 });
});

test('the committed plan provisions nothing: every step is not-approved, the ceiling is 0 and every cost is unknown', () => {
  assert.ok(plan.approvals.steps.length >= 8);
  for (const step of plan.approvals.steps) assert.deepEqual([step.id, step.status, step.approval], [step.id, 'not-approved', null]);
  assert.equal(plan.status, 'plan-only');
  assert.equal(plan.account.status, 'unknown');
  assert.equal(plan.access.application.hostnameStatus, 'unknown');
  const { costs } = checkCommittedPlan(root);
  assert.deepEqual(costs, {
    currency: 'USD', ceiling: 0, estimatedTotal: 0, estimatedResources: [],
    unknownResources: ['access', 'd1-keys', 'd1-metadata', 'dlq-processing', 'owner-alert', 'queue-processing', 'r2-objects', 'r2-quarantine', 'worker', 'worker-dlq-metrics'],
  });
  // No price is invented: every line is unknown, and every assumption is labelled as one.
  for (const line of plan.budget.lines) {
    assert.equal(line.kind, 'unknown');
    for (const a of line.assumptions) assert.equal(a.status, 'assumption');
  }
  assert.equal(plan.killSwitch.initialState, 'engaged');
  assert.deepEqual(plan.killSwitch.release, ['owner']);
});

test('the public key registry, the kill switch request, the dead-letter retention and the owner alert are declared as the owner decided', () => {
  // Public key registry: a D1 table in the planned metadata database, written by the owner alone, cached at most 60 s.
  assert.deepEqual({ ...plan.publicKeyRegistry, purpose: undefined }, {
    database: 'd1-keys', table: 'ingestion_public_keys', rowSchema: 'schemas/intelligence/ingestion-public-keys.schema.json',
    authorityResource: 'public-key-registry', writers: ['owner'], maxCacheSeconds: 60, owningIssue: 599, purpose: undefined,
  });
  assert.equal(MAX_KEY_CACHE_SECONDS, 60);
  // Its own database, bound only read-only (SELECT only, tested by #599); the metadata database is bound read-write and holds no key.
  const keysDb = plan.databases.find((d) => d.id === plan.publicKeyRegistry.database);
  assert.deepEqual([keysDb.name, keysDb.binding, keysDb.bindingUse, keysDb.bindingEnforcement.allowedStatements, keysDb.bindingEnforcement.enforcedBy, keysDb.authorityResource], ['sceno-intel-keys', 'INTEL_KEYS', 'read-only', 'select', 599, 'public-key-registry']);
  assert.deepEqual(plan.databases.filter((d) => d.bindingUse === 'read-write').map((d) => d.id), ['d1-metadata']);
  assert.doesNotMatch(plan.databases.find((d) => d.id === 'd1-metadata').purpose, /ingestion_public_keys|public key registry/);
  assert.equal(matrix.ingestion.authentication.keyManagement.maxRegistryCacheSeconds, plan.publicKeyRegistry.maxCacheSeconds);
  for (const action of ['write', 'revoke']) assert.deepEqual(matrix.rules.filter((r) => r.actions.includes(action) && r.resources.includes('public-key-registry')).map((r) => r.identity), ['owner'], action);
  assert.doesNotMatch(JSON.stringify(plan), /at once|immediately/, 'revocation takes effect within the cache bound, not at once');
  // Kill switch: the reviewer engages with the signed kill-switch kind, which only the reviewer may post.
  assert.equal(plan.killSwitch.engageRequestKind, 'kill-switch');
  assert.ok(matrix.ingestion.kinds.includes('kill-switch'));
  assert.deepEqual(matrix.ingestion.writers.filter((w) => w.kinds.includes('kill-switch')).map((w) => w.identity), ['reviewer']);
  assert.match(plan.killSwitch.mechanism, /after verifyIngestionRequest allows it and before any write/);
  // Dead-letter queue: no consumer, owner-approved replay, 14 days' retention, a metrics-only binding and a daily status row.
  const [dlq] = plan.deadLetterQueues;
  assert.deepEqual([dlq.consumer, dlq.replay, dlq.messageRetentionDays, dlq.retentionSetAt], ['none', 'owner-approval', MAX_DLQ_RETENTION_DAYS, 'provisioning']);
  assert.deepEqual([dlq.metricsBinding.binding, dlq.metricsBinding.use, dlq.metricsBinding.sendCalls, dlq.metricsBinding.enforcedBy], ['INTEL_DLQ_METRICS', 'metrics-only', 'forbidden', 601]);
  // The ingestion Worker reaches the metrics through a service binding; only the metrics Worker holds a producer on the queue (owner decision, #601).
  assert.deepEqual([dlq.metricsBinding.kind, dlq.metricsBinding.service, dlq.metricsBinding.producerBinding], ['service', plan.metricsWorker.name, 'INTEL_DLQ']);
  assert.deepEqual([plan.metricsWorker.workersDev, plan.metricsWorker.previewUrls, plan.metricsWorker.routes, plan.metricsWorker.owningIssue], [false, false, [], 601]);
  assert.deepEqual([dlq.monitoring.cron, dlq.monitoring.statusTable, dlq.monitoring.expiryWarningDays, dlq.monitoring.alert], ['17 3 * * *', 'dlq_status', 10, 'owner-alert']);
  // Owner alert: a placeholder address for good, codes and counts only, and its own not-approved provision step.
  assert.equal(plan.ownerAlert.destinationAddress, OWNER_ALERT_PLACEHOLDER);
  assert.equal(plan.ownerAlert.content, 'codes-and-counts');
  assert.deepEqual(plan.approvals.steps.find((s) => s.id === 'provision-owner-alert'), { id: 'provision-owner-alert', action: 'provision', resources: ['owner-alert'], status: 'not-approved', approval: null });
  assert.doesNotMatch(JSON.stringify(plan) + exampleSource, /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/, 'no email address in the plan or the example');
});

test('the plan uses the identities and kill-switch resources of the INT-02 authority matrix', () => {
  const ids = matrix.identities.map((i) => i.id);
  for (const s of plan.secrets) assert.ok(['collector', 'reviewer'].includes(s.holder) && ids.includes(s.holder), s.name);
  const releasers = matrix.rules.filter((r) => r.actions.includes('release') && r.resources.includes('kill-switch')).map((r) => r.identity);
  assert.deepEqual(releasers, ['owner']);
  assert.ok(matrix.resources.some((r) => r.id === 'kill-switch') && matrix.resources.some((r) => r.id === 'gpu-budget'));
  assert.ok(plan.killSwitch.disables.includes('gpu-consumption'));
});

// ---------------------------------------------------------------------------
// Production names come from the tree at test time.

test('production names and ids are read from the tree, not copied into the checker', () => {
  for (const name of ['scenographist', 'scenographist-production', 'scenographist-production-assets', 'scenographist-production-generation', 'scenographist-production-generation-dlq', 'scenographist-preview', 'DB', 'BUCKET', 'GENERATION_QUEUE', 'SESSION_SECRET', 'GenerationJob'])
    assert.ok(production.names.includes(name), name);
  assert.ok(production.ids.includes('00000000-0000-0000-0000-000000000000'));
  assert.deepEqual(production.sources.map((s) => [s.path, s.kind]), [['wrangler.toml', 'wrangler'], ['cloudflare-pages/wrangler.toml', 'wrangler'], ['worker/env.ts', 'env-interface'], ['.dev.vars.example', 'dotenv-example']]);
  const source = readText('scripts/intelligence/resource-plan.mjs');
  assert.doesNotMatch(source, /scenographist-production/, 'the checker does not hard-code production names');
});

test('a production name that changes in the tree is caught: a wrangler.toml naming the plan bucket collides', () => {
  const altered = (path) => (path === 'wrangler.toml' ? `${readText(path)}\n[[env.other.r2_buckets]]\nbinding = "OTHER"\nbucket_name = "sceno-intel-objects"\n` : readText(path));
  const prod = readProductionSources(altered, PRODUCTION_SOURCES);
  const result = checkPlan(plan, { production: prod, matrix, exists });
  assert.deepEqual(codes(result), ['name-collides-with-production']);
  // The bucket name collides, and a production name now starts with the plan's prefix.
  assert.deepEqual(result.findings.map((f) => f.path), ['/buckets/0/name', '/namePrefix']);
});

test('the production reader fails closed on what it cannot read', () => {
  const reads = (files) => (path) => {
    if (!(path in files)) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
    return files[path];
  };
  const err = (fn) => {
    try {
      fn();
    } catch (error) {
      return error.code;
    }
    return null;
  };
  assert.equal(err(() => readProductionSources(reads({}), ['wrangler.toml'])), 'PRODUCTION_SOURCE_UNREADABLE');
  assert.equal(err(() => readProductionSources(reads({ 'x.json': '{}' }), ['x.json'])), 'PRODUCTION_SOURCE_UNSUPPORTED');
  // Regression: [vars] keys and [secrets] required names are binding names in the production env, and were not read.
  const vars = readProductionSources(reads({ 'wrangler.toml': 'name = "w"\n[vars]\nINTEL_DB = "shared"\n[env.staging.vars]\nSTAGE_ONLY = "1"\n[secrets]\nrequired = ["INTEL_REVIEWER_SIGNING_KEY"]\n' }), ['wrangler.toml']);
  for (const n of ['INTEL_DB', 'STAGE_ONLY', 'INTEL_REVIEWER_SIGNING_KEY']) assert.ok(vars.names.includes(n), n);
  assert.ok(!vars.names.includes('shared'));
  assert.equal(err(() => readProductionSources(reads({ 'wrangler.toml': '[secrets]\nrequired = "X"\n' }), ['wrangler.toml'])), 'PRODUCTION_SOURCE_UNREADABLE');
  // Regression: inline and dotted forms of vars and secrets were skipped silently; they now stop the check.
  for (const text of [
    'name = "w"\nvars = { INLINE_VAR = "x" }\n',
    '[env.staging]\nvars = { ENV_INLINE = "x" }\n',
    'vars.DOTTED_VAR = "x"\n',
    '[env.staging]\nvars.ENV_DOTTED = "x"\n',
    'secrets = { required = ["INLINE_SECRET"] }\n',
    'secrets.required = ["DOTTED_SECRET"]\n',
    '"vars" = { Q = "x" }\n',
    // Regression: env.<name>.vars and secrets reached through [env], dotted keys, inline env or subtables.
    'name = "w"\nenv.staging.vars.FOO = "x"\n',
    'name = "w"\n[env]\nstaging.vars.FOO = "x"\n',
    'name = "w"\n[env]\nstaging = { vars = { FOO = "x" } }\n',
    'name = "w"\nenv = { staging = { vars = { FOO = "x" } } }\n',
    'name = "w"\n[env.staging]\nlimits = { "v\\u0061rs" = { FOO = "x" } }\n',
    'name = "w"\nenv.staging.secrets.required = ["SEC"]\n',
    'name = "w"\n[vars]\nFOO.a = "1"\n',
    'name = "w"\n[vars.FOO]\na = "1"\n',
    'name = "w"\n[env.p.vars.FOO]\na = "1"\n',
  ]) assert.equal(err(() => readProductionSources(reads({ 'wrangler.toml': text }), ['wrangler.toml'])), 'PRODUCTION_SOURCE_UNREADABLE', text);
  // Regression: pipelines, dispatch namespaces, secrets-store secrets, analytics datasets, mTLS certificates,
  // VPC services and string routes named or identified resources but were neither read nor refused.
  const more = readProductionSources(reads({ 'wrangler.toml': 'name = "w"\nroute = "a.example/*"\nroutes = ["b.example/*"]\n[[env.production.pipelines]]\nbinding = "PIPE"\npipeline = "p-name"\n[[env.production.dispatch_namespaces]]\nbinding = "D"\nnamespace = "ns-name"\n[[secrets_store_secrets]]\nbinding = "S"\nstore_id = "store-1"\nsecret_name = "sec-name"\n[[analytics_engine_datasets]]\nbinding = "AE"\ndataset = "ds-name"\n[[mtls_certificates]]\nbinding = "M"\ncertificate_id = "cert-1"\n[[vpc_services]]\nbinding = "V"\nservice_id = "svc-1"\n' }), ['wrangler.toml']);
  for (const n of ['a.example/*', 'b.example/*', 'p-name', 'ns-name', 'sec-name', 'ds-name']) assert.ok(more.names.includes(n), n);
  for (const id of ['store-1', 'cert-1', 'svc-1']) assert.ok(more.ids.includes(id), id);
  // Regression: an environment named vars or secrets was read as a vars or secrets table.
  assert.deepEqual(readProductionSources(reads({ 'wrangler.toml': '[env.vars]\nname = "worker-in-env-vars"\n' }), ['wrangler.toml']).names, ['worker-in-env-vars']);
  assert.deepEqual(readProductionSources(reads({ 'wrangler.toml': '[env.secrets]\nname = "wsec"\nrequired = ["A"]\n' }), ['wrangler.toml']).names, ['wsec']);
  for (const text of [
    'name = """multi\nline"""',
    'name = "open',
    'd1_databases.database_name = "x"',
    '"bucket_name" = "x"',
    'env = { staging = { name = "x" } }',
    'd1_databases = [ { binding = "DB", database_name = "x" } ]',
    'r2_buckets = [ { bucket_name = "x" }, ]',
    // Quoted, escaped or dotted spellings of a tracked key inside an inline table (regression: blanked or missed).
    'd1_databases = [ { binding = "X", "database_name" = "x" } ]',
    'd1_databases = [ { "database\\u005fname" = "x" } ]',
    'd1_databases = [ { "database\\x5fname" = "x" } ]',
    'd1_databases = [ { x.database_name = "x" } ]',
    "r2_buckets = [ { 'bucket_name' = 'x' } ]",
    'staging = { "name" = "x" }',
    'staging = { d1_databases = [ { "database_name" = "q" } ] }',
    'staging = { "na\\qme" = "x" }',
    'producers = [\n  { queue = "x" },\n]',
    'list = [ "a", { id = "x" } ]',
    'name = "a\\U0000006Fb"',
    'name = 5',
    'new_sqlite_classes = "A"',
    'crons = [\n"1 * * * *"',
    'just words',
  ]) assert.equal(err(() => readWranglerPairs(text, 't')), 'PRODUCTION_SOURCE_UNREADABLE', text);
  assert.equal(err(() => readEnvInterface('export interface Other {\n  A: string;\n}\n', 'e')), 'PRODUCTION_SOURCE_UNREADABLE');
  assert.equal(err(() => readDotenvKeys('not a pair\n', 'd')), 'PRODUCTION_SOURCE_UNREADABLE');
  assert.deepEqual(readDotenvKeys('# c\n\nA=1\nexport B=\n', 'd'), ['A', 'B']);
  assert.deepEqual(readWranglerPairs('[[x]]\nname = "a" # c\nlist = [\n "b",\n "c"\n]\nn = 3\nsimple = { limit = 1 }\n', 't').map((p) => [p.table, p.key, p.value]), [
    ['x', 'name', 'a'], ['x', 'list', ['b', 'c']], ['x', 'n', 3], ['x', 'simple', undefined],
  ]);
  // A string value that spells a tracked key is a value, not a key, and is read.
  assert.deepEqual(readWranglerPairs('vars = { note = "database_name = x", other = "bucket_name" }', 't').map((p) => p.key), ['vars']);
  for (const bad of ['../wrangler.toml', '/etc/wrangler.toml', 'a/./wrangler.toml', 'a//wrangler.toml', ''])
    assert.equal(err(() => readProductionSources(reads({ [bad]: '' }), [bad])), 'PRODUCTION_SOURCE_UNSUPPORTED', bad);
  for (const code of ['PRODUCTION_SOURCE_UNREADABLE', 'PRODUCTION_SOURCE_UNSUPPORTED', 'PRODUCTION_SOURCE_UNLISTED', 'EXAMPLE_UNREADABLE', 'PLAN_UNREADABLE', 'MATRIX_INVALID', 'USAGE']) assert.ok(ERROR_CODES.includes(code));
});

const productionEdits = json(join(fixtures, 'production-edits.json'));
const withProductionEdit = (append) => (path) => (path === 'wrangler.toml' ? `${readText(path)}${append}` : readText(path));

for (const r of productionEdits.adversarial) {
  test(`${r.id} ${r.description} -> ${r.expect}`, () => {
    assert.throws(() => readProductionSources(withProductionEdit(r.append), PRODUCTION_SOURCES), (error) => error instanceof ResourcePlanError && error.code === r.expect && /wrangler\.toml:\d+/.test(error.message));
  });
}
for (const r of productionEdits.positive) {
  test(`${r.id} ${r.description}`, () => {
    const prod = readProductionSources(withProductionEdit(r.append), PRODUCTION_SOURCES);
    assert.deepEqual(prod.names, production.names);
    assert.deepEqual(checkPlan(plan, { production: prod, matrix, exists }).findings, []);
  });
}

test('regression: the command line exits 2 (not 0 with no finding, not 1) on a production wrangler.toml it cannot read', () => {
  const files = [PLAN_PATH, PLAN_SCHEMA_PATH, MATRIX_PATH, EXAMPLE_PATH, METRICS_EXAMPLE_PATH, ...PRODUCTION_SOURCES];
  for (const r of [...productionEdits.adversarial, ...productionEdits.positive]) {
    const tmp = mkdtempSync(join(tmpdir(), 'int18-'));
    try {
      for (const path of files) {
        mkdirSync(dirname(join(tmp, path)), { recursive: true });
        writeFileSync(join(tmp, path), path === 'wrangler.toml' ? `${readText(path)}${r.append}` : readText(path));
      }
      const out = run(['--root', tmp]);
      if (r.expect) {
        assert.equal(out.status, 2, `${r.id}: ${out.stderr}`);
        assert.match(out.stderr, new RegExp(r.expect));
        assert.equal(out.stdout, '');
      } else assert.equal(out.status, 0, `${r.id}: ${out.stderr}`);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }
});

// ---------------------------------------------------------------------------
// Adversarial and positive plan mutations.

for (const m of mutations.adversarial) {
  test(`${m.id} ${m.description} -> ${m.expect.join(', ')}`, () => {
    const result = checkPlan(applyOps(plan, m.ops), contextFor(m));
    assert.deepEqual(codes(result), m.expect, JSON.stringify(result.findings, null, 1));
    assert.equal(result.ok, false);
  });
}

for (const p of mutations.positive) {
  test(`${p.id} ${p.description}`, () => {
    const result = checkPlan(applyOps(plan, p.ops), contextFor(p));
    assert.deepEqual(result.findings, []);
  });
}

test('every finding code except example drift has an adversarial plan fixture, and fixture ids are unique', () => {
  for (const code of FINDING_CODES.filter((c) => c !== 'example-config-drift')) assert.ok(mutations.adversarial.some((m) => m.expect.includes(code)), `${code} has no fixture`);
  for (const m of mutations.adversarial) for (const c of m.expect) assert.ok(FINDING_CODES.includes(c), c);
  const ids = [...mutations.adversarial, ...mutations.positive].map((m) => m.id);
  assert.equal(new Set(ids).size, ids.length);
});

test('the cases the issue names are present with their findings', () => {
  const expect = (id) => mutations.adversarial.find((m) => m.id === id).expect;
  assert.ok(expect('A-01').includes('name-collides-with-production'));
  assert.ok(expect('A-02').includes('name-collides-with-production'));
  assert.deepEqual(expect('A-03'), ['queue-without-dlq']);
  assert.deepEqual(expect('A-04'), ['unbounded-retries']);
  assert.ok(expect('A-06').includes('secret-value-present'));
  assert.deepEqual(expect('A-08'), ['access-public']);
  assert.deepEqual(expect('A-11'), ['kill-switch-missing']);
  assert.deepEqual(expect('A-13'), ['kill-switch-release-not-owner']);
  assert.deepEqual(expect('A-14'), ['budget-exceeded']);
  assert.deepEqual(expect('A-15'), ['approval-without-record']);
  assert.deepEqual(expect('A-18'), ['unknown-identity']);
  assert.deepEqual(expect('A-19'), ['schema-violation']);
});

test('deploying a Worker, its crons or the kill switch always needs a step to approve', () => {
  const check = (ops) => codes(checkPlan(applyOps(plan, ops), contextFor({})));
  assert.deepEqual(check([{ op: 'remove', path: '/approvals/steps/[first-deploy]' }]), ['approval-step-missing']);
  const all = ['worker-dlq-metrics', 'worker', 'crons', 'kill-switch'];
  const part = (value) => [{ op: 'replace', path: '/approvals/steps/[first-deploy]/resources', value }];
  for (const left of all) assert.deepEqual(check(part(all.filter((id) => id !== left))), ['approval-step-missing'], left);
  const second = { ...plan.approvals.steps.find((step) => step.id === 'first-deploy'), id: 'second-deploy', resources: all.slice(2) };
  assert.deepEqual(check([...part(all.slice(0, 2)), { op: 'add', path: '/approvals/steps/-', value: second }]), [], 'two steps may share the work');
  assert.deepEqual(check([{ op: 'replace', path: '/killSwitch/disables', value: plan.killSwitch.disables.filter((id) => id !== 'local-install') }]), ['kill-switch-incomplete']);
});

test('checkPlan never throws on malformed input and reports it', () => {
  for (const bad of [null, 1, 'x', [], {}, { secrets: 'x', queues: [null], crons: [1], budget: [], killSwitch: 'x', approvals: { steps: [null] } }]) {
    const result = checkPlan(bad, { production, matrix, exists });
    assert.equal(result.ok, false);
    assert.ok(codes(result).includes('schema-violation'));
  }
});

test('findings are deterministic: same input, same bytes, sorted by code and path', () => {
  const doc = applyOps(plan, mutations.adversarial.find((m) => m.id === 'A-48').ops);
  const a = checkPlan(doc, { production, matrix, exists });
  const b = checkPlan(structuredClone(doc), { production, matrix, exists });
  assert.equal(JSON.stringify(a), JSON.stringify(b));
  const keys = a.findings.map((f) => `${f.code} ${f.path}`);
  assert.deepEqual(keys, [...keys].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0)));
});

test('daily cron: a fixed minute and hour, then * * *, read conservatively', () => {
  for (const ok of ['23 3 * * *', '0 0 * * *', '59 23 * * *']) assert.equal(isDailyCron(ok), true, ok);
  for (const bad of ['41 4 * * 0', '7 * * * *', '7 3 1 * *', '7 3 * 1 *', '7 3,15 * * *', '7 3-4 * * *', '7 */2 * * *', '60 3 * * *', '7 24 * * *', '7 3 * * 1-5', '@daily', '7  3 * * *', 5, null]) assert.equal(isDailyCron(bad), false, String(bad));
  assert.equal(DAILY_CRON_INTERVAL_DAYS, 1);
});

test('cron bounds: a fixed minute, at most hourly', () => {
  for (const ok of ['23 3 * * *', '41 4 * * 0', '0 * * * *', '5 6 1,15 * *']) assert.equal(isBoundedCron(ok), true, ok);
  // Field values must exist and the day must exist in a listed month.
  for (const bad of ['5 3 0 0 *', '5 3 0 * *', '5 3 * 0 *', '5 3 * 13 *', '5 3 * * 7', '5 3 31 2 *', '5 3 30,31 2 *', '5 3 31 4,6 *']) assert.equal(isBoundedCron(bad), false, bad);
  for (const ok of ['5 3 29 2 *', '5 3 31 1 *', '5 3 31 2,3 *', '5 3 1 12 0']) assert.equal(isBoundedCron(ok), true, ok);
  for (const bad of ['* * * * *', '*/5 * * * *', '0-59 * * * *', '0,30 * * * *', '60 * * * *', '1 24 * * *', '1 2 * *', '1 2 * * * *', '1  2 * * *', '@hourly', 5]) assert.equal(isBoundedCron(bad), false, String(bad));
  assert.equal(MAX_RETRIES, 10);
});

// ---------------------------------------------------------------------------
// The non-deployable example configuration.

test('the example file matches the plan exactly and holds only placeholders', () => {
  const pairs = readWranglerPairs(exampleSource, EXAMPLE_PATH, 'EXAMPLE_UNREADABLE');
  assert.equal(pairs.find((p) => p.key === 'account_id').value, 'REPLACE_WITH_INTELLIGENCE_ACCOUNT_ID');
  assert.equal(pairs.find((p) => p.key === 'database_id').value, 'REPLACE_WITH_INTEL_D1_DATABASE_ID');
  assert.equal(pairs.find((p) => p.key === 'workers_dev').value, false);
  // The entry file exists since #599. The example still cannot deploy: every id above is a placeholder and there is no route.
  assert.ok(existsSync(join(root, plan.worker.main)), 'the example points at the #599 entry file');
  assert.deepEqual(pairs.find((p) => p.key === 'routes').value, []);
  assert.equal(pairs.find((p) => p.key === 'preview_urls').value, false);
  assert.ok(expectedExamplePairs(plan).includes('[queues.consumers] dead_letter_queue="sceno-intel-processing-dlq", max_batch_size=10, max_batch_timeout=5, max_retries=3, queue="sceno-intel-processing"'));
  assert.ok(expectedExamplePairs(plan).includes('[services] binding="INTEL_DLQ_METRICS", service="sceno-intel-dlq-metrics"'));
  // No producer binding of the ingestion Worker names the dead-letter queue.
  assert.deepEqual(expectedExamplePairs(plan).filter((e) => e.startsWith('[queues.producers]')), ['[queues.producers] binding="INTEL_QUEUE", queue="sceno-intel-processing"']);
  assert.ok(expectedExamplePairs(plan).includes(`[send_email] destination_address=${JSON.stringify(OWNER_ALERT_PLACEHOLDER)}, name="INTEL_OWNER_ALERT"`));
  assert.equal(pairs.find((p) => p.key === 'destination_address').value, OWNER_ALERT_PLACEHOLDER);
  assert.deepEqual(readWranglerEntries(exampleSource, EXAMPLE_PATH).map((e) => e.table), ['', 'triggers', 'd1_databases', 'd1_databases', 'r2_buckets', 'r2_buckets', 'queues.producers', 'services', 'queues.consumers', 'send_email']);
  assert.deepEqual(checkPlan(plan, { production, matrix, exampleSource, exists }).findings, []);
});

for (const e of exampleEdits.cases) {
  test(`${e.id} ${e.description} -> ${e.expect.join(', ')}`, () => {
    assert.ok(exampleSource.includes(e.find), `${e.id}: the text to replace is not in the example`);
    const result = checkPlan(plan, { production, matrix, exampleSource: exampleSource.replace(e.find, e.with), exists });
    assert.deepEqual(codes(result), e.expect, JSON.stringify(result.findings, null, 1));
  });
}

test("the metrics Worker's example file matches the plan exactly: one producer binding, no other resource, and nothing deployable", () => {
  assert.ok(existsSync(join(root, plan.metricsWorker.main)), plan.metricsWorker.main);
  assert.deepEqual(expectedMetricsExamplePairs(plan), [
    '[] account_id="REPLACE_WITH_INTELLIGENCE_ACCOUNT_ID", main="intelligence-worker/dlq-metrics/index.ts", name="sceno-intel-dlq-metrics", preview_urls=false, workers_dev=false',
    '[queues.producers] binding="INTEL_DLQ", queue="sceno-intel-processing-dlq"',
  ]);
  const check = (source) => codes(checkPlan(plan, { production, matrix, exampleSource, metricsExampleSource: source, exists }));
  assert.deepEqual(check(metricsExampleSource), []);
  const edited = (find, to) => {
    assert.ok(metricsExampleSource.includes(find), find);
    return check(metricsExampleSource.replace(find, to));
  };
  assert.deepEqual(edited('queue = "sceno-intel-processing-dlq"', 'queue = "sceno-intel-processing"'), ['example-config-drift']);
  assert.deepEqual(edited('binding = "INTEL_DLQ"', 'binding = "INTEL_DLQ_METRICS"'), ['example-config-drift']);
  assert.deepEqual(edited('workers_dev = false', 'workers_dev = true'), ['example-config-drift']);
  assert.deepEqual(edited('routes = []', 'routes = ["metrics.example.invalid/*"]'), ['example-config-drift']);
  assert.deepEqual(edited('REPLACE_WITH_INTELLIGENCE_ACCOUNT_ID"\nworkers', '0123456789abcdef0123456789abcdef"\nworkers'), ['example-config-drift', 'placeholder-real-looking']);
  for (const extra of [
    '[[d1_databases]]\nbinding = "INTEL_DB"\ndatabase_name = "sceno-intel-metadata"\n',
    '[[queues.consumers]]\nqueue = "sceno-intel-processing-dlq"\n',
    '[[services]]\nbinding = "INTEL_BACK"\nservice = "sceno-intel-ingest"\n',
    '[triggers]\ncrons = ["17 3 * * *"]\n',
    '[vars]\nINTEL_NOTE = "x"\n',
  ]) assert.deepEqual(check(`${metricsExampleSource}\n${extra}`), ['example-config-drift'], extra);
  // The tree check reads this file too: without it the check stops.
  const dir = mkdtempSync(join(tmpdir(), 'int18-'));
  try {
    for (const path of [MATRIX_PATH, EXAMPLE_PATH, ...PRODUCTION_SOURCES]) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), readText(path));
    }
    assert.throws(() => checkPlanInTree(plan, dir), (error) => error.code === 'EXAMPLE_UNREADABLE' && error.message.includes(METRICS_EXAMPLE_PATH));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** The exact lines that may name the #599 Worker directory: its local tests and its type check, nothing that builds or deploys. */
const MAY_NAME_INTELLIGENCE_WORKER = new Set([
  '.github/workflows/ci.yml: - run: npm run test:intelligence-worker',
  'package.json: "check": "tsc && tsc -p tsconfig.worker.json && tsc -p tsconfig.e2e.json && tsc -p tsconfig.deployment.json && tsc -p tsconfig.intelligence-worker.json",',
  'package.json: "test:intelligence-worker": "node --import tsx --test intelligence-worker/test/*.test.ts",',
]);

test('nothing deploys or reads the example: wrangler does not find it by name and no workflow, package script or deployment script names it', () => {
  assert.equal(plan.exampleConfig, EXAMPLE_PATH);
  assert.equal(plan.metricsWorker.exampleConfig, METRICS_EXAMPLE_PATH);
  for (const path of [EXAMPLE_PATH, METRICS_EXAMPLE_PATH]) assert.doesNotMatch(path, /(^|\/)wrangler\.(toml|json|jsonc)$/);
  const files = [
    ...readdirSync(join(root, '.github/workflows')).map((f) => `.github/workflows/${f}`),
    ...readdirSync(join(root, 'scripts/deployment')).map((f) => `scripts/deployment/${f}`),
    'package.json',
    'vitest.config.ts',
  ];
  for (const file of files) {
    const text = readText(file);
    assert.doesNotMatch(text, /wrangler\.intelligence|deployment\/intelligence/, file);
    // #599's local test and type-check lines are the only ones that may name intelligence-worker, exactly as
    // listed: a new line naming it (a working-directory, a cd, a deploy step) fails here even if wrangler is on
    // another line. This is lexical: a directory name assembled from parts is not caught here; deploying stays
    // gated by the absent account, ids and route, and by review.
    for (const line of text.split('\n')) if (/intelligence-worker/.test(line)) assert.ok(MAY_NAME_INTELLIGENCE_WORKER.has(`${file}: ${line.trim()}`), `${file}: ${line.trim()}`);
  }
});

// ---------------------------------------------------------------------------
// Review regressions: the plan cannot choose what it is checked against.

test('the production sources and the example file are fixed in the checker, and every Wrangler config of the tree is one of them', () => {
  assert.deepEqual([...PRODUCTION_SOURCES], ['wrangler.toml', 'cloudflare-pages/wrangler.toml', 'worker/env.ts', '.dev.vars.example']);
  assert.deepEqual(plan.productionSources, [...PRODUCTION_SOURCES]);
  assert.equal(plan.exampleConfig, EXAMPLE_PATH);
  // The search also finds the example file (its name starts with wrangler); it and the metrics Worker's are the two fixed non-production configs.
  assert.deepEqual(findWranglerConfigs(root), ['cloudflare-pages/wrangler.toml', METRICS_EXAMPLE_PATH, EXAMPLE_PATH, 'wrangler.toml']);
  for (const path of findWranglerConfigs(root)) assert.ok(PRODUCTION_SOURCES.includes(path) || path === EXAMPLE_PATH || path === METRICS_EXAMPLE_PATH, path);
});

test('the config search finds every wrangler.toml, .json and .jsonc and skips node_modules, dist, dot directories and the fixtures', () => {
  const dir = (name) => ({ name, isDirectory: () => true, isFile: () => false });
  const file = (name) => ({ name, isDirectory: () => false, isFile: () => true });
  const tree = {
    '': [file('wrangler.toml'), dir('svc'), dir('node_modules'), dir('dist'), dir('.wrangler'), dir('scripts')],
    svc: [file('wrangler.jsonc'), file('wrangler.json'), file('wrangler.toml.bak'), file('wrangler.production.toml'), file('wrangler-staging.json'), file('wranglerish.md'), dir('deep'), dir('dist')],
    'svc/deep': [file('wrangler.toml')],
    // dist is skipped only at the root: a nested dist (apps/dist/wrangler.toml) is searched.
    'svc/dist': [file('wrangler.toml')],
    scripts: [dir('intelligence')],
    'scripts/intelligence': [dir('fixtures')],
    node_modules: [file('wrangler.toml')],
  };
  const readDir = (d) => {
    assert.ok(d in tree, `the search entered ${d}`);
    return tree[d];
  };
  assert.deepEqual(findWranglerConfigs('/unused', readDir), ['svc/deep/wrangler.toml', 'svc/dist/wrangler.toml', 'svc/wrangler-staging.json', 'svc/wrangler.json', 'svc/wrangler.jsonc', 'svc/wrangler.production.toml', 'wrangler.toml']);
});

test('a Wrangler config the checker does not list stops the check (PRODUCTION_SOURCE_UNLISTED)', () => {
  assert.throws(() => checkPlanInTree(plan, root, { listConfigs: () => ['cloudflare-pages/wrangler.toml', 'new-service/wrangler.toml', 'wrangler.toml'] }), (error) => error.code === 'PRODUCTION_SOURCE_UNLISTED' && /new-service\/wrangler\.toml/.test(error.message));
  // Regression: an alternate config name and a nested dist are not unseen.
  for (const extra of ['wrangler.production.toml', 'apps/dist/wrangler.toml'])
    assert.throws(() => checkPlanInTree(plan, root, { listConfigs: () => ['cloudflare-pages/wrangler.toml', extra, 'wrangler.toml'] }), (error) => error.code === 'PRODUCTION_SOURCE_UNLISTED', extra);
  assert.equal(checkPlanInTree(plan, root).ok, true);
});

test('regression: a plan that names its own production sources and example file is still checked against the real ones', () => {
  // The reviewer's input: only .dev.vars.example as the source, a scenographist- prefix,
  // the production D1 database_name and bucket, and an example file outside the tree.
  const attack = structuredClone(plan);
  attack.productionSources = ['.dev.vars.example'];
  attack.exampleConfig = '../attack18/ex.toml';
  attack.namePrefix = 'scenographist-';
  attack.databases[0].name = 'scenographist-preview';
  attack.buckets[0].name = 'scenographist-assets';
  const result = checkPlanInTree(attack, root);
  assert.equal(result.ok, false);
  assert.deepEqual(result.production.sources.map((s) => s.path), [...PRODUCTION_SOURCES]);
  for (const code of ['production-sources-mismatch', 'schema-violation', 'name-collides-with-production', 'example-config-drift']) assert.ok(codes(result).includes(code), code);
  const collisions = result.findings.filter((x) => x.code === 'name-collides-with-production').map((x) => x.path);
  assert.ok(collisions.includes('/databases/0/name') && collisions.includes('/buckets/0/name'), JSON.stringify(collisions));
});

test('the committed plan cannot cite the synthetic prices: the checker default price directory is docs/intelligence/prices/', () => {
  assert.equal(PRICE_SOURCE_DIR, 'docs/intelligence/prices/');
  const doc = applyOps(plan, mutations.positive.find((m) => m.id === 'P-02').ops);
  assert.deepEqual(checkPlan(doc, { production, matrix, exists, priceSourceDir: FIXTURE_PRICE_DIR }).findings, []);
  assert.deepEqual(codes(checkPlanInTree(doc, root)), ['estimate-basis-missing']);
});

test('helpers: repository paths, placeholders and UTC times', () => {
  for (const ok of ['wrangler.toml', '.dev.vars.example', 'a/b/c.md', 'a..b']) assert.equal(isRepositoryPath(ok), true, ok);
  for (const bad of ['', '/abs', '../x', 'a/../b', './a', 'a//b', 'a\\b', 5]) assert.equal(isRepositoryPath(bad), false, String(bad));
  for (const ok of ['REPLACE_WITH_INTELLIGENCE_ACCOUNT_ID', 'REPLACE_WITH_INTEL_D1_DATABASE_ID', 'REPLACE_WITH_INTELLIGENCE_HOSTNAME']) assert.equal(isSafePlaceholder(ok), true, ok);
  // An id split into short hexadecimal or digit chunks (the reviewer's bypass) is refused.
  for (const bad of ['REPLACE_WITH_D1_ID_0123456_789ABCD_EF01234_56789AB_CDEF', 'REPLACE_WITH_ABCDEF_ABCDEF_ABC', 'REPLACE_WITH_ID_12_34_5', 'REPLACE_WITH_X1Y2Z3W4V5'])
    assert.equal(isSafePlaceholder(bad), false, bad);
  for (const ok of ['REPLACE_WITH_D1_ID', 'REPLACE_WITH_BUCKET_2_NAME', 'REPLACE_WITH_DEAD_BEEF']) assert.equal(isSafePlaceholder(ok), true, ok);
  for (const bad of ['REPLACE_WITH_0123456789ABCDEF0123456789ABCDEF', 'REPLACE_WITH_DEADBEEF', 'REPLACE_WITH_12345678', '0123456789abcdef0123456789abcdef', 'replace_with_x', 'REPLACE_WITH_', null])
    assert.equal(isSafePlaceholder(bad), false, String(bad));
  for (const ok of ['2026-12-19T10:00:00Z', '2028-02-29T23:59:59Z']) assert.equal(isUtcTime(ok), true, ok);
  for (const bad of ['2026-13-45T99:99:99Z', '2026-02-30T10:00:00Z', '2027-02-29T10:00:00Z', '2026-12-19T24:00:00Z', '2026-12-19T10:00:60Z', '2026-12-19T10:00:00+00:00', '2026-12-19T10:00:00.000Z', null])
    assert.equal(isUtcTime(bad), false, String(bad));
});

// ---------------------------------------------------------------------------
// Command line.

test('the command line reports the committed plan with exit 0 and canonical JSON', () => {
  const { status, stdout, stderr } = run([]);
  assert.equal(status, 0, stderr);
  const report = JSON.parse(stdout);
  assert.equal(report.ok, true);
  assert.deepEqual(report.findings, []);
  assert.match(stderr, /^resource-plan: 0 finding\(s\)/);
  assert.equal(run(['--bogus']).status, 2);
  assert.equal(run(['--plan', 'docs/intelligence/no-such-plan.json']).status, 2);
});

test('verified evidence, quarantine and gated weekly retention match the Worker contract', () => {
  const source = readText('intelligence-worker/src/objects.ts');
  assert.match(source, /export const RETENTION_CRON = '41 4 \* \* 0';/);
  const wrongStore = structuredClone(plan);
  wrongStore.buckets.find((b) => b.id === 'r2-objects').binding = 'INTEL_WRONG_OBJECTS';
  assert.ok(codes(checkPlan(wrongStore, { production, matrix })).includes('storage-recovery-drift'));
  const withoutRetention = structuredClone(plan);
  withoutRetention.crons = withoutRetention.crons.filter((c) => c.expression !== '41 4 * * 0');
  assert.ok(codes(checkPlan(withoutRetention, { production, matrix })).includes('storage-recovery-drift'));
});
