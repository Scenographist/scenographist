// Vitest setup file of source-coverage.ts (#606): reads V8's counters inside the worker, because
// Vitest stops its workers before Node would write NODE_V8_COVERAGE.
import { writeFileSync } from 'node:fs';
import { Session } from 'node:inspector';
import { join } from 'node:path';
import { afterAll } from 'vitest';

const out = process.env.SOURCE_COVERAGE_OUT;
if (!out) throw new Error('SOURCE_COVERAGE_OUT is not set');
const session = new Session();
session.connect();
const call = (method, params) => {
  let value;
  session.post(method, params, (error, result) => {
    if (error) throw new Error(`${method}: ${error.message}`);
    value = result;
  });
  return value;
};
call('Debugger.enable');
call('Profiler.enable');
call('Profiler.startPreciseCoverage', { callCount: true, detailed: true });

afterAll(() => {
  const own = `file://${process.cwd()}/`;
  const scripts = call('Profiler.takePreciseCoverage').result
    .filter((s) => s.url.startsWith(own) && !s.url.includes('/node_modules/'))
    .map((s) => ({ url: s.url, functions: s.functions, source: call('Debugger.getScriptSource', { scriptId: s.scriptId }).scriptSource }));
  writeFileSync(join(out, `${process.pid}-${Date.now()}.json`), JSON.stringify(scripts), { flag: 'wx' });
  session.disconnect();
});
