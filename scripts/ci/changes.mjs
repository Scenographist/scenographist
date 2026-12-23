#!/usr/bin/env node
// CI routing: decides whether a pull request may skip the heavy CI jobs.
//
// Fail-closed. The answer is "prose" only when every changed entry is a plain
// Markdown file under docs/, outside the data trees that tests and receivers
// read (docs/receiving/, docs/contracts/). Anything else (another path, a mode
// other than a regular file, a type change, an empty or unreadable diff, a
// non-merge checkout, any event other than pull_request, any error) is "full".
// Pushes to main are always full. See docs/ci.md.
//
// Usage (in the `changes` job, after a fetch-depth 2 checkout of the PR merge ref):
//   node scripts/ci/changes.mjs
// Writes full=true|false to $GITHUB_OUTPUT and a short report to $GITHUB_STEP_SUMMARY.

import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** Markdown under docs/, except the data trees. Case-sensitive on purpose. */
export const PROSE_PATH = /^docs\/(?!receiving\/|contracts\/)(?:[^/]+\/)*[^/]+\.md$/;

const REGULAR = '100644';
const ABSENT = '000000';

/**
 * Parses `git diff --raw -z --no-abbrev` output. Each record is
 * ":<old mode> <new mode> <old sha> <new sha> <status>\0<path>\0" and, for
 * R/C statuses, a second path. Throws on anything it does not recognise.
 */
export function parseRawDiff(raw) {
  const parts = raw.split('\0');
  if (parts.at(-1) === '') parts.pop();
  const entries = [];
  for (let i = 0; i < parts.length; ) {
    const header = parts[i++];
    const m = /^:(\d{6}) (\d{6}) ([0-9a-f]{40,64}) ([0-9a-f]{40,64}) ([A-Z])(\d{0,3})$/.exec(header);
    if (!m) throw new Error(`unrecognised diff record: ${JSON.stringify(header)}`);
    const status = m[5];
    const count = status === 'R' || status === 'C' ? 2 : 1;
    const paths = parts.slice(i, i + count);
    i += count;
    if (paths.length !== count || paths.some((p) => !p)) throw new Error('truncated diff record');
    entries.push({ oldMode: m[1], newMode: m[2], status, paths });
  }
  return entries;
}

/** Why one entry needs the full run, or null when it is prose. */
export function entryReason(e) {
  for (const p of e.paths) if (!PROSE_PATH.test(p)) return `not prose: ${p}`;
  switch (e.status) {
    case 'A':
      if (e.oldMode !== ABSENT || e.newMode !== REGULAR) return `mode ${e.newMode}: ${e.paths[0]}`;
      return null;
    case 'D':
      if (e.oldMode !== REGULAR || e.newMode !== ABSENT) return `mode ${e.oldMode}: ${e.paths[0]}`;
      return null;
    case 'M':
    case 'R':
    case 'C':
      if (e.oldMode !== REGULAR || e.newMode !== REGULAR) return `mode ${e.oldMode}->${e.newMode}: ${e.paths.join(' -> ')}`;
      return null;
    default:
      return `status ${e.status}: ${e.paths.join(' -> ')}`;
  }
}

/** { route: 'prose' | 'full', reasons } for a list of parsed entries. */
export function classify(entries) {
  if (entries.length === 0) return { route: 'full', reasons: ['empty diff'] };
  const reasons = entries.map(entryReason).filter(Boolean);
  return reasons.length ? { route: 'full', reasons } : { route: 'prose', reasons: [] };
}

/**
 * The whole decision. `git(args)` returns stdout or throws. Only a
 * pull_request merge commit (exactly two parents) can be routed as prose.
 */
export function route({ event, git }) {
  if (event !== 'pull_request') return { route: 'full', reasons: [`event ${event || '(none)'}`] };
  try {
    const parents = git(['rev-list', '--parents', '-n', '1', 'HEAD']).trim().split(/\s+/);
    if (parents.length !== 3) return { route: 'full', reasons: [`HEAD has ${parents.length - 1} parent(s), expected a merge`] };
    const raw = git(['diff', '--raw', '-z', '--no-abbrev', '--no-renames', '--no-ext-diff', 'HEAD^1', 'HEAD']);
    return classify(parseRawDiff(raw));
  } catch (err) {
    return { route: 'full', reasons: [`error: ${err instanceof Error ? err.message.split('\n')[0] : String(err)}`] };
  }
}

function main() {
  const git = (args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const result = route({ event: process.env.GITHUB_EVENT_NAME, git });
  const full = result.route === 'full' ? 'true' : 'false';
  const lines = [`route=${result.route}`, ...result.reasons.slice(0, 20).map((r) => `  ${r}`)];
  if (result.reasons.length > 20) lines.push(`  (+${result.reasons.length - 20} more)`);
  console.log(lines.join('\n'));
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `full=${full}\n`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### CI route: ${result.route}\n\n\`\`\`\n${lines.join('\n')}\n\`\`\`\n`);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
