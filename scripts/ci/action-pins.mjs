#!/usr/bin/env node
// Supply-chain check for workflow files (#466). Fails when:
//   - a `uses:` reference is not pinned to a full 40-hex commit SHA with the
//     release tag as a trailing comment (`owner/repo@<sha> # v1.2.3`);
//   - one action is pinned to two SHAs, or one SHA carries two tag comments;
//   - an actions/checkout step does not set `persist-credentials: false` as a
//     direct key of its `with:` (text inside a block scalar does not count);
//   - a `uses:` appears in a form this reader does not place: a flow mapping
//     or sequence, a quoted, tagged or anchored key, a complex key (`? uses`)
//     or a double-quoted key with an escape (`"u\x73es"`).
// Local actions (`./path`) are allowed; `docker://` needs an @sha256 digest.
// The SHA-to-tag mapping itself is verified upstream when a pin is changed
// (docs/ci.md); this check is offline.
//
// Line-based on purpose: workflow-lint runs it without `npm install`. It is
// not a YAML parser: it rejects the spellings listed above, not every
// spelling YAML allows. The owner's "require full-length commit SHA" setting
// (docs/ci.md) is the enforcement that does not depend on this reader.
// Usage: node scripts/ci/action-pins.mjs [file.yml ...]
//        (default: every .yml/.yaml under .github/workflows, plus every
//        action.yml/action.yaml under .github/actions)

import { appendFileSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const PINNED = /^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)((?:\/[A-Za-z0-9_.\/-]+)?)@([0-9a-f]{40})$/;
const TAG = /^v?\d+(?:\.\d+){0,2}(?:[-+][0-9A-Za-z.-]+)?$/;
const DOCKER = /^docker:\/\/\S+@sha256:[0-9a-f]{64}$/;

const indentOf = (line) => line.length - line.trimStart().length;
const isContent = (line) => line.trim() !== '' && !line.trimStart().startsWith('#');
const unquote = (s) => (/^(['"]).*\1$/.test(s) ? s.slice(1, -1) : s);

/**
 * Checks one workflow's text. Returns { refs, checkouts, problems }:
 * refs are the recognised references, checkouts counts actions/checkout
 * steps, problems are "file:line: message" strings.
 */
export function checkWorkflow(text, file = 'workflow') {
  const lines = text.split(/\r?\n/);
  const refs = [];
  const problems = [];
  let checkouts = 0;
  const bad = (i, message) => problems.push(`${file}:${i + 1}: ${message}`);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!isContent(line)) continue;
    const bare = line.replace(/\s#.*$/, '');
    // A complex key (`? uses` / `: value`) or a double-quoted key with an
    // escape (`"u\x73es"`) can spell `uses` without the word appearing.
    if (/^\s*(?:-\s+)*\?(?:\s|$)/.test(bare)) {
      bad(i, 'complex mapping key (`? key`); write `uses: owner/repo@<sha> # <tag>` on its own line');
      continue;
    }
    const quotedKeys = bare.match(/(?:^\s*(?:-\s+)*|[{,[]\s*)"(?:[^"\\]|\\.)*"\s*:/g) ?? [];
    if (quotedKeys.some((k) => k.includes('\\'))) {
      bad(i, 'double-quoted key with an escape; write keys plainly');
      continue;
    }
    const m = /^(\s*)(-\s+)?uses:(?:\s+(.*))?$/.exec(line);
    if (!m) {
      // `uses` as a key anywhere else (flow mapping, quoted key, same-line
      // list nesting) would escape the checks below.
      if (/(^|[\s{,[\-])["']?uses["']?\s*:/.test(bare)) bad(i, 'unrecognised `uses:` form; write it as its own `uses: owner/repo@<sha> # <tag>` line');
      continue;
    }
    const rest = (m[3] ?? '').trim();
    const c = /^(\S+)(?:\s+#\s*(.*))?$/.exec(rest);
    if (!c) {
      bad(i, `unreadable \`uses:\` value ${JSON.stringify(rest)}`);
      continue;
    }
    const value = unquote(c[1]);
    const comment = (c[2] ?? '').trim();
    if (value.startsWith('./')) continue;
    if (value.startsWith('docker://')) {
      if (!DOCKER.test(value)) bad(i, `${value} is not pinned to an @sha256 digest`);
      continue;
    }
    const p = PINNED.exec(value);
    if (!p) {
      bad(i, `${value} is not pinned to a full commit SHA`);
    } else if (!TAG.test(comment)) {
      bad(i, `${value} needs the release tag as a trailing comment (\`# v1.2.3\`)`);
    } else {
      refs.push({ file, line: i + 1, action: p[1] + p[2], repo: p[1], sha: p[3], tag: comment });
    }

    // A sub-path (`actions/checkout/.@<sha>`) is still the checkout action.
    if (!/^actions\/checkout(\/|@|$)/i.test(value)) continue;
    checkouts++;
    // The step runs from its `- ` line to the next line indented no deeper.
    const keyCol = m[1].length + (m[2]?.length ?? 0);
    let start = i;
    if (!m[2]) while (start > 0 && !(isContent(lines[start]) && new RegExp(`^\\s{0,${keyCol - 1}}-\\s`).test(lines[start]) && indentOf(lines[start]) < keyCol)) start--;
    const dashCol = indentOf(lines[start]);
    let end = i + 1;
    while (end < lines.length && !(isContent(lines[end]) && indentOf(lines[end]) <= dashCol)) end++;
    let withCol = -1;
    let childCol = -1;
    let ok = false;
    let conflicting = false;
    for (let k = start; k < end; k++) {
      if (!isContent(lines[k])) continue;
      const body = k === start ? lines[k].replace(/^(\s*)-(\s+)/, (_, a, b) => `${a} ${b}`) : lines[k];
      const col = indentOf(body);
      const text = body.trim().replace(/\s+#.*$/, '');
      if (col === keyCol) {
        withCol = text === 'with:' ? col : -1;
        childCol = -1;
      } else if (withCol >= 0 && col > withCol) {
        // Only a direct key of `with:` counts: the first child sets the
        // indent, and anything deeper is a value (a block scalar's text).
        if (childCol < 0) childCol = col;
        if (col !== childCol || !/^["']?persist-credentials["']?\s*:/.test(text)) continue;
        if (text === 'persist-credentials: false') ok = true;
        else conflicting = true;
      }
    }
    if (!ok || conflicting) bad(i, 'actions/checkout must set `with: persist-credentials: false`');
  }
  return { refs, checkouts, problems };
}

/** Checks several { file, text } workflows together, adding cross-file consistency. */
export function checkAll(workflows) {
  const out = { refs: [], checkouts: 0, problems: [] };
  for (const { file, text } of workflows) {
    const r = checkWorkflow(text, file);
    out.refs.push(...r.refs);
    out.checkouts += r.checkouts;
    out.problems.push(...r.problems);
  }
  const shaOf = new Map();
  const tagOf = new Map();
  for (const r of out.refs) {
    const first = shaOf.get(r.repo);
    if (first === undefined) shaOf.set(r.repo, r);
    else if (first.sha !== r.sha) out.problems.push(`${r.file}:${r.line}: ${r.repo} is pinned to ${r.sha} here but ${first.sha} at ${first.file}:${first.line}`);
    const key = `${r.repo}@${r.sha}`;
    const tagged = tagOf.get(key);
    if (tagged === undefined) tagOf.set(key, r);
    else if (tagged.tag !== r.tag) out.problems.push(`${r.file}:${r.line}: ${key} is commented ${r.tag} here but ${tagged.tag} at ${tagged.file}:${tagged.line}`);
  }
  return out;
}

/** Every action.yml / action.yaml under a directory, at any depth. */
function actionFiles(dir) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) out.push(...actionFiles(path));
    else if (/^action\.ya?ml$/.test(entry.name)) out.push(path);
  }
  return out;
}

/**
 * Reads the listed files, or every workflow under `dir` plus every composite
 * action (`action.yml`) under the sibling `actions` directory.
 */
export function readWorkflows(dir = '.github/workflows', files) {
  const list = files?.length
    ? files
    : [...readdirSync(dir).filter((f) => /\.ya?ml$/.test(f)).sort().map((f) => `${dir}/${f}`), ...actionFiles(join(dirname(dir), 'actions'))];
  return list.map((file) => ({ file, text: readFileSync(file, 'utf8') }));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  let result;
  try {
    const workflows = readWorkflows('.github/workflows', process.argv.slice(2));
    if (workflows.length === 0) throw new Error('no workflow files found');
    result = checkAll(workflows);
  } catch (error) {
    console.error(`action-pins: ${error.message}`);
    process.exit(1);
  }
  const head = `action pins: ${result.refs.length} pinned reference(s), ${result.checkouts} checkout(s), ${result.problems.length} problem(s)`;
  console.log(head);
  for (const p of result.problems) console.error(p);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### ${head}\n\n${result.problems.map((p) => `- ${p}`).join('\n')}\n`);
  process.exit(result.problems.length ? 1 : 0);
}
