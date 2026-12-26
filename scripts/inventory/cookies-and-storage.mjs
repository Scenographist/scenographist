// Which cookies and browser storage keys does the app set? (LEG2)
//
// Scans client/src, worker and shared (tests left out) for:
//   - cookies: setCookie(c, NAME, ...) and setSignedCookie(c, NAME, ...) on
//     the server, `document.cookie = ...` and cookieStore.set(...) in the
//     browser, and any Set-Cookie header written by hand;
//   - storage: every .setItem(KEY, ...) call (localStorage, sessionStorage or
//     a storage object handed in), localStorage[KEY] = ... and
//     localStorage.key = ... (the same for sessionStorage), plus
//     indexedDB.open() and caches.open().
// Writes docs/cookie-and-storage-inventory.md.
// scripts/ci/data-inventories.test.mjs fails when that file no longer matches
// the code, so a new cookie or key written in one of these forms shows up in
// it. A write in any other form (through a library, or a storage object under
// another name that is indexed directly) is not seen.
//
// Names are followed through constants and one-line key helpers in the same
// file (or an exported constant elsewhere). A key that is a parameter of the
// function around the write is followed to that function's calls, in the same
// file and in files that import it. A key the scan cannot follow is
// printed as the code spells it. Purposes are the comment on the name's
// declaration (for a cookie, else the comment above the call that sets it);
// where there is none the page says "purpose to be confirmed". Keys only read or removed are not listed.
//
//   node scripts/inventory/cookies-and-storage.mjs          write the file
//   node scripts/inventory/cookies-and-storage.mjs --check  exit 1 when it is stale
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const OUTPUT = 'docs/cookie-and-storage-inventory.md';
export const ROOTS = ['client/src', 'worker', 'shared'];
export const UNKNOWN_PURPOSE = 'purpose to be confirmed';

const SOURCE = /\.(?:ts|tsx|js|jsx|mjs)$/;
const TEST = /\.test\.|\.spec\.|(?:^|\/)(?:test|tests|__tests__|__mocks__)\//;

/** The files the scan reads, among some repository-relative paths. */
export function scanned(paths) {
  return paths.filter((p) => ROOTS.some((r) => p.startsWith(`${r}/`)) && SOURCE.test(p) && !TEST.test(p)).sort();
}

/** Where the bracket, quote or template that opens at `i` closes. */
function closeOf(src, i) {
  const open = src[i];
  if (open === '"' || open === "'") {
    for (let j = i + 1; j < src.length; j++) { if (src[j] === '\\') j++; else if (src[j] === open || src[j] === '\n') return j; }
    return src.length;
  }
  if (open === '`') {
    for (let j = i + 1; j < src.length; j++) {
      if (src[j] === '\\') j++;
      else if (src[j] === '`') return j;
      else if (src[j] === '$' && src[j + 1] === '{') j = closeOf(src, j + 1);
    }
    return src.length;
  }
  const close = { '(': ')', '[': ']', '{': '}' }[open];
  for (let j = i + 1; j < src.length; j++) {
    if ('"\'`([{'.includes(src[j])) j = closeOf(src, j);
    else if (src[j] === close) return j;
  }
  return src.length;
}

/** The expression that starts at `from` and runs to the next comma, semicolon, closing bracket or line end outside any bracket. */
function expressionAt(src, from) {
  let j = from;
  for (; j < src.length; j++) {
    if ('"\'`([{'.includes(src[j])) j = closeOf(src, j);
    else if (',;)]}\n'.includes(src[j])) break;
  }
  return src.slice(from, j).trim();
}

/** The arguments of the call whose opening bracket is at `open`, split at the commas outside any bracket, over as many lines as the call takes. */
function argumentsAt(src, open) {
  const end = closeOf(src, open);
  const out = [];
  let start = open + 1;
  for (let j = start; j < end; j++) {
    if ('"\'`([{'.includes(src[j])) j = closeOf(src, j);
    else if (src[j] === ',') { out.push(src.slice(start, j)); start = j + 1; }
  }
  out.push(src.slice(start, end));
  return out.map((arg) => arg.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, '').trim()).filter(Boolean);
}

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The nearest declaration of `name` at or above `before` (also inside a `const a = 1, b = 2` list): its value as written, and where it starts. */
function declared(src, name, before = src.length) {
  const found = [...src.matchAll(new RegExp(String.raw`(?:\b(?:const|let|var)\s+|,\s*)${escape(name)}\s*(?::[^=\n]+)?=(?![=>])\s*`, 'g'))];
  const hit = found.filter((m) => m.index <= before).pop() ?? found[0];
  return hit ? { value: expressionAt(src, hit.index + hit[0].length), at: hit.index } : null;
}

/** What a one-line helper `name(...)` returns, as written, and where it is declared. */
function returned(src, name) {
  const arrow = new RegExp(String.raw`(?:\b(?:const|let)\s+|,\s*)${escape(name)}\s*=\s*(?:\([^)]*\)|\w+)\s*(?::[^=\n]+)?=>\s*`).exec(src);
  if (arrow && src[arrow.index + arrow[0].length] !== '{') return { value: expressionAt(src, arrow.index + arrow[0].length), at: arrow.index };
  const fn = new RegExp(String.raw`\bfunction\s+${escape(name)}\s*\([^)]*\)\s*(?::[^{\n]+)?\{\s*return\s+`).exec(src);
  return fn ? { value: expressionAt(src, fn.index + fn[0].length), at: fn.index } : null;
}

/** The comment that ends on the line above `at` (or on the same line, before it), as one line of text. */
export function commentAbove(src, at) {
  const lineStart = src.lastIndexOf('\n', at - 1) + 1;
  const sameLine = /\/\*\*?([^*]*(?:\*(?!\/)[^*]*)*)\*\/\s*(?:export\s+)?$/.exec(src.slice(lineStart, at));
  const lines = src.slice(0, lineStart).split('\n').slice(0, -1);
  let text = sameLine ? sameLine[1] : '';
  if (!text) {
    const taken = [];
    let i = lines.length - 1;
    if (/\*\/\s*$/.test(lines[i] ?? '')) {
      for (; i >= 0; i--) { taken.unshift(lines[i]); if (/\/\*/.test(lines[i])) break; }
    } else {
      for (; i >= 0 && /^\s*\/\//.test(lines[i]); i--) taken.unshift(lines[i]);
    }
    text = taken.join(' ');
  }
  return text.replace(/\/\*\*?|\*\/|(^|\s)\/\/+|(^|\s)\*(?=\s|$)/g, ' ').replace(/\s+/g, ' ').replace(/\|/g, '/').trim();
}

/**
 * The name a key expression stands for. `${id}` in a template becomes <id>
 * unless id is a constant text. Returns { name, at } where `at` is the place
 * of the last declaration followed in this file (for its comment), or null.
 */
export function resolveKey(expr, src, before, exported = new Map(), depth = 0) {
  const literal = /^(["'])((?:\\.|(?!\1).)*)\1$/.exec(expr);
  if (literal) return { name: literal[2], at: null };
  if (/^`[\s\S]*`$/.test(expr) && closeOf(expr, 0) === expr.length - 1) {
    let name = '';
    for (let i = 1; i < expr.length - 1; i++) {
      if (expr[i] === '$' && expr[i + 1] === '{') {
        const end = closeOf(expr, i + 1);
        const inner = expr.slice(i + 2, end).trim();
        const known = depth < 4 && /^[\w$]+(?:\(.*\))?$/.test(inner) ? resolveKey(inner, src, before, exported, depth + 1) : null;
        name += known && !known.unresolved ? known.name : `<${inner.replace(/\s+/g, ' ')}>`;
        i = end;
      } else name += expr[i];
    }
    return { name, at: null };
  }
  if (depth < 4 && /^[\w$]+$/.test(expr)) {
    const local = declared(src, expr, before);
    if (local && local.value && local.value !== expr) {
      const next = resolveKey(local.value, src, local.at, exported, depth + 1);
      return { ...next, at: next.at ?? local.at };
    }
    if (exported.has(expr)) return { ...exported.get(expr), at: null };
  }
  const call = /^([\w$]+)\(/.exec(expr);
  if (depth < 4 && call && closeOf(expr, call[1].length) === expr.length - 1) {
    const helper = returned(src, call[1]);
    if (helper) {
      const next = resolveKey(helper.value, src, helper.at, exported, depth + 1);
      if (!next.unresolved) return { ...next, at: next.at ?? helper.at };
    }
  }
  return { name: expr.replace(/\s+/g, ' '), at: null, unresolved: true };
}

/** Seconds for a lifetime written as a number or a product of numbers, possibly behind a constant; else null. */
function seconds(expr, src, before) {
  let value = expr;
  for (let i = 0; i < 3 && /^[\w$]+$/.test(value) && !/^\d+$/.test(value); i++) value = declared(src, value, before)?.value ?? '';
  if (!/^\d[\d\s*_]*$/.test(value)) return null;
  return value.replace(/_/g, '').split('*').reduce((total, n) => total * Number(n), 1);
}

const UNSTATED = 'not stated in code (ends with the browser session unless set elsewhere)';

function lifetime(expr, src, before) {
  if (!expr) return UNSTATED;
  const s = seconds(expr, src, before);
  if (s === null) return `max-age \`${expr}\``;
  const span = s % 86400 === 0 ? `${s / 86400} day${s === 86400 ? '' : 's'}` : s % 60 === 0 ? `${s / 60} minutes` : `${s} seconds`;
  return `${span} (max-age ${s} seconds)`;
}

/**
 * The text that holds a cookie's options: the object itself, the object a
 * constant stands for, or the body of a helper in the same file. `known` is
 * false when the options cannot be followed to something this can read.
 */
function optionsText(expr, src, before, depth = 0) {
  if (!expr) return { text: '', known: true };
  if (expr[0] === '{') return { text: expr, known: true };
  if (depth < 3 && /^[\w$]+$/.test(expr)) {
    const local = declared(src, expr, before);
    return local?.value ? optionsText(local.value, src, local.at, depth + 1) : { text: '', known: false };
  }
  const helper = /^([\w$]+)\(/.exec(expr);
  if (helper && closeOf(expr, helper[1].length) === expr.length - 1) {
    const fn = new RegExp(String.raw`\bfunction\s+${escape(helper[1])}\s*\([^)]*\)\s*(?::[^{\n]+)?\{`).exec(src);
    if (fn) return { text: src.slice(fn.index + fn[0].length - 1, closeOf(src, fn.index + fn[0].length - 1) + 1), known: true };
    const arrow = new RegExp(String.raw`(?:\b(?:const|let|var)\s+|,\s*)${escape(helper[1])}\s*(?::[^=\n]+)?=\s*(?:async\s+)?(?:\([^)]*\)|[\w$]+)\s*(?::[^=\n]+)?=>\s*`).exec(src);
    if (arrow) {
      const from = arrow.index + arrow[0].length;
      return { text: '({'.includes(src[from]) ? src.slice(from, closeOf(src, from) + 1) : expressionAt(src, from), known: true };
    }
  }
  return { text: '', known: false };
}

/**
 * How long a cookie lasts, from the options it is set with (maxAge or
 * expires). When the options cannot be read, the answer says so instead of
 * calling it a session cookie.
 */
function optionsLifetime(options, src, before) {
  const { text, known } = optionsText(options, src, before);
  for (const [word, say] of [['maxAge', (expr) => lifetime(expr, src, before)], ['expires', (expr) => `set by expires: \`${expr.replace(/\s+/g, ' ')}\``]]) {
    const m = new RegExp(String.raw`(?<![\w$.])${word}\b\s*(:\s*)?`).exec(text);
    if (m) return say(m[1] ? expressionAt(text, m.index + m[0].length) : word);
  }
  // A spread, or a helper that hands back something made elsewhere, can carry a lifetime this did not see.
  if (!known || /\.\.\.|\breturn\s+[\w$.]+\s*[;}]/.test(text)) return `lifetime to be confirmed (options: \`${String(options).replace(/\s+/g, ' ')}\`)`;
  return UNSTATED;
}

/**
 * The function around `at` that takes `param`: its name, which argument
 * `param` is, the value it falls back to, and whether it is exported. Null
 * when `param` is not a parameter of a named function there.
 */
function enclosing(src, at, param) {
  const heads = [...src.matchAll(/\bfunction\s+([\w$]+)\s*(?:<[^>(]*>)?\(|\b(?:const|let|var)\s+([\w$]+)\s*(?::[^=\n]+)?=\s*(?:async\s+)?(?:[\w$.]+\(\s*)?(?:async\s+)?\(/g)];
  for (const head of heads.reverse()) {
    const open = head.index + head[0].length - 1, close = closeOf(src, open);
    if (close >= at) continue;
    const params = argumentsAt(src, open);
    const index = params.findIndex((p) => new RegExp(String.raw`^${escape(param)}\??\s*(?:[:=]|$)`).test(p));
    if (index === -1) continue;
    const start = close + 1 + /^\s*(?::[^={]+?)?\s*(?:=>)?\s*/.exec(src.slice(close + 1))[0].length;
    const end = src[start] === '{' ? closeOf(src, start) : start + expressionAt(src, start).length;
    if (end < at) continue;
    const fallback = /=(?![=>])\s*([\s\S]+)$/.exec(params[index].replace(/^[\w$]+\??\s*(?::[^=]+)?/, ''))?.[1] ?? '';
    return { name: head[1] ?? head[2], index, fallback, at: head.index, body: start, exported: /\bexport\s+(?:default\s+)?(?:async\s+)?$/.test(src.slice(Math.max(0, head.index - 40), head.index)) };
  }
  return null;
}

/**
 * The keys a wrapper is called with: one { expr, src, at } for each call of
 * `fn.name` in this file, and, when it is exported, in the files that import it.
 */
function callsOf(fn, path, src, files) {
  const calls = [];
  const within = [{ path, source: src }, ...(fn.exported ? files.filter((f) => f.path !== path && new RegExp(String.raw`\bimport\b[^;]*\b${escape(fn.name)}\b[^;]*\bfrom\b`).test(f.source)) : [])];
  for (const file of within)
    for (const m of file.source.matchAll(new RegExp(String.raw`(?<![\w$.])${escape(fn.name)}\s*\(`, 'g'))) {
      if (file.path === path && m.index + m[0].length - 1 === fn.at + src.slice(fn.at).indexOf('(')) continue;
      if (/\bfunction\s+$/.test(file.source.slice(Math.max(0, m.index - 12), m.index))) continue;
      const expr = argumentsAt(file.source, m.index + m[0].length - 1)[fn.index] ?? fn.fallback;
      if (expr) calls.push({ expr, src: expr === fn.fallback ? src : file.source, at: expr === fn.fallback ? fn.at : m.index });
    }
  return calls;
}

/** Which storage a .setItem receiver is, from its own text or from how the file gives it a value. */
function storageKind(receiver, src) {
  const direct = /(local|session)Storage/.exec(receiver);
  if (direct) return `${direct[1]}Storage`;
  const id = /([\w$]+)\??$/.exec(receiver)?.[1];
  const given = id && new RegExp(String.raw`\b${escape(id)}\s*(?::[^=,)\n]+)?=\s*[^,;\n]*?\b(local|session)Storage\b`).exec(src);
  if (given) return `${given[1]}Storage`;
  const named = new Set([...src.matchAll(/\b(local|session)Storage\b/g)].map((m) => m[1]));
  if (named.size === 1) return `${[...named][0]}Storage (the only kind this file names)`;
  return 'storage object passed in by the caller (kind to be confirmed)';
}

const KEPT = { localStorage: 'until the app or the person clears it', sessionStorage: 'until the tab is closed' };

/** Exported text constants of every file, by name. A name exported twice with different text is left out. */
export function exportedConstants(files) {
  const all = new Map();
  for (const { source } of files)
    for (const m of source.matchAll(/\bexport\s+const\s+([\w$]+)\s*(?::[^=\n]+)?=\s*(["'])((?:\\.|(?!\2).)*)\2/g))
      all.set(m[1], all.has(m[1]) && all.get(m[1]).name !== m[3] ? null : { name: m[3] });
  return new Map([...all].filter(([, v]) => v));
}

/**
 * Every cookie and storage write in these files.
 * `files` is [{ path, source }]. Returns { cookies, storage, other }, each a
 * sorted list of rows with no repeats.
 */
export function inventory(files) {
  const exported = exportedConstants(files);
  const cookies = [], storage = [], other = [];
  for (const { path, source: src } of files) {
    // A comment above a setCookie call is about the cookie. One above a setItem call is often about the code around it, so storage keys take only the comment on their own declaration.
    const purpose = (key, at) => (key.at !== null && commentAbove(src, key.at)) || (at === null ? '' : commentAbove(src, at)) || UNKNOWN_PURPOSE;
    for (const m of src.matchAll(/(?<![\w$.])set(Signed)?Cookie\s*\(/g)) {
      // setCookie(c, name, value, options); setSignedCookie(c, name, value, secret, options).
      const args = argumentsAt(src, m.index + m[0].length - 1);
      const nameExpr = args[1], options = args[m[1] ? 4 : 3];
      if (!nameExpr || /^(?:function|async)\b/.test(src.slice(Math.max(0, m.index - 9), m.index).trim())) continue;
      const key = resolveKey(nameExpr, src, m.index, exported);
      cookies.push({ name: key.name, where: path, set: 'server (Set-Cookie)', purpose: purpose(key, m.index), lifetime: optionsLifetime(options, src, m.index) });
    }
    for (const m of src.matchAll(/\bdocument\.cookie\s*=(?!=)\s*/g)) {
      const written = expressionAt(src, m.index + m[0].length);
      const resolved = resolveKey(written, src, m.index, exported);
      const value = resolved.name;
      const key = { name: value.split('=')[0], at: declared(src, /^`\$\{([\w$]+)\}/.exec(written)?.[1] ?? '\0', m.index)?.at ?? null };
      const age = /max-age=([^;]+)/i.exec(value)?.[1].replace(/^<|>$/g, '') ?? '';
      const expires = /expires=([^;]+)/i.exec(value)?.[1].trim();
      const lasts = age ? lifetime(age, src, m.index) : expires ? `set by expires: \`${expires}\`` : resolved.unresolved ? `lifetime to be confirmed (value: \`${value}\`)` : UNSTATED;
      cookies.push({ name: key.name, where: path, set: 'browser (document.cookie)', purpose: purpose(key, m.index), lifetime: lasts });
    }
    for (const m of src.matchAll(/\bcookieStore\s*\.\s*set\s*\(/g)) {
      // cookieStore.set(name, value) or cookieStore.set({ name, value, expires }).
      const [first] = argumentsAt(src, m.index + m[0].length - 1);
      if (!first) continue;
      const named = first[0] === '{' ? /(?<![\w$.])name\b\s*(:\s*)?/.exec(first) : null;
      const nameExpr = first[0] !== '{' ? first : named ? (named[1] ? expressionAt(first, named.index + named[0].length) : 'name') : first;
      const key = resolveKey(nameExpr, src, m.index, exported);
      cookies.push({ name: key.name, where: path, set: 'browser (cookieStore)', purpose: purpose(key, m.index), lifetime: first[0] === '{' ? optionsLifetime(first, src, m.index) : UNSTATED });
    }
    for (const m of src.matchAll(/(["'`])set-cookie\1/gi))
      cookies.push({ name: 'written as a raw Set-Cookie header (name to be confirmed)', where: path, set: 'server (Set-Cookie)', purpose: UNKNOWN_PURPOSE, lifetime: 'to be confirmed' });
    const stored = (key, kind) => storage.push({ name: key.unresolved ? `as written: ${key.name}` : key.name, kind, where: path, purpose: purpose(key, null), lifetime: KEPT[kind.split(' ')[0]] ?? 'depends on the kind of storage' });
    for (const m of src.matchAll(/([\w$.]+(?:\([^()]*\))?\??)\s*\.\s*setItem\s*\(/g)) {
      const [keyExpr] = argumentsAt(src, m.index + m[0].length - 1);
      if (!keyExpr) continue;
      const kind = storageKind(m[1], src);
      // A key that is a parameter of the function around this write: the real keys are at that function's calls.
      const wrapper = /^[\w$]+$/.test(keyExpr) ? enclosing(src, m.index, keyExpr) : null;
      const local = wrapper && declared(src, keyExpr, m.index);
      const calls = wrapper && !(local && local.at >= wrapper.body && local.at < m.index) ? callsOf(wrapper, path, src, files) : [];
      for (const call of calls) stored(resolveKey(call.expr, call.src, call.at, exported), kind);
      if (!calls.length) stored(resolveKey(keyExpr, src, m.index, exported), kind);
    }
    // localStorage[KEY] = ... and localStorage.key = ... write a key too.
    for (const m of src.matchAll(/\b(local|session)Storage\s*(?:\[\s*|\.\s*([A-Za-z_$][\w$]*)\s*(?:\|\||&&|\?\?|\+)?=(?![=>]))/g)) {
      if (m[2]) { if (!/^(?:setItem|getItem|removeItem|clear|key|length)$/.test(m[2])) stored({ name: m[2], at: null }, `${m[1]}Storage`); continue; }
      const from = m.index + m[0].length, keyExpr = expressionAt(src, from);
      const after = src.slice(from).indexOf(keyExpr) + from + keyExpr.length;
      if (keyExpr && /^\s*\]\s*(?:\|\||&&|\?\?|\+)?=(?![=>])/.test(src.slice(after))) stored(resolveKey(keyExpr, src, m.index, exported), `${m[1]}Storage`);
    }
    for (const m of src.matchAll(/\b(indexedDB|caches)\s*\.\s*open\s*\(/g)) {
      const [nameExpr] = argumentsAt(src, m.index + m[0].length - 1);
      const key = resolveKey(nameExpr ?? '', src, m.index, exported);
      other.push({ name: key.name, kind: m[1] === 'caches' ? 'Cache Storage' : 'IndexedDB', where: path, purpose: purpose(key, null), lifetime: KEPT.localStorage });
    }
  }
  const tidy = (rows) => {
    const seen = new Map();
    for (const row of rows) {
      // Two writes of one cookie with different lifetimes are two rows.
      const id = [row.name, row.kind ?? row.set, row.where, row.set ? row.lifetime : ''].join('\n');
      if (!seen.has(id) || seen.get(id).purpose === UNKNOWN_PURPOSE) seen.set(id, row);
    }
    return [...seen].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, row]) => row);
  };
  return { cookies: tidy(cookies), storage: tidy(storage), other: tidy(other) };
}

// Backslashes too: a table reads "\\|" as an escaped backslash and then a new cell.
const cell = (text) => String(text).replace(/[\\|]/g, '\\$&');
const code = (text) => `\`${cell(text).replace(/`/g, "'")}\``;

/** The inventory page for these files. */
export function render(files) {
  const { cookies, storage, other } = inventory(files);
  const none = (cols) => `| none found |${' |'.repeat(cols - 1)}`;
  return [
    '# Cookie and browser storage inventory',
    '',
    'Generated by `node scripts/inventory/cookies-and-storage.mjs` from the code. Do not edit by hand:',
    '`scripts/ci/data-inventories.test.mjs` fails when this file and the code disagree.',
    '',
    'This is an engineering list for legal review, not a policy. What it covers and what it does not:',
    '',
    `- Scanned: ${ROOTS.map((r) => `\`${r}/\``).join(', ')}, without test files. Static pages, the native apps and anything a third-party script would set are not scanned.`,
    '- Listed: cookies the code sets and browser storage keys the code writes. Keys that are only read or removed are not listed.',
    '- Detected forms: `setCookie` and `setSignedCookie`, `document.cookie = ...`, `cookieStore.set(...)`, a `Set-Cookie` header written by hand, `.setItem(...)`, `localStorage[key] = ...` and `localStorage.key = ...` (the same for `sessionStorage`), `indexedDB.open(...)` and `caches.open(...)`. A cookie or key written any other way is not in this file.',
    '- A cookie\'s lifetime is read from `maxAge` or `expires` where it is set. "to be confirmed" means the scan could not read the options; it does not mean the cookie ends with the browser session.',
    '- A key passed into a small function that does the writing is listed once for each call of that function the scan can find.',
    '- `<...>` in a name is a part filled in when the app runs (for example an account or scene id).',
    '- "as written" means the scan could not follow the key to its text and prints the code instead.',
    '- A purpose is the code comment on the name (for a cookie, else the comment above the line that sets it), copied as it stands. Nobody has reviewed these as descriptions for the public.',
    '- A row is in this file because the code can set it, not because every visitor gets it.',
    '',
    `## Cookies (${cookies.length})`,
    '',
    '| Name | Set by | Where | Purpose (from code comment) | Lifetime |',
    '| --- | --- | --- | --- | --- |',
    ...(cookies.length ? cookies.map((r) => `| ${code(r.name)} | ${r.set} | \`${r.where}\` | ${cell(r.purpose)} | ${cell(r.lifetime)} |`) : [none(5)]),
    '',
    `## Local and session storage (${storage.length})`,
    '',
    '| Key | Storage | Where | Purpose (from code comment) | Kept |',
    '| --- | --- | --- | --- | --- |',
    ...(storage.length ? storage.map((r) => `| ${code(r.name)} | ${r.kind} | \`${r.where}\` | ${cell(r.purpose)} | ${r.lifetime} |`) : [none(5)]),
    '',
    `## IndexedDB and Cache Storage (${other.length})`,
    '',
    '| Name | Storage | Where | Purpose (from code comment) | Kept |',
    '| --- | --- | --- | --- | --- |',
    ...(other.length ? other.map((r) => `| ${code(r.name)} | ${r.kind} | \`${r.where}\` | ${cell(r.purpose)} | ${r.lifetime} |`) : [none(5)]),
    '',
  ].join('\n');
}

/** The scanned files of the repository at root, tracked or new, with their text. */
export function readSources(root) {
  const cwd = fileURLToPath(root);
  const paths = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...ROOTS], { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\0').filter(Boolean);
  return scanned(paths).flatMap((path) => {
    try { return [{ path, source: readFileSync(new URL(path, root), 'utf8') }]; } catch { return []; }
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = new URL('../../', import.meta.url);
  const page = render(readSources(root));
  if (process.argv.includes('--check')) {
    if (readFileSync(new URL(OUTPUT, root), 'utf8') !== page) {
      console.error(`${OUTPUT} is stale. Run: node scripts/inventory/cookies-and-storage.mjs`);
      process.exit(1);
    }
  } else {
    writeFileSync(new URL(OUTPUT, root), page);
    console.log(`wrote ${OUTPUT}`);
  }
}
