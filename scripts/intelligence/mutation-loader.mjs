// Module loader for mutation.mjs (SCENO-INT-26, #606).
//
// Loaded with `--import` through NODE_OPTIONS, so `node --test` and every
// child process the tests spawn load it too. When MUTATION_TARGET names a
// file URL and MUTATION_SOURCE names a file, that module's source is replaced
// by the mutant's; every other module, and the files on disk, are untouched.
// With either variable unset it changes nothing (the baseline run).
import { readFileSync, writeFileSync } from 'node:fs';
import { register } from 'node:module';
import { resolve } from 'node:path';
import { isMainThread } from 'node:worker_threads';

if (isMainThread && process.env.MUTATION_TARGET && process.env.MUTATION_SOURCE) {
  register(import.meta.url, { data: { target: process.env.MUTATION_TARGET, source: process.env.MUTATION_SOURCE, marker: process.env.MUTATION_MARKER } });
}

let target = null;
let source = null;
let marker = null;
export function initialize(data) {
  target = data?.target ?? null;
  source = data?.source ?? null;
  marker = data?.marker ?? null;
}

export async function load(url, context, next) {
  if (target !== null && url === target) {
    const replacement = readFileSync(source, 'utf8');
    if (marker) writeFileSync(marker, '');
    return { format: 'module', source: replacement, shortCircuit: true };
  }
  return next(url, context);
}

// A crashed file or harness is not evidence that a named test caught a mutant.
export default async function* mutationReporter(events) {
  let summary = null;
  let failures = 0;
  let passes = 0;
  let unexpectedFailure = false;
  for await (const { type, data } of events) {
    const named = typeof data.name === 'string' && resolve(data.name) !== data.file;
    if (type === 'test:fail') {
      const error = data.details.error;
      if (error.failureType === 'subtestsFailed') continue;
      if (error.failureType === 'testCodeFailure' && data.details.type === 'test' && named && error.cause !== null && typeof error.cause === 'object') failures++;
      else unexpectedFailure = true;
    }
    if (type === 'test:pass' && data.details.type === 'test' && named && !data.skip && !data.todo) passes++;
    if (type === 'test:summary' && !data.file) summary = data;
  }
  const ran = summary && (passes > 0 || failures > 0);
  const result = !ran || unexpectedFailure ? 'error' : summary.success ? 'passed' : failures > 0 ? 'failed' : 'error';
  yield result;
}
