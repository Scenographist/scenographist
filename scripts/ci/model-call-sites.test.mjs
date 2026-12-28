// Where the Worker may call a model (#1377). A new place fails here, so that a
// conversation cannot reach a model past worker/services/sessionContext.ts.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';

const CALL = /\bAI\.run\(|\baskModel\(|\bawait model\(/;
/** What each sends. Only the last is a work session's conversation. */
const ALLOWED = {
  'worker/services/breakdown.ts': 'a brief',
  'worker/services/generation.ts': 'one message of an old project chat, and pictures',
  'worker/services/modelService.ts': 'the first-party service, for the two that inject it',
  'worker/services/sceneCommands.ts': 'one request of the command rail',
  'worker/services/sessionContext.ts': 'a session, always from an assembled context',
};
const files = readdirSync('worker', { recursive: true }).map((f) => `worker/${f}`.replaceAll('\\', '/')).filter((f) => f.endsWith('.ts') && !f.startsWith('worker/test/'));
const code = (file) => readFileSync(file, 'utf8').replace(/\/\*[^]*?\*\/|^\s*\/\/.*$/gm, '');

test('only the listed files call a model', () => {
  const found = files.filter((f) => CALL.test(code(f)));
  assert.deepEqual(found.filter((f) => !(f in ALLOWED)), []);
  assert.ok(found.includes('worker/services/sessionContext.ts'));
});
test('work sessions reach a model through the assembled context only', () => {
  for (const file of ['worker/routes/sessions.ts', 'worker/services/sessions.ts', 'worker/services/sessionRequests.ts', 'worker/durable/WorkSession.ts'])
    assert.doesNotMatch(code(file), CALL, file);
  assert.equal(code('worker/services/sessionContext.ts').match(/await model\(built\.documents/g)?.length, 1);
});
test('control: the scan sees a call', () => assert.match('const x = await env.AI.run(name)', CALL));
