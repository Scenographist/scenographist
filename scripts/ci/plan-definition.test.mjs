/** #1272: plan names, their order and what a plan includes are written in shared/plans.ts and nowhere else. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const DEFINITION = 'shared/plans.ts';
const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', 'client/src', 'shared', 'worker'], { encoding: 'utf8' })
  .split('\n').filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$|\/test\//.test(f));

/** The free plan's name close to a paid one, or both paid names side by side: a list, a union, a rank or a comparison. */
const copies = (source) => {
  const code = source.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '');
  const name = (n) => `(?:["'\`]${n}["'\`]|\\b${n}\\s*:)`;
  const near = '[^;]{0,120}?';
  return [new RegExp(name('concept') + near + name('(?:studio|production)')), new RegExp(name('studio') + near + name('production'))]
    .flatMap((find) => code.match(find) ?? []);
};

test('the scan sees each shape a copy has had', () => {
  for (const copy of ['type T = "concept" | "studio" | "production";', "const R = { concept: 0, studio: 1, production: 2 };",
    'z.enum(["studio", "production"])', 'value === "studio" || value === "production"', 'const p = [\n { id: "concept", name: "Concept" },\n { id: "studio" }]'])
    assert.ok(copies(copy).length, copy);
  assert.deepEqual(copies('go("/studio"); const discipline = "stage"; '), []);
});

test('no other file lists the plans', () => {
  assert.ok(files.includes(DEFINITION) && files.length > 300);
  assert.ok(copies(readFileSync(DEFINITION, 'utf8')).length);
  // Icons for each project mode or plan. They are typed by the definition, so a new one cannot be missed.
  const icons = /(?:const \w*[iI]cons: Record<\s*(?:PlanTier|ChatType),[^{]*(?:\{ className[^}]*\}[^{]*)?)\{[^}]*\}/g;
  const found = files.filter((f) => f !== DEFINITION && copies(readFileSync(f, 'utf8').replace(icons, '')).length);
  assert.deepEqual(found, [], `import it from ${DEFINITION}`);
});
