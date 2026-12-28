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
import { NAME_ONLY, OWN_WORK } from './case-wording.mjs';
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

/** Everything `less` says is also in `more`: another field, another sentence or another order adds nothing new. */
function within(less, more) {
  if (typeof less === 'string') return typeof more === 'string' && normalise(more).includes(normalise(less));
  if (Array.isArray(less)) return Array.isArray(more) && less.every((item) => more.some((other) => within(item, other)));
  if (less && typeof less === 'object') return Boolean(more) && typeof more === 'object' && Object.entries(less).every(([key, value]) => Object.hasOwn(more, key) && within(value, more[key]));
  return Object.is(less, more);
}
const resultsOf = (c) => c.transcript.filter((entry) => Object.hasOwn(entry, 'result')).map((entry) => entry.result);
/** The words of the question, without the sentences that many cases share. Punctuation doesn't make a question new. */
const questionOf = (c) => ` ${normalise([OWN_WORK, NAME_ONLY].reduce((task, shared) => task.replaceAll(shared, ''), c.task)).replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;

/** What stops this set from being sealed. An empty list means nothing does. */
export function sealProblems(cases, { author, implementers, perDomain }) {
  const out = validateCases(cases);
  if (out.length) return out;
  if (!NAME.test(author ?? '')) out.push('author: a name is needed');
  if (!Array.isArray(implementers) || !implementers.length || !implementers.every((name) => NAME.test(name))) out.push('implementers: name everyone who worked on the agents, the grader or the retrieval');
  else if (implementers.some((name) => samePerson(name, author ?? ''))) out.push('author: whoever worked on what is measured cannot write the hidden cases');
  if (!Number.isSafeInteger(perDomain) || perDomain < NEEDED.length) out.push(`per domain: the owner sets a number of at least ${NEEDED.length}`);
  // A public case stays public with its question reworded, its calls renamed or a field added; and with the same question, also inside a longer one, and other facts.
  const known = publicCases().map((c) => ({ id: c.id, question: questionOf(c), results: resultsOf(c) }));
  const own = new Set();
  for (const c of cases) {
    if (!domainOf(c.id)) out.push(`${c.id}: the ID must start with one of ${Object.values(DOMAINS).map((x) => `${x}-`).join(' ')}`);
    const [question, results] = [questionOf(c), resultsOf(c)];
    const of = known.find((k) => question.includes(k.question) || (k.results.length > 0 && within(k.results, results)));
    if (of) out.push(`${c.id}: the facts or the question of the public case ${of.id}`);
    const whole = canonicalJson([question, results]);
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
  if (again) return `cases: ${again}`;
  // The owner approved the counts and the date as they stand in the seal, so they must be true.
  const at = Date.parse(seal.sealedAt);
  return Number.isFinite(at) && recordDigest(sealCases(cases, { ...seal, now: at })) === approved ? null : 'seal: its counts or its date are not those of the cases';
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

/** The options of `seal`. An unknown or repeated one is refused: a name lost here would hide who the author is. */
function sealOptions(argv) {
  const usage = new TypeError('usage: case-seal.mjs seal <cases> --author … --implementer … --per-domain N --out <new file> | domains <report>');
  if (argv[0] !== 'seal' || !argv[1] || argv[1].startsWith('--') || argv.length % 2) throw usage;
  const given = { '--author': [], '--implementer': [], '--per-domain': [], '--out': [] };
  for (let i = 2; i < argv.length; i += 2) { if (!Object.hasOwn(given, argv[i]) || argv[i + 1].startsWith('--')) throw usage; given[argv[i]].push(argv[i + 1]); }
  if (['--author', '--per-domain', '--out'].some((name) => given[name].length !== 1)) throw usage;
  return { author: given['--author'][0], implementers: given['--implementer'], perDomain: Number(given['--per-domain'][0]), out: given['--out'][0] };
}

export function main(argv) {
  const json = (path) => JSON.parse(readFileSync(path, 'utf8'));
  try {
    if (argv[0] === 'domains' && argv.length === 2) { console.log(JSON.stringify(byDomain(json(argv[1])), null, 2)); return 0; }
    const { out, ...options } = sealOptions(argv);
    const cases = json(argv[1]);
    const problems = sealProblems(cases, options);
    if (problems.length) { console.error(problems.join('\n')); return 1; }
    const seal = sealCases(cases, options);
    writeFileSync(out, `${JSON.stringify(seal, null, 1)}\n`, { flag: 'wx' });
    console.log(`seal ${recordDigest(seal)}`);
    return 0;
  } catch (error) {
    // A parser quotes the text it stopped at, and that text may be a hidden case.
    console.error(`unusable input: ${error instanceof SyntaxError ? 'the file is not JSON' : error.message}`);
    return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main(process.argv.slice(2));
