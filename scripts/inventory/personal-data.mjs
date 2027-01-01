// Which database columns can hold personal data? (LEG8)
//
// Reads migrations/*.sql in order, follows every CREATE, ALTER, RENAME and DROP
// to the tables that exist after the last migration, and flags columns by name:
// email, a person's name, network address, browser, sign-in secrets, text a
// person typed, and references to uploaded files. Writes
// docs/personal-data-inventory.md. scripts/ci/data-inventories.test.mjs fails
// when that file no longer matches the migrations.
//
// The flags come from column names, plus a short list of table.column pairs
// (KNOWN below) whose name does not say what the code stores there. A name the
// rules do not know is listed under "not flagged" for its table, so every
// column is on the page either way. A table statement the script cannot read
// stops it with an error instead of being skipped.
//
//   node scripts/inventory/personal-data.mjs          write the file
//   node scripts/inventory/personal-data.mjs --check  exit 1 when it is stale
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const OUTPUT = 'docs/personal-data-inventory.md';
export const RETENTION = 'retention to be decided';

// A name as SQL lets it be written: bare, or in "double quotes", `backticks` or [brackets].
const ID = String.raw`(?:"(?:[^"]|"")+"|\x60[^\x60]+\x60|\[[^\]]+\]|\w+)`;
const table = (group) => String.raw`(?:["\x60\[]?main["\x60\]]?\s*\.\s*)?(?<${group}>${ID})`;
const column = (group) => `(?<${group}>${ID})`;
const STATEMENT = new RegExp(
  [
    String.raw`\bCREATE\s+TABLE\s+(?<ifNew>IF\s+NOT\s+EXISTS\s+)?${table('created')}\s*\(`,
    String.raw`\bALTER\s+TABLE\s+${table('addTo')}\s+ADD\s+(?:COLUMN\s+)?${column('added')}`,
    String.raw`\bALTER\s+TABLE\s+${table('from')}\s+RENAME\s+TO\s+${column('to')}`,
    String.raw`\bALTER\s+TABLE\s+${table('inTable')}\s+RENAME\s+(?:COLUMN\s+)?${column('oldName')}\s+TO\s+${column('newName')}`,
    String.raw`\bALTER\s+TABLE\s+${table('dropFrom')}\s+DROP\s+(?:COLUMN\s+)?${column('dropped')}`,
    String.raw`\bDROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?${table('gone')}`,
  ].join('|'),
  'gi',
);
// Every statement that makes, changes or removes a table, whatever its form. One the pattern above did not read stops the script.
const ANY_TABLE_STATEMENT = /\b(?:CREATE\s+(?:\w+\s+){0,2}?TABLE|ALTER\s+TABLE|DROP\s+TABLE)\b/gi;
const NOT_A_COLUMN = /^(?:PRIMARY\s+KEY|FOREIGN\s+KEY|UNIQUE|CHECK|CONSTRAINT)\b/i;

/** SQL without its comments. Quoted text is kept as written. */
export function stripComments(sql) {
  return String(sql).replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"|--[^\n]*|\/\*[\s\S]*?\*\//g, (m) => (m[0] === "'" || m[0] === '"' ? m : ''));
}

/** The same SQL with the inside of every 'text value' blanked, so that words and brackets in it are not read as SQL. Lengths stay the same. */
function blankText(sql) {
  return sql.replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"/g, (m) => (m[0] === "'" ? `'${' '.repeat(m.length - 2)}'` : m));
}

/** A name without its quotes. */
function bare(name) {
  if (name[0] === '"') return name.slice(1, -1).replace(/""/g, '"');
  return name[0] === '`' || name[0] === '[' ? name.slice(1, -1) : name;
}

/** Where the quoted name or text that opens at `i` closes, or `i` when nothing quoted opens there. */
function quoteEnd(sql, i) {
  const close = { '"': '"', '`': '`', '[': ']', "'": "'" }[sql[i]];
  if (!close) return i;
  for (let j = i + 1; j < sql.length; j++) {
    if (sql[j] !== close) continue;
    if (close !== ']' && sql[j + 1] === close) j++;
    else return j;
  }
  return sql.length;
}

/** The text between the bracket at `open` and the one that closes it. */
function bracketed(sql, open) {
  let depth = 0;
  for (let i = open; i < sql.length; i++) {
    if (sql[i] === '(') depth++;
    else if (sql[i] === ')') { if (--depth === 0) return sql.slice(open + 1, i); }
    else i = quoteEnd(sql, i);
  }
  return sql.slice(open + 1);
}

/** The parts of a column list, split at the commas outside brackets and quotes. */
function parts(body) {
  const out = [];
  let depth = 0, start = 0;
  for (let i = 0; i < body.length; i++) {
    if (body[i] === '(') depth++;
    else if (body[i] === ')') depth--;
    else if (body[i] === ',' && depth === 0) { out.push(body.slice(start, i)); start = i + 1; }
    else i = quoteEnd(body, i);
  }
  out.push(body.slice(start));
  return out.map((p) => p.trim()).filter(Boolean);
}

/** The column names a CREATE TABLE body declares. Table-level keys and checks are not columns. */
export function columnsOf(body) {
  return parts(body).filter((p) => !NOT_A_COLUMN.test(p)).map((p) => new RegExp(`^${ID}`).exec(p)?.[0]).filter(Boolean).map(bare);
}

/**
 * The tables left after every migration ran, in the order given.
 * `migrations` is [{ file, sql }]; the result maps table name to { file, columns }.
 *
 * Names are matched the way SQLite matches them, without regard to case.
 * A table statement in a form this does not read (a virtual or temporary
 * table, CREATE TABLE ... AS SELECT, another kind of ALTER) throws, so that a
 * table cannot be left off the page without anyone noticing.
 */
export function schemaOf(migrations) {
  const tables = new Map();
  const same = (a, b) => a.toLowerCase() === b.toLowerCase();
  const keyOf = (name) => [...tables.keys()].find((k) => same(k, name));
  for (const { file, sql: raw } of migrations) {
    const sql = blankText(stripComments(raw));
    const refuse = (at, why) => {
      throw new Error(`migrations/${file}: ${why}: "${sql.slice(at, at + 80).split('\n')[0].trim()}". Teach scripts/inventory/personal-data.mjs this form, then run it again.`);
    };
    const known = (name, at) => keyOf(name) ?? refuse(at, 'this changes a table no earlier statement created');
    const read = new Set();
    for (const m of sql.matchAll(STATEMENT)) {
      read.add(m.index);
      const g = Object.fromEntries(Object.entries(m.groups).map(([k, v]) => [k, v === undefined ? v : bare(v)]));
      if (g.created !== undefined) {
        if (g.ifNew && keyOf(g.created)) continue;
        tables.set(g.created, { file, columns: columnsOf(bracketed(sql, m.index + m[0].length - 1)) });
      } else if (g.addTo !== undefined) tables.get(known(g.addTo, m.index)).columns.push(g.added);
      else if (g.from !== undefined) { const key = known(g.from, m.index), t = tables.get(key); tables.delete(key); tables.set(g.to, t); }
      else if (g.inTable !== undefined) { const t = tables.get(known(g.inTable, m.index)); t.columns = t.columns.map((c) => (same(c, g.oldName) ? g.newName : c)); }
      else if (g.dropFrom !== undefined) { const t = tables.get(known(g.dropFrom, m.index)); t.columns = t.columns.filter((c) => !same(c, g.dropped)); }
      else if (g.gone !== undefined) tables.delete(keyOf(g.gone));
    }
    for (const m of sql.matchAll(ANY_TABLE_STATEMENT)) if (!read.has(m.index)) refuse(m.index, 'a table statement in a form this script does not read');
  }
  return tables;
}

/**
 * Why a column name suggests personal data. The first rule that matches wins.
 * These are name patterns, not a reading of what the code stores.
 */
const SECRET = 'sign-in secret or token (or its hash)';
export const RULES = [
  [/email/, 'email address'],
  [/^(?:first|last|full|display|author|reviewer|user)_?name$/, "a person's name"],
  [/(?:^|_)ip(?:_|$)|ip_address|remote_addr/, 'network address'],
  [/user_agent|(?:^|_)ua(?:_|$)|browser|device/, 'browser or device details'],
  [/country|city|region|locale|timezone/, 'location or locale'],
  [/(?:^|_)(?:phone|mobile)(?:_number)?$/, 'phone number'],
  [/(?:^|_)address(?:_line\d*)?$|^(?:street|postcode|postal_code|zip)$/, 'postal address'],
  [/password|secret|verifier|(?:^|_)token(?:_hash)?$|_hash$|(?:^|_)code(?:_|$)/, SECRET],
  [/(?:^|_)session_id$/, 'links the row to a sign-in session'],
  [/^(?:google|twitter|github|apple)_(?:id|sub)$|auth_subject|stripe_customer|customer_id|subscription_id/, 'account identifier at an outside service'],
  [/profile_image|avatar/, 'profile picture reference'],
  [/r2_(?:key|prefix)|(?:thumbnail|reference|output|object|storage|file)_keys?$|^(?:path|filename|file_name|attachments?|uploads?)$/, 'reference to a stored or uploaded file'],
  [/^(?:body|notes?|message|last_message|content|text|comment|instructions?|prompt|brief|description|title|name|label|reason|summary|feedback|caption|goal)$|_(?:notes?|message|prompt|brief|description|reason|text|comment|title|label|name)$/, 'free text typed by a person'],
  [/_json$|^(?:design_intent|spatial_constraints|creation_request|request|proposal|graph|snapshot|entry|rows|calls|tags|outputs)$/, 'structured data that can contain text a person typed'],
  [/^(?:user_id|owner_id|actor_id|account_id|assignee|actor)$|_user_id$|_by$/, 'links the row to an account or names a person'],
  [/^(?:options|params)$/, 'structured data that can contain text a person typed'],
  [/(?:^|_)error$|^detail$/, 'error or detail text that can repeat what a person typed'],
  [/^redirect_uris?$/, 'web address supplied by a connecting app'],
];

/**
 * Columns whose name does not say what the code stores in them, as
 * table.column. Each was checked against the code that writes it.
 */
export const KNOWN = {
  // A private conversation (docs/sessions.md), not a sign-in.
  'generation_jobs.session_id': 'links the row to a work session',
  'scene_commands.session_id': 'links the row to a work session',
  // worker/auth/session.ts stores the hash of the session cookie's token as the row id.
  'sessions.id': SECRET,
  // worker/services/password-recovery.ts stores the hash of the recovery link's token as the row id.
  'password_resets.id': SECRET,
  // worker/services/admin/audit.ts: who or what an admin action was about.
  'admin_audit.target': 'subject of an admin action (can name an account)',
};

/** The reason a column is flagged, or null. With a table, the checked list above comes first. */
export function reasonFor(column, table = '') {
  const name = column.toLowerCase();
  return KNOWN[`${table.toLowerCase()}.${name}`] ?? RULES.find(([pattern]) => pattern.test(name))?.[1] ?? null;
}

/** The migrations of the repository at root, oldest first. */
export function readMigrations(root) {
  const dir = new URL('migrations/', root);
  return readdirSync(dir).filter((f) => f.endsWith('.sql')).sort().map((file) => ({ file, sql: readFileSync(new URL(file, dir), 'utf8') }));
}

/** The inventory page for these migrations. */
export function render(migrations) {
  const tables = [...schemaOf(migrations)].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const flagged = [];
  const rest = [];
  for (const [table, { file, columns }] of tables) {
    const hits = columns.map((c) => [c, reasonFor(c, table)]).filter(([, why]) => why);
    for (const [column, why] of hits) flagged.push(`| \`${table}\` | \`${column}\` | ${why} | ${RETENTION} |`);
    const plain = columns.filter((c) => !reasonFor(c, table));
    rest.push(`| \`${table}\` | \`migrations/${file}\` | ${hits.length} | ${plain.map((c) => `\`${c}\``).join(', ') || 'none'} |`);
  }
  return [
    '# Personal data inventory (database)',
    '',
    'Generated by `node scripts/inventory/personal-data.mjs` from `migrations/*.sql`. Do not edit by hand:',
    '`scripts/ci/data-inventories.test.mjs` fails when this file and the migrations disagree.',
    '',
    'This is an engineering list for legal review, not a policy. What it covers and what it does not:',
    '',
    '- It lists the D1 database tables that exist after the last migration.',
    '- A column is flagged by its name (the rules are in the script). Nobody has checked what the code writes to it, except for the few columns the script lists by table because their name hides what they hold (a row id that is the hash of a sign-in token, for example).',
    '- Columns the rules do not recognise are in the second table. Some hold structured data (JSON) that may contain text a person typed; each needs a human look.',
    '- Files in object storage, logs, analytics and data held by outside services are not in this file.',
    '- No retention period has been set for any column.',
    '',
    `## Columns that can hold personal data (${flagged.length})`,
    '',
    '| Table | Column | Why it is personal | Retention |',
    '| --- | --- | --- | --- |',
    ...flagged,
    '',
    `## Every table (${tables.length})`,
    '',
    '| Table | Created in | Flagged columns | Columns not flagged |',
    '| --- | --- | --- | --- |',
    ...rest,
    '',
  ].join('\n');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = new URL('../../', import.meta.url);
  const page = render(readMigrations(root));
  if (process.argv.includes('--check')) {
    if (readFileSync(new URL(OUTPUT, root), 'utf8') !== page) {
      console.error(`${OUTPUT} is stale. Run: node scripts/inventory/personal-data.mjs`);
      process.exit(1);
    }
  } else {
    writeFileSync(new URL(OUTPUT, root), page);
    console.log(`wrote ${OUTPUT}`);
  }
}
