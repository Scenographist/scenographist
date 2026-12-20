#!/usr/bin/env node
// Mutation intelligence (SCENO-INT-26, #606).
//
// A small, deterministic mutation runner for an ES module and the
// `node --test` files that test it. No npm dependency (no Stryker): the
// operators are a fixed list, applied one at a time at every site found by a
// lexer that skips comments, strings, template text and regular expressions.
//
//   equality     ===  <->  !==      ==  <->  !=
//   relational   <  -> <=   <= -> <   >  -> >=   >= -> >
//   logical      &&  <->  ||
//   boolean      true <-> false
//
// Each mutant is loaded in place of the target through mutation-loader.mjs
// (NODE_OPTIONS --import), so the working tree is never edited, and child
// processes the tests spawn see the same mutant.
//
// Every mutant is accounted for in the denominators:
//   generated = excluded + tested
//   tested    = killed + survived + timedOut
// Exclusions carry a reason: "invalid-syntax" (the mutant does not parse) or
// "budget" (beyond --max, chosen deterministically by position), "not-loaded",
// or "runner-error". Survivors
// are listed with line, column, operator and replacement. A survivor is a
// change the tests did not notice; it is not proof of a bug, and a high kill
// rate is not proof of correctness: claim "test-sensitivity-only".
//
// The baseline (no mutant) must pass first; otherwise nothing is mutated.
//
// SCENO-INT-03 (#583) owns the closed schemas; validateMutation() is
// local to this runner; the engineering graph derives symbol links.
//
// Usage:
//   node scripts/intelligence/mutation.mjs <out.json> --sha <40-hex> --target <file.mjs> <test-file>... [--max N] [--root <dir>]
// Exit: 0 written, no survivors; 1 written with survivors or problems; 2 nothing written.
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, existsSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const SCHEMA = 'sceno.intelligence.mutation/v2';
const LEGACY_SCHEMA = 'sceno.intelligence.mutation/v1';
export const CLAIM = 'test-sensitivity-only';
export const TOOL = { name: 'scenographist-mutation', version: '2' };
export const REPLACEMENTS = {
  '===': '!==',
  '!==': '===',
  '==': '!=',
  '!=': '==',
  '<': '<=',
  '<=': '<',
  '>': '>=',
  '>=': '>',
  '&&': '||',
  '||': '&&',
  true: 'false',
  false: 'true',
};
export const OUTCOMES = ['killed', 'survived', 'timeout', 'excluded'];
export const EXCLUSIONS = ['invalid-syntax', 'budget', 'not-loaded', 'runner-error'];
const LOADER = fileURLToPath(new URL('./mutation-loader.mjs', import.meta.url));

const SHA1 = /^[0-9a-f]{40}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const REPOSITORY = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/;
const FILE = /^(?!.*\/\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_][A-Za-z0-9_./-]{0,254}\.(?:mjs|js)$/;
const MUTANT = /^m_[0-9a-f]{32}$/;

const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const plain = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const keysAre = (v, keys) => plain(v) && Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));
export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (plain(value))
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`)
      .join(',')}}`;
  return JSON.stringify(value) ?? 'null';
}

// Punctuators, longest first, so `===` is never read as `==` + `=` and `=>` is never `>`.
const PUNCT = ['>>>=', '...', '===', '!==', '**=', '<<=', '>>=', '>>>', '&&=', '||=', '??=', '=>', '==', '!=', '<=', '>=', '&&', '||', '??', '?.', '++', '--', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '**', '<<', '>>'];
const KEYWORDS_BEFORE_REGEX = new Set(['return', 'typeof', 'case', 'do', 'else', 'in', 'of', 'new', 'delete', 'void', 'throw', 'yield', 'await', 'instanceof']);
const isIdent = (c) => /[A-Za-z0-9_$]/.test(c);

/**
 * Mutation sites in JavaScript source: [{offset, line, column, original}].
 * Skips comments, string and template text, and regular expression literals.
 */
export function sites(source) {
  const out = [];
  let i = 0;
  let line = 1;
  let lineStart = 0;
  let prev = null; // previous significant token: { type: 'punct'|'ident'|'keyword'|'value', text }
  const braces = []; // template nesting: 'tpl' marks a ${ opened inside a template
  const at = (offset) => ({ line, column: offset - lineStart + 1 });
  const newline = (pos) => {
    line++;
    lineStart = pos + 1;
  };
  const regexAllowed = () =>
    prev === null || (prev.type === 'punct' && !([')', ']', '}'].includes(prev.text) || prev.text === '++' || prev.text === '--')) || (prev.type === 'ident' && KEYWORDS_BEFORE_REGEX.has(prev.text));
  const skipString = (quote) => {
    i++;
    while (i < source.length && source[i] !== quote) {
      if (source[i] === '\\') i++;
      else if (source[i] === '\n') newline(i);
      i++;
    }
    i++;
  };
  const skipTemplate = () => {
    // From just after ` (or after the } closing a ${...}) to the next ` or ${.
    while (i < source.length) {
      const c = source[i];
      if (c === '\\') {
        i += 2;
        continue;
      }
      if (c === '\n') newline(i);
      if (c === '`') {
        i++;
        return;
      }
      if (c === '$' && source[i + 1] === '{') {
        braces.push('tpl');
        i += 2;
        prev = { type: 'punct', text: '{' };
        return;
      }
      i++;
    }
  };
  while (i < source.length) {
    const c = source[i];
    const d = source[i + 1];
    if (c === '\n') {
      newline(i);
      i++;
      continue;
    }
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (c === '/' && d === '/') {
      while (i < source.length && source[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && d === '*') {
      i += 2;
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') newline(i);
        i++;
      }
      i += 2;
      continue;
    }
    if (c === '"' || c === "'") {
      skipString(c);
      prev = { type: 'value', text: 'string' };
      continue;
    }
    if (c === '`') {
      i++;
      skipTemplate();
      prev = { type: 'value', text: 'template' };
      continue;
    }
    if (c === '}' && braces.length && braces[braces.length - 1] === 'tpl') {
      braces.pop();
      i++;
      skipTemplate();
      prev = { type: 'value', text: 'template' };
      continue;
    }
    if (c === '/' && regexAllowed()) {
      i++;
      let inClass = false;
      while (i < source.length && (inClass || source[i] !== '/')) {
        if (source[i] === '\\') i++;
        else if (source[i] === '[') inClass = true;
        else if (source[i] === ']') inClass = false;
        else if (source[i] === '\n') break; // not a regex after all; stop at the line end
        i++;
      }
      i++;
      while (i < source.length && isIdent(source[i])) i++; // flags
      prev = { type: 'value', text: 'regex' };
      continue;
    }
    if (isIdent(c)) {
      const start = i;
      while (i < source.length && isIdent(source[i])) i++;
      const word = source.slice(start, i);
      const before = prev;
      // `x.true` and `{ true: 1 }` are property names, not the literal.
      const property = before?.type === 'punct' && (before.text === '.' || before.text === '?.');
      const key = before?.type === 'punct' && (before.text === '{' || before.text === ',') && /^\s*:/.test(source.slice(i, i + 200));
      if ((word === 'true' || word === 'false') && !property && !key)
        out.push({ offset: start, ...at(start), original: word });
      prev = { type: /^[0-9]/.test(word) ? 'value' : 'ident', text: word };
      continue;
    }
    const punct = PUNCT.find((p) => source.startsWith(p, i)) ?? c;
    if (Object.hasOwn(REPLACEMENTS, punct)) out.push({ offset: i, ...at(i), original: punct });
    if (punct === '{') braces.push('{');
    else if (punct === '}') braces.pop();
    prev = { type: 'punct', text: punct };
    i += punct.length;
  }
  return out;
}

export const mutantId = (file, site) => `m_${sha256(`${file}\0${site.offset}\0${site.original}\0${REPLACEMENTS[site.original]}`).slice(0, 32)}`;
export const apply = (source, site) => source.slice(0, site.offset) + REPLACEMENTS[site.original] + source.slice(site.offset + site.original.length);

function syntaxResult(source, dir) {
  const file = join(dir, 'check.mjs');
  writeFileSync(file, source);
  const r = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8', env: {}, timeout: 5_000 });
  if (r.status === 0) return 'valid';
  return r.status === 1 && r.stderr.includes('SyntaxError:') ? 'invalid-syntax' : 'runner-error';
}

export const parses = (source, dir) => syntaxResult(source, dir) === 'valid';

function runTests(root, testFiles, env, timeoutMs) {
  const r = spawnSync(process.execPath, ['--test', `--test-reporter=${pathToFileURL(LOADER).href}`, ...testFiles], {
    cwd: root,
    encoding: 'utf8',
    timeout: timeoutMs,
    env,
    maxBuffer: 1024 * 1024,
  });
  if (r.error?.code === 'ETIMEDOUT') return 'timeout';
  if (r.status === 0 && r.stdout === 'passed') return 'passed';
  if (r.status === 1 && r.stdout === 'failed') return 'failed';
  return 'error';
}

/** Runs every mutant of `target` against `testFiles`; returns the mutation document. */
export function mutate({ root, target, testFiles, repository, sha, max = Infinity, timeoutMs = 60_000, environment = process.env, verifySnapshot = () => {} }) {
  if (!REPOSITORY.test(repository ?? '')) throw new Error('repository must be owner/name');
  if (!SHA1.test(sha ?? '')) throw new Error('sha must be 40 lowercase hex characters');
  const rel = (p) => relative(root, resolve(root, p)).split(sep).join('/');
  const file = rel(target);
  if (!FILE.test(file)) throw new Error('target must be a repository .mjs or .js file');
  const tests = [...new Set(testFiles.map(rel))].sort();
  if (!tests.length || !tests.every((t) => FILE.test(t)) || tests.includes(file)) throw new Error('test files must be repository .mjs or .js files other than the target');
  const source = readFileSync(resolve(root, file), 'utf8');
  const targetUrl = pathToFileURL(realpathSync(resolve(root, file))).href;
  const dir = mkdtempSync(join(tmpdir(), 'mutation-'));
  const env = Object.fromEntries(Object.entries(environment).filter(([k]) => !k.startsWith('MUTATION_') && k !== 'NODE_V8_COVERAGE' && k !== 'NODE_TEST_CONTEXT'));
  env.NODE_OPTIONS = `${env.NODE_OPTIONS ?? ''} --import=${pathToFileURL(LOADER).href}`.trim();
  try {
    const baseline = runTests(root, tests, env, timeoutMs);
    verifySnapshot();
    const found = sites(source);
    const mutants = [];
    const counts = { generated: found.length, excluded: 0, tested: 0, killed: 0, survived: 0, timedOut: 0 };
    if (baseline === 'passed') {
      found.forEach((site, index) => {
        const mutant = { id: mutantId(file, site), line: site.line, column: site.column, original: site.original, replacement: REPLACEMENTS[site.original], outcome: 'excluded', exclusion: null };
        const text = apply(source, site);
        const syntax = index >= max ? 'budget' : syntaxResult(text, dir);
        if (syntax !== 'valid') mutant.exclusion = syntax;
        else {
          const mutantFile = join(dir, 'mutant.mjs');
          writeFileSync(mutantFile, text);
          const marker = join(dir, 'loaded');
          rmSync(marker, { force: true });
          const result = runTests(root, tests, { ...env, MUTATION_TARGET: targetUrl, MUTATION_SOURCE: mutantFile, MUTATION_MARKER: marker }, timeoutMs);
          verifySnapshot();
          if (result === 'error') mutant.exclusion = 'runner-error';
          else if (!existsSync(marker)) mutant.exclusion = 'not-loaded';
          else mutant.outcome = result === 'failed' ? 'killed' : result === 'passed' ? 'survived' : 'timeout';
        }
        if (mutant.outcome === 'excluded') counts.excluded++;
        else {
          counts.tested++;
          if (mutant.outcome === 'killed') counts.killed++;
          else if (mutant.outcome === 'survived') counts.survived++;
          else counts.timedOut++;
        }
        mutants.push(mutant);
      });
    }
    const body = {
      schema: SCHEMA,
      claim: CLAIM,
      repository,
      sha,
      tool: { ...TOOL, operators: Object.keys(REPLACEMENTS).sort() },
      target: { file, sourceDigest: sha256(source) },
      tests,
      baseline: baseline === 'passed' ? 'passed' : 'failed',
      counts: baseline === 'passed' ? counts : null,
      mutants: mutants.sort((a, b) => a.line - b.line || a.column - b.column),
    };
    return { ...body, digest: sha256(canonical(body)) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Problem codes for a mutation document; empty when valid. */
export function validateMutation(doc) {
  if (!plain(doc)) return ['not-an-object'];
  const p = [];
  if (!keysAre(doc, ['schema', 'claim', 'repository', 'sha', 'tool', 'target', 'tests', 'baseline', 'counts', 'mutants', 'digest'])) p.push('fields');
  const legacy = doc.schema === LEGACY_SCHEMA;
  if (!legacy && doc.schema !== SCHEMA) p.push('schema');
  if (doc.claim !== CLAIM) p.push('claim');
  if (!REPOSITORY.test(doc.repository ?? '')) p.push('repository');
  if (!SHA1.test(doc.sha ?? '')) p.push('sha');
  if (!keysAre(doc.tool, ['name', 'version', 'operators']) || doc.tool.name !== TOOL.name || doc.tool.version !== (legacy ? '1' : TOOL.version) || canonical(doc.tool.operators) !== canonical(Object.keys(REPLACEMENTS).sort())) p.push('tool');
  if (!keysAre(doc.target, ['file', 'sourceDigest']) || !FILE.test(doc.target.file ?? '') || !SHA256.test(doc.target.sourceDigest ?? '')) p.push('target');
  if (!Array.isArray(doc.tests) || !doc.tests.length || !doc.tests.every((t) => FILE.test(t)) || canonical(doc.tests) !== canonical([...new Set(doc.tests)].sort())) p.push('tests');
  const mutants = Array.isArray(doc.mutants) ? doc.mutants : null;
  if (!mutants) p.push('mutants');
  else
    for (const [index, m] of mutants.entries())
      if (
        !keysAre(m, ['id', 'line', 'column', 'original', 'replacement', 'outcome', 'exclusion']) ||
        !MUTANT.test(m.id ?? '') ||
        !Number.isSafeInteger(m.line) ||
        m.line < 1 ||
        !Number.isSafeInteger(m.column) ||
        m.column < 1 ||
        !Object.hasOwn(REPLACEMENTS, m.original) ||
        REPLACEMENTS[m.original] !== m.replacement ||
        !OUTCOMES.includes(m.outcome) ||
        (m.outcome === 'excluded') !== (legacy ? EXCLUSIONS.slice(0, 2) : EXCLUSIONS).includes(m.exclusion) ||
        (m.outcome !== 'excluded' && m.exclusion !== null)
      )
        p.push('mutant');
      else if (index > 0) {
        const prior = mutants[index - 1];
        if (prior && (prior.line > m.line || (prior.line === m.line && prior.column >= m.column))) p.push('mutant-order');
      }
  if (mutants && new Set(mutants.map((m) => m?.id)).size !== mutants.length) p.push('mutant-id');
  if (doc.baseline === 'failed') {
    // Nothing is mutated on a failing baseline: no counts, no mutants.
    if (doc.counts !== null || (mutants && mutants.length)) p.push('baseline-failed-with-results');
  } else if (doc.baseline === 'passed') {
    const c = doc.counts;
    const keys = ['generated', 'excluded', 'tested', 'killed', 'survived', 'timedOut'];
    if (!keysAre(c, keys) || !keys.every((k) => Number.isSafeInteger(c[k]) && c[k] >= 0)) p.push('counts');
    else {
      if (c.generated !== c.excluded + c.tested || c.tested !== c.killed + c.survived + c.timedOut) p.push('denominators');
      if (mutants) {
        const n = (o) => mutants.filter((m) => m.outcome === o).length;
        if (mutants.length !== c.generated || n('excluded') !== c.excluded || n('killed') !== c.killed || n('survived') !== c.survived || n('timeout') !== c.timedOut) p.push('counts-mismatch');
      }
    }
  } else p.push('baseline');
  if (!SHA256.test(doc.digest ?? '')) p.push('digest');
  else {
    const { digest: _d, ...rest } = doc;
    if (sha256(canonical(rest)) !== doc.digest) p.push('digest-mismatch');
  }
  return [...new Set(p)];
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const argv = process.argv.slice(2);
  const take = (name) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv.splice(i, 2)[1] : undefined;
  };
  try {
    const root = resolve(take('--root') ?? '.');
    const sha = take('--sha');
    const target = take('--target');
    const repository = take('--repository') ?? 'Scenographist/scenographist';
    const maxText = take('--max');
    const max = maxText === undefined ? Infinity : Number(maxText);
    if (!(max === Infinity || (Number.isSafeInteger(max) && max >= 0))) throw new Error('usage');
    const [out, ...testFiles] = argv;
    if (!out || !target || !testFiles.length) throw new Error('usage');
    const doc = mutate({ root, target, testFiles, repository, sha, max });
    writeFileSync(resolve(out), `${JSON.stringify(doc, null, 2)}\n`);
    if (doc.baseline !== 'passed') {
      console.error('mutation: the baseline test run failed; nothing was mutated.');
      process.exitCode = 1;
    } else {
      const c = doc.counts;
      console.log(`mutation ${doc.target.file}: generated ${c.generated}, excluded ${c.excluded}, tested ${c.tested}: killed ${c.killed}, survived ${c.survived}, timed out ${c.timedOut} (test sensitivity only)`);
      for (const m of doc.mutants.filter((x) => x.outcome === 'survived')) console.log(`  survived ${doc.target.file}:${m.line}:${m.column} ${m.original} -> ${m.replacement}`);
      process.exitCode = c.survived || c.timedOut || doc.mutants.some((m) => ['not-loaded', 'runner-error'].includes(m.exclusion)) ? 1 : 0;
    }
  } catch {
    console.error('Usage: mutation.mjs <out.json> --sha <40-hex> --target <file.mjs> <test-file>... [--max N] [--root <dir>] (nothing written)');
    process.exitCode = 2;
  }
}
