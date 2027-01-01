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

/** One plan name against a value that holds a plan, or a switch on one. */
const PLAN_VALUE = String.raw`(?:\b\w*[tT]ier|\b\w*[pP]lan(?:Id)?|\bsubscription_tier|\bsubscriptionTier)\b[)!?]*`;
const NAME = `["'\`](?:concept|studio|production)["'\`]`;
const compared = (source) => {
  const code = source.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '');
  return [
    new RegExp(`${PLAN_VALUE}\\s*[!=]==?\\s*${NAME}`, 'g'), new RegExp(`${NAME}\\s*[!=]==?\\s*(?:[\\w.?!]*\\.)?${PLAN_VALUE}`, 'g'),
    new RegExp(`switch\\s*\\([^{]*?${PLAN_VALUE}[^{]*?\\{[^}]*?case\\s*${NAME}`, 'g'),
  ].flatMap((find) => code.match(find) ?? []);
};
/** What a plan brings, written out. A price of 0 credits is not a promise. */
const PROMISE = /\bunlimited\s+(?:projects?|scenes?|credits?|jobs?|exports?|storage|seats?|generations?|review links?)\b|\b[1-9][\d,.]*\s*(?:projects?|credits|seats|jobs|generations|GB|TB)\s+(?:a|per|each|every)\s+(?:month|day)\b|\b[1-9][\d,.]*\s*(?:GB|TB)\s+(?:of\s+)?storage\b|\b[1-9]\d*\s+(?:team\s+)?seats\b|\bpriority (?:support|queue)\b/gi;
const promises = (source) => source.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '').match(PROMISE) ?? [];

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

test('the scan sees a comparison with one plan and a written promise', () => {
  for (const copy of ['if (user.subscriptionTier === "studio") allow()', 'tier !== "concept"', '"production" === account.plan', 'planId == \'studio\'',
    'switch (plan) { case "studio": return 5; }', 'switch (planOf(user.tier)) {\n case "concept": return 1; }'])
    assert.ok(compared(copy).length, copy);
  // Workspaces and environments use the same words.
  for (const other of ['id === "studio" && x', 'env.ENVIRONMENT === "production"', 'case "studio": return "/studio";', 'switch (workspace) { case "studio": return 1; }'])
    assert.deepEqual(compared(other), [], other);
  for (const text of ['<li>Unlimited projects</li>', '"500 credits a month"', '10 GB of storage', '5 team seats', 'Priority support'])
    assert.ok(promises(text).length, text);
  assert.deepEqual(promises('Free · 0 credits; 30 credits; <SelectItem>Unlimited</SelectItem>'), []);
});

test('no other file decides by one plan name, or writes what a plan includes', () => {
  const others = files.filter((f) => f !== DEFINITION);
  assert.deepEqual(others.flatMap((f) => compared(readFileSync(f, 'utf8')).map((found) => `${f}: ${found}`)), [], `ask ${DEFINITION} (FREE_PLAN, paidPlan, planRank), or requireEntitlement`);
  assert.deepEqual(others.flatMap((f) => promises(readFileSync(f, 'utf8')).map((found) => `${f}: ${found}`)), [], `write it with planLines from ${DEFINITION}`);
});
