// The resource plan (#598) against the Worker's source. The checker compares
// the plan with the example config; this compares both with the code, read as
// text: nothing is imported or run, and no npm dependency is needed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const read = (path) => readFileSync(join(ROOT, path), 'utf8');
const plan = JSON.parse(read('docs/intelligence/resource-plan.json'));
const example = read(plan.exampleConfig);
const SRC = 'intelligence-worker/src';

/** Member names of the `Env` interface. Throws when it cannot be found, so a rename fails the test. */
function envMembers(source) {
  const body = /^export interface Env \{\n([\s\S]*?)^\}/m.exec(source)?.[1];
  assert.ok(body, 'export interface Env');
  return [...body.matchAll(/^ {2}(\w+)\??:/gm)].map((m) => m[1]).sort();
}

/** Every exported *_CRON constant of the Worker's source. */
const cronsOf = (sources) => sources.flatMap((s) => [...s.matchAll(/^export const \w+_CRON = '([^']+)';/gm)].map((m) => m[1])).sort();

const planBindings = (p) =>
  [
    ...p.databases.map((d) => d.binding),
    ...p.buckets.map((b) => b.binding),
    ...p.queues.map((q) => q.binding),
    ...p.deadLetterQueues.map((q) => q.metricsBinding.binding),
    p.ownerAlert.binding,
    ...Object.values(p.ownerAlert.addressVariables),
  ].sort();

const sources = readdirSync(join(ROOT, SRC)).filter((f) => f.endsWith('.ts')).map((f) => read(`${SRC}/${f}`));

test('the entry file and the migrations directory the plan and example name exist', () => {
  assert.ok(existsSync(join(ROOT, plan.worker.main)), plan.worker.main);
  assert.ok(example.includes(`\nmain = "${plan.worker.main}"\n`));
  const dirs = [...example.matchAll(/^migrations_dir = "([^"]+)"$/gm)].map((m) => m[1]);
  assert.deepEqual(dirs, ['intelligence-worker/migrations']);
  assert.ok(statSync(join(ROOT, dirs[0])).isDirectory());
});

test("the Worker's Env declares exactly the plan's bindings and address variables", () => {
  assert.deepEqual(envMembers(read(plan.worker.main)), planBindings(plan));
});

test("the crons the Worker handles are exactly the plan's and the example's", () => {
  const planned = plan.crons.map((c) => c.expression).sort();
  assert.deepEqual(cronsOf(sources), planned);
  const listed = /^crons = (\[.*\])$/m.exec(example)?.[1];
  assert.deepEqual(JSON.parse(listed ?? 'null')?.sort(), planned);
});

test('a binding or cron on one side only is seen', () => {
  const entry = read(plan.worker.main);
  assert.notDeepEqual(envMembers(entry.replace('  INTEL_KEYS: ', '  INTEL_EXTRA: unknown;\n  INTEL_KEYS: ')), planBindings(plan));
  assert.notDeepEqual(envMembers(entry.replace(/^ {2}INTEL_OBJECTS: .*\n/m, '')), planBindings(plan));
  assert.notDeepEqual(cronsOf([...sources, "export const EXTRA_CRON = '5 5 * * *';"]), plan.crons.map((c) => c.expression).sort());
  assert.throws(() => envMembers(entry.replace('export interface Env {', 'export interface Other {')), /interface Env/);
});
