/** LEG2, LEG8: the cookie, browser storage and personal data inventories in docs/ match the code and the migrations. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import * as storage from '../inventory/cookies-and-storage.mjs';
import * as personal from '../inventory/personal-data.mjs';

const root = new URL('../../', import.meta.url);
const committed = (file) => readFileSync(new URL(file, root), 'utf8');

test('the committed cookie and storage inventory is what the code produces now', () => {
  assert.equal(committed(storage.OUTPUT), storage.render(storage.readSources(root)), `stale: run node scripts/inventory/cookies-and-storage.mjs`);
});

test('the committed personal data inventory is what the migrations produce now', () => {
  assert.equal(committed(personal.OUTPUT), personal.render(personal.readMigrations(root)), `stale: run node scripts/inventory/personal-data.mjs`);
});

test('a new cookie or storage key changes the inventory', () => {
  const before = storage.readSources(root);
  const page = storage.render(before);
  const added = storage.render([...before, {
    path: 'client/src/lib/zz-new.ts',
    source: 'const TRACKER = "zz_tracker";\nexport function on(c) { setCookie(c, TRACKER, "1", { maxAge: 60 * 60 * 24 * 365 });\n  localStorage.setItem("zz-seen", "1"); }\n',
  }]);
  assert.notEqual(added, page);
  assert.match(added, /\| `zz_tracker` \| server \(Set-Cookie\) \| `client\/src\/lib\/zz-new\.ts` \| purpose to be confirmed \| 365 days \(max-age 31536000 seconds\) \|/);
  assert.match(added, /\| `zz-seen` \| localStorage \| `client\/src\/lib\/zz-new\.ts` \|/);
});

test('cookies are found however they are set, with the name and lifetime the code gives', () => {
  const source = [
    'import { setCookie } from "hono/cookie";',
    '/** Keeps the person signed in. */',
    'export const SESSION = "app_session";',
    'const WEEK = 7 * 24 * 60 * 60;',
    'function options() { return { httpOnly: true, maxAge: 600 }; }',
    'export function a(c) { setCookie(c, SESSION, token, { path: "/", maxAge: WEEK }); }',
    'export function b(c) { setCookie(c, "state", s, options()); }',
    'export function d(c) { setCookie(c, `pref_${kind}`, s); }',
    'export function e() { document.cookie = `${SESSION}_seen=1; path=/; max-age=${WEEK}`; }',
    'export function f(h) { h.append("Set-Cookie", raw); }',
  ].join('\n');
  const { cookies } = storage.inventory([{ path: 'worker/x.ts', source }]);
  assert.deepEqual(cookies.map((r) => [r.name, r.set, r.purpose, r.lifetime]), [
    ['app_session', 'server (Set-Cookie)', 'Keeps the person signed in.', '7 days (max-age 604800 seconds)'],
    ['app_session_seen', 'browser (document.cookie)', 'Keeps the person signed in.', '7 days (max-age 604800 seconds)'],
    ['pref_<kind>', 'server (Set-Cookie)', storage.UNKNOWN_PURPOSE, 'not stated in code (ends with the browser session unless set elsewhere)'],
    ['state', 'server (Set-Cookie)', storage.UNKNOWN_PURPOSE, '10 minutes (max-age 600 seconds)'],
    ['written as a raw Set-Cookie header (name to be confirmed)', 'server (Set-Cookie)', storage.UNKNOWN_PURPOSE, 'to be confirmed'],
  ]);
});

test('storage keys are followed through constants, helpers and storage handed in', () => {
  const source = [
    '// Which panel was open.',
    'const PANEL = "app.panel", keyFor = (account: string) => `app.steps.${account}`;',
    'export const prefix = (id: string) => `app:obs:${id}:`;',
    'const safe = () => window.localStorage;',
    'export function a() { window.localStorage.setItem(PANEL, "open"); }',
    'export function b(account: string, local = safe()) { local?.setItem(keyFor(account), "{}"); }',
    'export function d(id: string, n: string) { sessionStorage.setItem(`${prefix(id)}${n}`, "1"); }',
    'export function e(key: string, storage: Storage) { storage.setItem(key, "1"); }',
    'export function f() { sessionStorage.getItem("only-read"); sessionStorage.removeItem("only-removed"); }',
    'export async function g() { await caches.open("app-shell"); indexedDB.open(DB_NAME, 1); }',
  ].join('\n');
  const { storage: rows, other } = storage.inventory([{ path: 'client/src/x.ts', source }, { path: 'shared/names.ts', source: 'export const DB_NAME = "app-db";' }]);
  assert.deepEqual(rows.map((r) => [r.name, r.kind, r.purpose]), [
    ['app.panel', 'localStorage', 'Which panel was open.'],
    ['app.steps.<account>', 'storage object passed in by the caller (kind to be confirmed)', 'Which panel was open.'],
    ['app:obs:<id>:<n>', 'sessionStorage', storage.UNKNOWN_PURPOSE],
    ['as written: key', 'storage object passed in by the caller (kind to be confirmed)', storage.UNKNOWN_PURPOSE],
  ]);
  assert.deepEqual(other.map((r) => [r.name, r.kind]), [['app-db', 'IndexedDB'], ['app-shell', 'Cache Storage']]);
});

test('test files and folders outside the scan are left out', () => {
  assert.deepEqual(
    storage.scanned(['client/src/a.tsx', 'client/src/a.test.tsx', 'client/src/test/setup.ts', 'worker/test/helpers.ts', 'worker/routes/auth.ts', 'shared/x.ts', 'scripts/x.mjs', 'client/public/x.js', 'worker/readme.md']),
    ['client/src/a.tsx', 'shared/x.ts', 'worker/routes/auth.ts'],
  );
});

test('the schema is what is left after creates, alters, renames and drops', () => {
  const tables = personal.schemaOf([
    { file: '0001_a.sql', sql: "-- CREATE TABLE ghost (email TEXT);\nCREATE TABLE users (\n  id TEXT PRIMARY KEY, -- the key\n  email TEXT UNIQUE,\n  tier TEXT NOT NULL DEFAULT 'a,b' CHECK (tier IN ('a,b','c')),\n  x REAL, y REAL,\n  UNIQUE (email, tier),\n  FOREIGN KEY (id) REFERENCES other (id)\n);\nCREATE TABLE old (id TEXT, note TEXT);" },
    { file: '0002_b.sql', sql: 'ALTER TABLE users ADD COLUMN ip_address TEXT;\nCREATE TABLE IF NOT EXISTS old_next (id TEXT, reviewer_name TEXT, gone TEXT, was TEXT);\nDROP TABLE old;\nALTER TABLE old_next RENAME TO old;\nALTER TABLE old DROP COLUMN gone;\nALTER TABLE old RENAME COLUMN was TO user_agent;' },
  ]);
  assert.deepEqual([...tables].map(([name, t]) => [name, t.file, t.columns]), [
    ['users', '0001_a.sql', ['id', 'email', 'tier', 'x', 'y', 'ip_address']],
    ['old', '0002_b.sql', ['id', 'reviewer_name', 'user_agent']],
  ]);
});

test('columns are flagged by what their name says they hold', () => {
  const flagged = Object.fromEntries(['email', 'reviewer_name', 'ip_address', 'user_agent', 'token_hash', 'password_hash', 'google_id', 'body', 'thumbnail_r2_key', 'attachments', 'user_id', 'design_intent'].map((c) => [c, personal.reasonFor(c)]));
  assert.deepEqual(flagged, {
    email: 'email address',
    reviewer_name: "a person's name",
    ip_address: 'network address',
    user_agent: 'browser or device details',
    token_hash: 'sign-in secret or token (or its hash)',
    password_hash: 'sign-in secret or token (or its hash)',
    google_id: 'account identifier at an outside service',
    body: 'free text typed by a person',
    thumbnail_r2_key: 'reference to a stored or uploaded file',
    attachments: 'reference to a stored or uploaded file',
    user_id: 'links the row to an account or names a person',
    design_intent: 'structured data that can contain text a person typed',
  });
  for (const plain of ['id', 'created_at', 'status', 'token_id', 'dedupe_key', 'position_x', 'size_bytes']) assert.equal(personal.reasonFor(plain), null, plain);
});

test('a new table or column changes the personal data inventory, and every table is on the page', () => {
  const before = personal.readMigrations(root);
  const page = personal.render(before);
  const added = personal.render([...before, { file: '9999_new.sql', sql: 'CREATE TABLE zz_visits (id TEXT PRIMARY KEY, ip_address TEXT, seen_at TEXT);\nALTER TABLE users ADD COLUMN phone_note TEXT;' }]);
  assert.notEqual(added, page);
  assert.ok(added.includes(`| \`zz_visits\` | \`ip_address\` | network address | ${personal.RETENTION} |`));
  assert.ok(added.includes('| `zz_visits` | `migrations/9999_new.sql` | 1 | `id`, `seen_at` |'));
  assert.ok(added.includes(`| \`users\` | \`phone_note\` | free text typed by a person | ${personal.RETENTION} |`));
  for (const [table, { columns }] of personal.schemaOf(before)) {
    assert.ok(page.includes(`| \`${table}\` | \`migrations/`), table);
    for (const column of columns) assert.ok(page.includes(`\`${column}\``), `${table}.${column}`);
  }
  // The evidence the issue names: guest reviewers' names and the session table.
  assert.ok(page.includes("| `review_comments` | `author_name` | a person's name |"));
  assert.ok(page.includes("| `review_decisions` | `reviewer_name` | a person's name |"));
  assert.ok(page.includes('| `users` | `email` | email address |'));
});

test('the cookie inventory names the cookies and keys the issue points at', () => {
  const page = committed(storage.OUTPUT);
  for (const name of ['scenographist_session', 'scenographist_oauth_resume', 'oauth_state', 'oauth_verifier', 'sidebar_state']) assert.ok(page.includes(`| \`${name}\` |`), name);
  assert.ok(page.includes('| `reviewer-name` | localStorage | `client/src/pages/review.tsx` |'));
});

test('token columns whose name does not say so are flagged by table', () => {
  assert.equal(personal.reasonFor('id', 'sessions'), 'sign-in secret or token (or its hash)');
  assert.equal(personal.reasonFor('id', 'password_resets'), 'sign-in secret or token (or its hash)');
  assert.equal(personal.reasonFor('target', 'admin_audit'), 'subject of an admin action (can name an account)');
  assert.equal(personal.reasonFor('id', 'users'), null);
  assert.equal(personal.reasonFor('target', 'export_repairs'), null);
  const page = committed(personal.OUTPUT);
  for (const row of ['| `sessions` | `id` | sign-in secret or token (or its hash) |', '| `password_resets` | `id` | sign-in secret or token (or its hash) |', '| `admin_audit` | `target` | subject of an admin action (can name an account) |']) assert.ok(page.includes(row), row);
  const flagged = Object.fromEntries(['phone', 'billing_address', 'session_id', 'error', 'last_error', 'detail', 'options', 'params', 'redirect_uris'].map((c) => [c, personal.reasonFor(c)]));
  assert.deepEqual(flagged, {
    phone: 'phone number',
    billing_address: 'postal address',
    session_id: 'links the row to a sign-in session',
    error: 'error or detail text that can repeat what a person typed',
    last_error: 'error or detail text that can repeat what a person typed',
    detail: 'error or detail text that can repeat what a person typed',
    options: 'structured data that can contain text a person typed',
    params: 'structured data that can contain text a person typed',
    redirect_uris: 'web address supplied by a connecting app',
  });
});

test('quoted names, quoted text and names in another case are read as SQLite reads them', () => {
  const tables = personal.schemaOf([
    { file: '0001_a.sql', sql: 'create table T (Email text);\nALTER TABLE t ADD COLUMN ip TEXT;\nCREATE TABLE "q" ("first name" TEXT, a TEXT DEFAULT "x,y(", email TEXT, note TEXT DEFAULT \'CREATE TABLE ghost (\', [last name] TEXT);\nCREATE TABLE main.m (email TEXT, Gone TEXT, was TEXT);' },
    { file: '0002_b.sql', sql: 'ALTER TABLE M DROP COLUMN gone;\nALTER TABLE "m" RENAME COLUMN WAS TO now;\nCREATE TABLE IF NOT EXISTS t (other TEXT);\nCREATE TABLE d (id TEXT);\nDROP TABLE IF EXISTS D;\nDROP TABLE IF EXISTS never_there;' },
  ]);
  assert.deepEqual([...tables].map(([name, t]) => [name, t.file, t.columns]), [
    ['T', '0001_a.sql', ['Email', 'ip']],
    ['q', '0001_a.sql', ['first name', 'a', 'email', 'note', 'last name']],
    ['m', '0001_a.sql', ['email', 'now']],
  ]);
});

test('a table statement the script cannot read stops it instead of being skipped', () => {
  for (const sql of [
    'CREATE VIRTUAL TABLE f USING fts5(body, email);',
    'CREATE TEMP TABLE x (email TEXT);',
    'CREATE TEMPORARY TABLE x (email TEXT);',
    'CREATE TABLE temp.x (email TEXT);',
    'CREATE TABLE a (id TEXT, email TEXT);\nCREATE TABLE b AS SELECT id, email FROM a;',
    'CREATE TABLE a (id TEXT);\nALTER TABLE a ALTER COLUMN id TYPE INTEGER;',
    'ALTER TABLE nowhere ADD COLUMN email TEXT;',
  ]) assert.throws(() => personal.schemaOf([{ file: '0001_a.sql', sql }]), /migrations\/0001_a\.sql: .*personal-data\.mjs/s, sql);
  // The same words inside a comment or a text value are not statements.
  assert.doesNotThrow(() => personal.schemaOf([{ file: '0001_a.sql', sql: "-- CREATE VIRTUAL TABLE f USING fts5(a);\nCREATE TABLE a (note TEXT DEFAULT 'CREATE TEMP TABLE x (y)');\nCREATE INDEX a_note ON a (note);" }]));
});

test('cookies set through the signed helper, cookieStore or a call over several lines are found', () => {
  const source = [
    'export async function a(c) { await setSignedCookie(c, "signed", v, secret, { maxAge: 99 }); }',
    'export function b() { cookieStore.set("plain", "1"); cookieStore.set({ name: "timed", value: "1", expires: Date.now() + DAY }); }',
    'export function d(c) {',
    '  setCookie(',
    '    c,',
    '    "spread_out", // the name',
    '    value,',
    '    { path: "/", maxAge: 60 },',
    '  );',
    '}',
  ].join('\n');
  const { cookies } = storage.inventory([{ path: 'worker/x.ts', source }]);
  assert.deepEqual(cookies.map((r) => [r.name, r.set, r.lifetime]), [
    ['plain', 'browser (cookieStore)', 'not stated in code (ends with the browser session unless set elsewhere)'],
    ['signed', 'server (Set-Cookie)', '99 seconds (max-age 99 seconds)'],
    ['spread_out', 'server (Set-Cookie)', '1 minutes (max-age 60 seconds)'],
    ['timed', 'browser (cookieStore)', 'set by expires: `Date.now() + DAY`'],
  ]);
});

test('a cookie lifetime is never called a browser session when the code may say otherwise', () => {
  const source = [
    'const opts = { maxAge: 31536000 };',
    'const cookieOptions = (c) => ({ httpOnly: true, maxAge: 600 });',
    'const maxAge = 120;',
    'export function a(c) { setCookie(c, "by_date", v, { expires: new Date(Date.now() + 1e12) }); }',
    'export function b(c) { setCookie(c, "by_constant", v, opts); }',
    'export function d(c) { setCookie(c, "by_arrow", v, cookieOptions(c)); }',
    'export function e(c, given) { setCookie(c, "by_caller", v, given); }',
    'export function f(c) { setCookie(c, "by_spread", v, { ...base, path: "/" }); }',
    'export function g(c) { setCookie(c, "by_shorthand", v, { maxAge }); }',
    'export function h(c) { setCookie(c, "plain", v, { path: "/" }); }',
    'export function i() { document.cookie = "by_text=1; expires=Fri, 31 Dec 9999 23:59:59 GMT"; }',
    'export function j(c) { setCookie(c, "twice", v, { maxAge: 31536000 }); setCookie(c, "twice", v, { maxAge: 60 }); setCookie(c, "twice", v, { maxAge: 60 }); }',
  ].join('\n');
  const { cookies } = storage.inventory([{ path: 'worker/x.ts', source }]);
  assert.deepEqual(cookies.map((r) => [r.name, r.lifetime]), [
    ['by_arrow', '10 minutes (max-age 600 seconds)'],
    ['by_caller', 'lifetime to be confirmed (options: `given`)'],
    ['by_constant', '365 days (max-age 31536000 seconds)'],
    ['by_date', 'set by expires: `new Date(Date.now() + 1e12)`'],
    ['by_shorthand', '2 minutes (max-age 120 seconds)'],
    ['by_spread', 'lifetime to be confirmed (options: `{ ...base, path: "/" }`)'],
    ['by_text', 'set by expires: `Fri, 31 Dec 9999 23:59:59 GMT`'],
    ['plain', 'not stated in code (ends with the browser session unless set elsewhere)'],
    ['twice', '1 minutes (max-age 60 seconds)'],
    ['twice', '365 days (max-age 31536000 seconds)'],
  ]);
});

test('storage keys written by indexing or by property are found; reads are not', () => {
  const source = [
    'const KEY = "by-constant";',
    'export function a() { localStorage["by-index"] = "1"; localStorage.byProperty = "x"; window.sessionStorage[KEY] ??= "1"; }',
    'export function b() { if (localStorage["only-read"] === "1" || localStorage.alsoRead == null) return sessionStorage.length; }',
  ].join('\n');
  const { storage: rows } = storage.inventory([{ path: 'client/src/x.ts', source }]);
  assert.deepEqual(rows.map((r) => [r.name, r.kind]), [['by-constant', 'sessionStorage'], ['by-index', 'localStorage'], ['byProperty', 'localStorage']]);
});

test('a key handed to a function that does the writing is listed for each call of that function', () => {
  const wrapper = [
    'const remember = useCallback((key: string, id: string) => {',
    '  if (!sessionStorage.getItem(key)) sessionStorage.setItem(key, id);',
    '}, []);',
    'export function keep(value: string, key = "kept:default") { localStorage.setItem(key, value); }',
    'export function a(id: string) { remember(`draft:${id}`, "1"); remember("draft:last", "2"); keep("v"); }',
  ].join('\n');
  const elsewhere = 'import { keep } from "./x";\nexport function b(n: string) { keep("v", `kept:${n}`); }';
  const unrelated = 'function keep(a, b) {}\nexport function c() { keep("v", "not-a-key"); }';
  const files = [{ path: 'client/src/x.ts', source: wrapper }, { path: 'client/src/y.ts', source: elsewhere }, { path: 'client/src/z.ts', source: unrelated }];
  assert.deepEqual(storage.inventory(files).storage.map((r) => [r.name, r.kind, r.where]), [
    ['draft:<id>', 'sessionStorage', 'client/src/x.ts'],
    ['draft:last', 'sessionStorage', 'client/src/x.ts'],
    ['kept:<n>', 'localStorage', 'client/src/x.ts'],
    ['kept:default', 'localStorage', 'client/src/x.ts'],
  ]);
  // Another call with a new key is a new row, so the committed page goes stale.
  const more = storage.inventory([{ path: 'client/src/x.ts', source: `${wrapper}\nexport function d() { remember("anything", "3"); }` }]).storage.map((r) => r.name);
  assert.ok(more.includes('anything'));
  // The key the issue's reviewer found missing by name.
  assert.ok(committed(storage.OUTPUT).includes('| `breakdown-draft:<id>` | sessionStorage | `client/src/components/new-scene/new-scene-sheet.tsx` |'));
});

test('a backslash before a pipe in a key does not split its table row', () => {
  const page = storage.render([{ path: 'client/src/a.ts', source: "localStorage.setItem('left\\|right', v);" }]);
  const row = page.split('\n').find((line) => line.includes('left'));
  // Take out escaped pairs, as a table reader does; what is left are the cell borders.
  assert.equal(row.replace(/\\[\s\S]/g, '').match(/\|/g).length, 6, row);
});
