// Which test files does no CI command run? (#463)
//
// A test file counts as run only when a command a workflow executes names it:
//   - a `run:` step, or an npm script reached from one (`npm test`,
//     `npm run <name>`, followed through the scripts it calls in turn);
//   - and in that command, a test runner: `node ... --test <path>`,
//     `python <file>`, `python -m unittest discover -s <dir>`, or `vitest run`
//     with the `include` globs of its config.
// Comments, `paths:` filters, step names and npm scripts no workflow calls do
// not count. What this cannot see: whether a job's `if:` or a trigger's
// `paths:` lets the step run for a given change, and tests started from inside
// another program.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const JS_TEST = /\.test\.(?:mjs|cjs|js|ts|tsx)$/;
const PY_TEST = /(?:^|\/)test_[^/]+\.py$|_test\.py$/;

/**
 * Tests that exist and that no CI command runs. Named here so the gap is
 * explicit: scripts/ci/test-discovery.test.mjs fails when a file outside this
 * list is not run, and when a file in it is run or gone.
 * The native suites run locally with `node --import tsx --test native/render/*.test.ts native/agent/*.test.ts`.
 */
export const NOT_RUN_BY_CI = [
  'native/agent/agent.test.ts',
  'native/render/backend-compare.test.ts',
  'native/render/shot-agent.test.ts',
  'native/render/shot-delivery.test.ts',
  'native/render/shot.test.ts',
  'native/render/still-agent.test.ts',
  'native/render/still.test.ts',
];

/** The test files among some repository-relative paths (Playwright specs are not these: the shard plan accounts for them). */
export function testFiles(paths) {
  return paths.filter((p) => JS_TEST.test(p) || PY_TEST.test(p)).sort();
}

/** Every tracked file of the repository at root. */
export function trackedFiles(root) {
  return execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\0').filter(Boolean);
}

/** The shell lines of every `run:` step of a workflow. Comments and every other key are left out. */
export function runCommands(workflow) {
  const lines = String(workflow).split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^(\s*(?:- )?)run:\s*(.*)$/.exec(lines[i]);
    if (!m) continue;
    const column = m[1].length;
    const rest = m[2].trim();
    if (/^[|>][+-]?\d?$/.test(rest)) {
      while (i + 1 < lines.length && (!lines[i + 1].trim() || lines[i + 1].search(/\S/) > column)) out.push(lines[++i]);
    } else out.push(rest.replace(/^(['"])(.*)\1$/, '$2'));
  }
  return out.map((l) => l.replace(/(^|\s)#.*$/, '').trim()).filter(Boolean);
}

/** The npm script names some shell lines call. */
function npmCalls(lines) {
  const names = [];
  for (const line of lines)
    for (const m of line.matchAll(/\bnpm(?:\s+--?[\w-]+)*\s+(?:(test|start)\b|run(?:-script)?\s+(?:--?[\w-]+\s+)*([\w:.-]+))/g)) names.push(m[1] ?? m[2]);
  return names;
}

/** The bodies of the npm scripts reached from the workflow commands, directly or through another script. */
export function invokedScripts(commands, scripts) {
  const seen = new Map();
  const queue = npmCalls(commands);
  while (queue.length) {
    const name = queue.shift();
    if (seen.has(name) || typeof scripts?.[name] !== 'string') continue;
    seen.set(name, scripts[name]);
    queue.push(...npmCalls([scripts[name]]));
  }
  return seen;
}

const escape = (s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
/** A shell or vitest glob as an anchored pattern: `**` crosses folders, `*` stays in one path segment. */
export function globPattern(glob) {
  const source = glob.replace(/^\.\//, '').split(/(\*\*\/|\*\*|\*)/).map((part) =>
    part === '**/' ? '(?:[^/]+/)*' : part === '**' ? '.*' : part === '*' ? '[^/]*' : escape(part)).join('');
  return new RegExp(`^${source}$`);
}

/** The patterns of the test files one shell line runs. `vitest` maps a config file name to its text. */
function linePatterns(line, vitest) {
  const patterns = [];
  for (const segment of line.split(/&&|\|\||[;|]/)) {
    const words = segment.trim().split(/\s+/).map((w) => w.replace(/^['"]|['"]$/g, ''));
    while (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0] ?? '')) words.shift();
    if (words[0] === 'npx') words.shift();
    const [program, ...args] = words;
    if (program === 'node' && args.includes('--test')) {
      for (const arg of args) if (JS_TEST.test(arg)) patterns.push(globPattern(arg));
    } else if (/^python3?$/.test(program ?? '')) {
      const discover = args.indexOf('discover');
      if (args.includes('unittest') && discover >= 0) {
        const dir = args[args.indexOf('-s', discover) + 1];
        if (args.includes('-s') && dir && !args.includes('-p')) patterns.push(globPattern(`${dir.replace(/\/$/, '')}/test*.py`));
      } else {
        const file = args.find((a) => !a.startsWith('-'));
        if (file && PY_TEST.test(file) && args[args.indexOf(file) - 1] !== '-m') patterns.push(globPattern(file));
      }
    } else if (program === 'vitest' && args[0] === 'run') {
      const config = args.includes('--config') ? args[args.indexOf('--config') + 1] : 'vitest.config.ts';
      const include = /\binclude:\s*\[([^\]]*)\]/.exec(vitest?.[config] ?? '');
      for (const m of (include?.[1] ?? '').matchAll(/['"]([^'"]+)['"]/g)) patterns.push(globPattern(m[1]));
    }
  }
  return patterns;
}

/**
 * The test files CI does not run. sources: `workflows` (texts), `scripts`
 * (package.json scripts), `vitest` (config file name to text).
 */
export function unrun(tests, { workflows = [], scripts = {}, vitest = {} } = {}) {
  const commands = workflows.flatMap(runCommands);
  const lines = [...commands, ...invokedScripts(commands, scripts).values()];
  const patterns = lines.flatMap((line) => linePatterns(line, vitest));
  return tests.filter((file) => !patterns.some((p) => p.test(file)));
}

/** The places CI commands live: the workflows, the npm scripts and the vitest configs. */
export function ciSources(root) {
  const dir = join(root, '.github/workflows');
  const workflows = readdirSync(dir).filter((f) => /\.ya?ml$/.test(f)).map((f) => readFileSync(join(dir, f), 'utf8'));
  const scripts = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts ?? {};
  const vitest = {};
  for (const body of Object.values(scripts))
    for (const m of body.matchAll(/--config\s+(\S+)/g)) if (existsSync(join(root, m[1]))) vitest[m[1]] = readFileSync(join(root, m[1]), 'utf8');
  if (existsSync(join(root, 'vitest.config.ts'))) vitest['vitest.config.ts'] = readFileSync(join(root, 'vitest.config.ts'), 'utf8');
  return { workflows, scripts, vitest };
}

/** The specs scripts/ci/draw-specs.sh selects: its `selected=(...)` line, the one list the Draw workflow follows. */
export function drawSelection(script) {
  const rows = String(script).split('\n').filter((l) => /^selected=\(/.test(l));
  const m = rows.length === 1 ? /^selected=\(([A-Za-z0-9_. -]+)\)\s*$/.exec(rows[0]) : null;
  if (!m) throw new Error('draw-specs.sh: expected one selected=(...) line');
  return m[1].trim().split(/\s+/);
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
