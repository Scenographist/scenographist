// Which script test files does no workflow or package.json script run? (#463)
// A test file counts as run when a `scripts/...` token in a workflow step or
// an npm script names it, literally or through a `*` in the file name.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const TEST_FILE = /\.test\.(?:mjs|ts)$/;

/** Every scripts/**\/*.test.{mjs,ts} under root, as repository-relative paths. */
export function scriptTests(root) {
  const out = [];
  const visit = (rel) => {
    for (const e of readdirSync(join(root, rel), { withFileTypes: true })) {
      const path = `${rel}/${e.name}`;
      if (e.isDirectory()) visit(path);
      else if (TEST_FILE.test(e.name)) out.push(path);
    }
  };
  visit('scripts');
  return out.sort();
}

/** The `scripts/...` path tokens in some text, as anchored patterns (`*` matches within one path segment). */
export function referencedPatterns(text) {
  return [...String(text).matchAll(/(?<![\w./-])scripts\/[\w./*-]+/g)].map(([token]) => {
    const source = token.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*');
    return new RegExp(`^${source}$`);
  });
}

/** The test files that none of the texts reference. */
export function unreferenced(tests, texts) {
  const patterns = texts.flatMap(referencedPatterns);
  return tests.filter((file) => !patterns.some((p) => p.test(file)));
}

/** The workflows' text and the npm scripts, the two places CI commands live. */
export function ciSources(root) {
  const dir = join(root, '.github/workflows');
  const workflows = readdirSync(dir).filter((f) => /\.ya?ml$/.test(f)).map((f) => readFileSync(join(dir, f), 'utf8'));
  const scripts = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts ?? {};
  return [...workflows, Object.values(scripts).join('\n')];
}

/** Selected Draw specs that a `paths:` list of the Draw workflow does not name (each trigger has its own list). */
export function drawPathsMissing(selected, workflow) {
  const lists = String(workflow).split(/^ {4}paths:\s*$/m).slice(1).map((part) => {
    const lines = part.split('\n');
    const end = lines.findIndex((l, i) => i > 0 && /^ {0,5}\S/.test(l) && !/^\s*#/.test(l));
    return (end < 0 ? lines : lines.slice(0, end)).map((l) => /^\s*-\s*['"]?([^'"\s]+)['"]?\s*$/.exec(l)?.[1]).filter(Boolean);
  });
  if (!lists.length) return selected.map((spec) => `${spec} (no paths list)`);
  return lists.flatMap((list, i) => selected.filter((spec) => !list.includes(spec)).map((spec) => `${spec} (paths list ${i + 1})`));
}
