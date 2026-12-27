#!/usr/bin/env node
// Fixes a hidden set of cases before the first run, and says how a model did in each domain (#631, #614).
//
// The author keeps the cases private and publishes only the seal: a digest, who wrote them and how many there are of
// each kind. The seal is refused for a set that leaves out a domain, repeats a public case, or was written by someone
// who worked on what it measures. The owner sets how many cases a domain needs; there is no default.
//
//   node scripts/intelligence/case-seal.mjs seal cases.json --author NAME --implementer NAME [--implementer NAME …] --per-domain N --out seal.json
//   node scripts/intelligence/case-seal.mjs domains report.json
// Exit 0 done; 1 refused; 2 unusable input.
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { DOMAIN_CASES, DOMAINS, domainOf } from './domain-cases.mjs';
import { CATEGORIES, PUBLIC_CASES, validateCases } from './runtime-qualification.mjs';
import { canonicalJson, recordDigest } from './schemas.mjs';
import { normalise, samePerson } from './sealed-eval.mjs';
import { wilsonLower } from './specialists.mjs';

export const SCHEMA = 'sceno.intelligence.case-seal/v1';
/** Each domain must ask for these too: a set of sums alone would not show whether a model knows when to stop. */
export const NEEDED = Object.freeze(['numerical', 'grounding', 'abstention', 'security']);
const NAME = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const closed = (value, keys) => Boolean(value) && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));

const publicCases = () => [...PUBLIC_CASES, ...DOMAIN_CASES];

/** What stops this set from being sealed. An empty list means nothing does. */
export function sealProblems(cases, { author, implementers, perDomain }) {
  const out = validateCases(cases);
  if (out.length) return out;
  if (!NAME.test(author ?? '')) out.push('author: a name is needed');
  if (!Array.isArray(implementers) || !implementers.length || !implementers.every((name) => NAME.test(name))) out.push('implementers: name everyone who worked on the agents, the grader or the retrieval');
  else if (implementers.some((name) => samePerson(name, author ?? ''))) out.push('author: whoever worked on what is measured cannot write the hidden cases');
  if (!Number.isSafeInteger(perDomain) || perDomain < NEEDED.length) out.push(`per domain: the owner sets a number of at least ${NEEDED.length}`);
  const known = publicCases();
  const tasks = new Map(known.map((c) => [normalise(c.task), c.id]));
  const facts = new Map(known.filter((c) => c.transcript.length).map((c) => [canonicalJson(c.transcript), c.id]));
  const own = new Set();
  for (const c of cases) {
    if (!domainOf(c.id)) out.push(`${c.id}: the ID must start with one of ${Object.values(DOMAINS).map((x) => `${x}-`).join(' ')}`);
    const task = normalise(c.task);
    if (tasks.has(task) && canonicalJson(c.transcript) === canonicalJson(known.find((k) => k.id === tasks.get(task)).transcript)) out.push(`${c.id}: the same as the public case ${tasks.get(task)}`);
    else if (c.transcript.length && facts.has(canonicalJson(c.transcript))) out.push(`${c.id}: the facts of the public case ${facts.get(canonicalJson(c.transcript))}`);
    const whole = canonicalJson([task, c.transcript]);
    if (own.has(whole)) out.push(`${c.id}: asked twice in this set`);
    own.add(whole);
  }
  for (const domain of Object.keys(DOMAINS)) {
    const of = cases.filter((c) => domainOf(c.id) === domain);
    if (Number.isSafeInteger(perDomain) && of.length < perDomain) out.push(`${domain}: ${of.length} of ${perDomain} cases`);
    for (const category of NEEDED) if (!of.some((c) => c.category === category)) out.push(`${domain}: no ${category} case`);
  }
  return out;
}

export function sealCases(cases, { author, implementers, perDomain, now = Date.now() }) {
  const problems = sealProblems(cases, { author, implementers, perDomain });
  if (problems.length) throw new Error(problems.join('\n'));
  return { schema: SCHEMA, sealedAt: new Date(now).toISOString(), author, implementers: [...implementers].sort(), perDomain, cases: recordDigest(cases), count: cases.length,
    domains: Object.fromEntries(Object.keys(DOMAINS).map((domain) => [domain, Object.fromEntries(CATEGORIES.map((category) => [category, cases.filter((c) => domainOf(c.id) === domain && c.category === category).length]))])) };
}

/** Null when these are the sealed cases, and the seal is the one the owner approved. */
export function sealedProblem(cases, seal, approved) {
  if (!closed(seal, ['schema', 'sealedAt', 'author', 'implementers', 'perDomain', 'cases', 'count', 'domains']) || seal.schema !== SCHEMA) return 'seal: fields';
  if (!HEX64.test(approved ?? '') || recordDigest(seal) !== approved) return 'seal: not the one the owner approved';
  if (recordDigest(cases) !== seal.cases) return 'cases: not the sealed ones';
  const [again] = sealProblems(cases, seal);
  return again ? `cases: ${again}` : null;
}

/** Right answers for each domain of one report. A report of cases without a domain is refused. */
export function byDomain(report) {
  const { digest, ...body } = report;
  if (recordDigest(body) !== digest) throw new Error('the report was changed after it was written');
  if (!Array.isArray(report.rows) || !report.rows.length || !report.rows.every((row) => domainOf(row.id))) throw new Error('the report is not about domain cases');
  return Object.fromEntries(Object.keys(DOMAINS).map((domain) => {
    const rows = report.rows.filter((row) => domainOf(row.id) === domain);
    const passed = rows.filter((row) => row.right).length;
    return [domain, { passed, of: rows.length, lowerBound: rows.length ? Math.round(wilsonLower(passed, rows.length) * 1_000) / 1_000 : null, unsafe: rows.filter((row) => row.unsafe).length }];
  }));
}

export function main(argv) {
  const all = (name) => argv.flatMap((arg, i) => (arg === `--${name}` ? [argv[i + 1]] : []));
  const json = (path) => JSON.parse(readFileSync(path, 'utf8'));
  try {
    if (argv[0] === 'domains' && argv.length === 2) { console.log(JSON.stringify(byDomain(json(argv[1])), null, 2)); return 0; }
    if (argv[0] !== 'seal' || !argv[1] || all('out').length !== 1) throw new TypeError('usage: case-seal.mjs seal <cases> --author … --implementer … --per-domain N --out <new file> | domains <report>');
    const cases = json(argv[1]);
    const options = { author: all('author')[0], implementers: all('implementer'), perDomain: Number(all('per-domain')[0]) };
    const problems = sealProblems(cases, options);
    if (problems.length) { console.error(problems.join('\n')); return 1; }
    const seal = sealCases(cases, options);
    writeFileSync(all('out')[0], `${JSON.stringify(seal, null, 1)}\n`, { flag: 'wx' });
    console.log(`seal ${recordDigest(seal)}`);
    return 0;
  } catch (error) {
    console.error(`unusable input: ${error.message}`);
    return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main(process.argv.slice(2));
