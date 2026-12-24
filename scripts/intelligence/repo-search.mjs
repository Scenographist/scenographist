// Ranked search over the files of one exact commit (SCENO-INT-31, #611).
//
// Finds the files that best match a question in plain words, with BM25 over
// words and the parts of identifiers. It reads Git objects of the pinned
// commit, never the workspace, so an agent cannot plant its own evidence.
// Every result names the commit, path, blob and line it came from.
// Deterministic; no model, network or stored index.
// Contract and measured results: docs/intelligence/repo-search.md.
import { spawnSync } from 'node:child_process';
import { ALWAYS_DENY, globRe } from './controlled-exec.mjs';

export const LIMITS = Object.freeze({ files: 20_000, fileBytes: 524_288, totalBytes: 134_217_728, queryChars: 500, results: 50 });
/** The usual BM25 constants, and how many times a word in the path counts. */
export const PARAMETERS = Object.freeze({ k1: 1.2, b: 0.75, pathWeight: 5 });

const TEXT = /\.(?:[cm]?[jt]sx?|py|sql|md|json|ya?ml|toml|css|html|sh|rs|swift|kt|java|c|cc|cpp|h|hpp|wgsl|glsl|vert|frag)$/i;
const SHA = /^[0-9a-f]{40}$/;
const STOP = new Set('a an and are as at be been but by can do does for from has have how i if in into is it its no not of on or so that the their them then there these this to up was what when where which who why will with you your'.split(' '));
const HIDDEN = ALWAYS_DENY.map(globRe);

export class SearchError extends Error {}

function git(repo, args, input) {
  const run = spawnSync('git', ['-c', 'protocol.allow=never', '-c', 'core.fsmonitor=false', '--no-replace-objects', ...args], {
    cwd: repo, input, timeout: 60_000, maxBuffer: LIMITS.totalBytes * 2,
    env: { PATH: '/usr/bin:/bin', HOME: '/nonexistent', LANG: 'C', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1' },
  });
  if (run.error || run.status !== 0) throw new SearchError('the commit could not be read');
  return run.stdout;
}

/** Words and identifier parts: `sceneRevision` gives scenerevision, scene and revision. */
export function terms(text) {
  const out = [];
  const add = (word) => { if (word.length > 1 && word.length <= 64 && !STOP.has(word)) out.push(singular(word)); };
  for (const [word] of text.matchAll(/[\p{L}\p{N}]+/gu)) {
    const parts = word.split(/(?<=[\p{Ll}\p{N}])(?=\p{Lu})|(?<=\p{Lu})(?=\p{Lu}\p{Ll})/u);
    add(word.toLowerCase());
    if (parts.length > 1) for (const part of parts) add(part.toLowerCase());
  }
  return out;
}
const singular = (word) => (/[^su]s$/.test(word) && word.length > 3 ? word.slice(0, -1) : word);

const tally = (words) => {
  const counts = new Map();
  for (const word of words) counts.set(word, (counts.get(word) ?? 0) + 1);
  return counts;
};

/** The searchable files of a commit: { path, blob }. Secrets, CI files, links, binaries and very large files are left out. */
function filesOf(repo, commit) {
  const files = [];
  for (const line of git(repo, ['ls-tree', '-r', '-l', '-z', commit]).toString('utf8').split('\0')) {
    const [meta, path] = line.split('\t');
    if (!path) continue;
    const [mode, type, blob, size] = meta.split(/ +/);
    if (type !== 'blob' || !mode.startsWith('100') || Number(size) > LIMITS.fileBytes || !TEXT.test(path) || HIDDEN.some((glob) => glob.test(path))) continue;
    files.push({ path, blob, size: Number(size) });
  }
  if (files.length > LIMITS.files || files.reduce((sum, file) => sum + file.size, 0) > LIMITS.totalBytes) throw new SearchError('the commit is too large to search');
  return files;
}

function readBlobs(repo, blobs) {
  const texts = new Map();
  if (!blobs.length) return texts;
  const out = git(repo, ['cat-file', '--batch'], `${blobs.join('\n')}\n`);
  let at = 0;
  for (const blob of blobs) {
    const end = out.indexOf(10, at);
    const [id, type, size] = out.toString('latin1', at, end).split(' ');
    if (id !== blob || type !== 'blob') throw new SearchError('the commit could not be read');
    texts.set(blob, out.toString('utf8', end + 1, end + 1 + Number(size)));
    at = end + 1 + Number(size) + 1;
  }
  return texts;
}

/** An index of one commit. `cache` (blob -> word counts) may be shared between commits: a blob never changes. */
export function buildIndex(repo, commit, cache = new Map()) {
  if (typeof commit !== 'string' || !SHA.test(commit) || git(repo, ['cat-file', '-t', commit]).toString().trim() !== 'commit') throw new SearchError('a full commit SHA is required');
  const files = filesOf(repo, commit);
  const missing = [...new Set(files.map(({ blob }) => blob))].filter((blob) => !cache.has(blob));
  for (const [blob, text] of readBlobs(repo, missing)) {
    const counts = tally(terms(text));
    cache.set(blob, { counts, length: [...counts.values()].reduce((a, b) => a + b, 0) });
  }
  const seenIn = new Map();
  const documents = files.map(({ path, blob }) => {
    const { counts, length } = cache.get(blob);
    const inPath = tally(terms(path));
    for (const word of counts.keys()) seenIn.set(word, (seenIn.get(word) ?? 0) + 1);
    for (const word of inPath.keys()) if (!counts.has(word)) seenIn.set(word, (seenIn.get(word) ?? 0) + 1);
    return { path, blob, counts, length, inPath };
  });
  return { repo, commit, documents, seenIn, meanLength: documents.reduce((sum, d) => sum + d.length, 0) / (documents.length || 1) || 1 };
}

/** Files in order of BM25 score, best first. Ties go by path. Files with no word in common are left out. */
export function rank(index, question, { k1, b, pathWeight } = PARAMETERS) {
  const words = [...new Set(terms(question))];
  const n = index.documents.length;
  const weight = new Map(words.map((word) => { const df = index.seenIn.get(word) ?? 0; return [word, Math.log(1 + (n - df + 0.5) / (df + 0.5))]; }));
  const ranked = [];
  for (const doc of index.documents) {
    let score = 0;
    const matched = [];
    for (const word of words) {
      const count = (doc.counts.get(word) ?? 0) + pathWeight * (doc.inPath.get(word) ?? 0);
      if (!count) continue;
      matched.push(word);
      score += weight.get(word) * count * (k1 + 1) / (count + k1 * (1 - b + b * doc.length / index.meanLength));
    }
    if (matched.length) ranked.push({ path: doc.path, blob: doc.blob, score, matched });
  }
  return { words, weight, ranked: ranked.sort((x, y) => y.score - x.score || (x.path < y.path ? -1 : 1)) };
}

/**
 * The best files for a question, each with its best line. `notFound` lists the
 * question's words that no file contains. An empty `results` means nothing in
 * the commit shares a word with the question; it is never padded.
 * No score is returned: it orders these results and means nothing else.
 */
export function searchFiles(index, question, limit = 10) {
  if (typeof question !== 'string' || !question.trim() || question.length > LIMITS.queryChars) throw new SearchError(`a question of 1 to ${LIMITS.queryChars} characters is required`);
  if (!Number.isInteger(limit) || limit < 1 || limit > LIMITS.results) throw new SearchError(`limit must be 1 to ${LIMITS.results}`);
  const { words, weight, ranked } = rank(index, question);
  const top = ranked.slice(0, limit);
  const texts = readBlobs(index.repo, [...new Set(top.map(({ blob }) => blob))]);
  return {
    commit: index.commit,
    results: top.map(({ path, blob, matched }) => {
      let best = { line: 1, text: '', value: 0 };
      texts.get(blob).split('\n').forEach((text, i) => {
        const value = [...new Set(terms(text))].reduce((sum, word) => sum + (weight.get(word) ?? 0), 0);
        if (value > best.value) best = { line: i + 1, text: text.trim().slice(0, 200), value };
      });
      return { path, blob, line: best.line, text: best.text, matched };
    }),
    total: ranked.length,
    notFound: words.filter((word) => !index.seenIn.has(word)),
  };
}
