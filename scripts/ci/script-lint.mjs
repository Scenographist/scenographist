#!/usr/bin/env node
// Shell and Python lint for the workflow scripts a change touches (#467).
//
// The `actionlint` step in workflow-lint runs with shellcheck and pyflakes
// off. This script turns them on for the `run:` scripts of steps changed
// since the base commit, and only those: a finding in a script nobody touched
// is counted but does not fail. That is the first stage; linting every script
// is a later decision (docs/ci.md).
//
// Fail-closed: it exits 1 when the changed lines cannot be read (the checkout
// needs `fetch-depth: 2`), when actionlint does not return a readable result,
// or when shellcheck or pyflakes did not really run. actionlint skips a
// linter it cannot find without saying so, so before linting this script
// feeds it a known-bad workflow and requires one finding from each linter.
//
// Usage: node scripts/ci/script-lint.mjs [--base <rev>]   (default base: HEAD^1)
// Environment: SHELLCHECK and PYFLAKES name the linters (default: on PATH);
//              ACTIONLINT_CMD is a JSON array replacing the actionlint command.

import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const ACTIONLINT = ['go', 'run', 'github.com/rhysd/actionlint/cmd/actionlint@v1.7.12'];
export const KINDS = ['shellcheck', 'pyflakes'];

// One finding per linter: an unquoted expansion (SC2086) and an unused import.
export const CANARY = ['name: Canary', 'on: push', 'jobs:', '  canary:', '    runs-on: ubuntu-latest', '    steps:', '      - run: echo $CANARY_UNQUOTED', '      - shell: python', '        run: |', '          import os', ''].join('\n');

const indentOf = (line) => line.length - line.trimStart().length;
const isContent = (line) => line.trim() !== '' && !line.trimStart().startsWith('#');

/**
 * Changed line ranges on the new side of a `git diff -U0` output:
 * Map of path -> [[first, last], ...] (1-based, inclusive). A pure deletion
 * counts as a change to the lines on either side of it.
 */
export function changedRanges(diff) {
  const out = new Map();
  let file;
  for (const line of diff.split('\n')) {
    if (line.startsWith('+++ ')) {
      file = line === '+++ /dev/null' ? undefined : line.slice(4).replace(/^b\//, '').replace(/\t.*$/, '');
      if (file !== undefined && !out.has(file)) out.set(file, []);
      continue;
    }
    const m = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (!m || file === undefined) continue;
    const start = Number(m[1]);
    const count = m[2] === undefined ? 1 : Number(m[2]);
    out.get(file).push(count === 0 ? [Math.max(start, 1), start + 1] : [start, start + count - 1]);
  }
  return out;
}

/** The step holding the key at 1-based (line, column): [first, last] lines of that step. */
export function stepRange(text, line, column) {
  const lines = text.split(/\r?\n/);
  const i = line - 1;
  const keyCol = column - 1;
  let start = i;
  const dashed = (l) => /^\s*-(\s|$)/.test(l);
  if (!(dashed(lines[i] ?? '') && indentOf(lines[i]) < keyCol)) {
    start = i - 1;
    while (start >= 0 && !(isContent(lines[start]) && dashed(lines[start]) && indentOf(lines[start]) < keyCol)) start--;
    if (start < 0) return [line, line];
  }
  const dashCol = indentOf(lines[start]);
  let end = i + 1;
  while (end < lines.length && !(isContent(lines[end]) && indentOf(lines[end]) <= dashCol)) end++;
  return [start + 1, end];
}

/**
 * Splits actionlint findings into those to report (shellcheck or pyflakes, in
 * a step with a changed line) and the count left alone.
 */
export function select(findings, ranges, texts) {
  const reported = [];
  let unchanged = 0;
  for (const f of findings) {
    if (!KINDS.includes(f.kind)) continue;
    const text = texts.get(f.filepath);
    const changed = ranges.get(f.filepath) ?? [];
    const [first, last] = text === undefined ? [1, Infinity] : stepRange(text, f.line, f.column);
    if (changed.some(([a, b]) => a <= last && b >= first)) reported.push(f);
    else unchanged++;
  }
  return { reported, unchanged };
}

function actionlint(command, args, input) {
  const child = spawnSync(command[0], [...command.slice(1), ...args], { encoding: 'utf8', input, maxBuffer: 64 * 1024 * 1024 });
  let findings;
  try {
    findings = JSON.parse(child.stdout);
  } catch {
    findings = undefined;
  }
  if (child.error || ![0, 1].includes(child.status) || !Array.isArray(findings)) {
    throw new Error(`actionlint did not return a result (status ${child.status ?? child.error?.code}): ${String(child.stderr ?? '').trim().split('\n').slice(-3).join(' / ').slice(0, 400)}`);
  }
  return findings;
}

const clean = (value) => String(value ?? '').replace(/[^\x20-\x7e]+/g, ' ').trim().slice(0, 400);

export function main(argv = [], env = process.env) {
  const baseAt = argv.indexOf('--base');
  const base = baseAt >= 0 ? argv[baseAt + 1] : 'HEAD^1';
  if (!base || !/^[A-Za-z0-9_.\/^~-]+$/.test(base) || base.startsWith('-')) throw new Error('usage: script-lint.mjs [--base <rev>]');
  const diff = spawnSync('git', ['diff', '-U0', '--no-renames', '--no-color', '--no-ext-diff', base, 'HEAD', '--', '.github/workflows'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (diff.error || diff.status !== 0) throw new Error(`cannot read the change against ${base} (the checkout needs fetch-depth: 2): ${clean(diff.stderr)}`);
  const ranges = changedRanges(diff.stdout);
  const files = [...ranges.keys()].filter((f) => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(f) && existsSync(f)).sort();
  if (files.length === 0) return { head: 'script lint: no workflow file changed; nothing to lint', lines: [], exitCode: 0 };

  const command = env.ACTIONLINT_CMD ? JSON.parse(env.ACTIONLINT_CMD) : ACTIONLINT;
  const args = [`-shellcheck=${env.SHELLCHECK || 'shellcheck'}`, `-pyflakes=${env.PYFLAKES || 'pyflakes'}`, '-format', '{{json .}}'];
  const canary = new Set(actionlint(command, [...args, '-stdin-filename', 'canary.yml', '-'], CANARY).map((f) => f.kind));
  const absent = KINDS.filter((k) => !canary.has(k));
  if (absent.length) throw new Error(`${absent.join(' and ')} did not run on the known-bad workflow; is it installed?`);

  const findings = actionlint(command, [...args, ...files]);
  const texts = new Map(files.map((f) => [f, readFileSync(f, 'utf8')]));
  const { reported, unchanged } = select(findings, ranges, texts);
  const head = `script lint: ${files.length} changed workflow file(s), ${reported.length} finding(s) in changed scripts, ${unchanged} in unchanged scripts (not failing)`;
  return { head, lines: reported.map((f) => `${clean(f.filepath)}:${f.line}:${f.column}: [${f.kind}] ${clean(f.message)}`), exitCode: reported.length ? 1 : 0 };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  let result;
  try {
    result = main(process.argv.slice(2));
  } catch (error) {
    console.error(`script-lint: ${error.message}`);
    process.exit(1);
  }
  console.log(result.head);
  for (const line of result.lines) console.error(line);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### ${result.head}\n\n${result.lines.map((l) => `- ${l.replace(/[`<>|]/g, '')}`).join('\n')}\n`);
  process.exit(result.exitCode);
}
