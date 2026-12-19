// Module loader for mutation.mjs (SCENO-INT-26, #606).
//
// Loaded with `--import` through NODE_OPTIONS, so `node --test` and every
// child process the tests spawn load it too. When MUTATION_TARGET names a
// file URL and MUTATION_SOURCE names a file, that module's source is replaced
// by the mutant's; every other module, and the files on disk, are untouched.
// With either variable unset it changes nothing (the baseline run).
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { isMainThread } from 'node:worker_threads';

if (isMainThread && process.env.MUTATION_TARGET && process.env.MUTATION_SOURCE) {
  register(import.meta.url, { data: { target: process.env.MUTATION_TARGET, source: process.env.MUTATION_SOURCE } });
}

let target = null;
let source = null;
export function initialize(data) {
  target = data?.target ?? null;
  source = data?.source ?? null;
}

export async function load(url, context, next) {
  if (target !== null && url === target) {
    return { format: 'module', source: readFileSync(source, 'utf8'), shortCircuit: true };
  }
  return next(url, context);
}
