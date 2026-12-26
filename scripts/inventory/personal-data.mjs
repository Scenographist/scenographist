// Which database columns can hold personal data? (LEG8)
//
// Reads migrations/*.sql in order, follows every CREATE, ALTER, RENAME and DROP
// to the tables that exist after the last migration, and flags columns by name:
// email, a person's name, network address, browser, sign-in secrets, text a
// person typed, and references to uploaded files. Writes
// docs/personal-data-inventory.md. scripts/ci/data-inventories.test.mjs fails
// when that file no longer matches the migrations.
//
// The flags come from column names only. A name the rules do not know is listed
// under "not flagged" for its table, so every column is on the page either way.
//
//   node scripts/inventory/personal-data.mjs          write the file
//   node scripts/inventory/personal-data.mjs --check  exit 1 when it is stale
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const OUTPUT = 'docs/personal-data-inventory.md';
export const RETENTION = 'retention to be decided';

const NAME = String.raw`["'\x60\[]?(\w+)["'\x60\]]?`;
const STATEMENT = new RegExp(
  [
    String.raw`\bCREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?${NAME}\s*\(`,
    String.raw`\bALTER\s+TABLE\s+${NAME}\s+ADD\s+(?:COLUMN\s+)?${NAME}`,
    String.raw`\bALTER\s+TABLE\s+${NAME}\s+RENAME\s+TO\s+${NAME}`,
    String.raw`\bALTER\s+TABLE\s+${NAME}\s+RENAME\s+(?:COLUMN\s+)?${NAME}\s+TO\s+${NAME}`,
    String.raw`\bALTER\s+TABLE\s+${NAME}\s+DROP\s+(?:COLUMN\s+)?${NAME}`,
    String.raw`\bDROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?${NAME}`,
  ].join('|'),
  'gi',
);
const NOT_A_COLUMN = /^(?:PRIMARY\s+KEY|FOREIGN\s+KEY|UNIQUE|CHECK|CONSTRAINT)\b/i;

/** SQL without its comments. Quoted text is kept as written. */
export function stripComments(sql) {
  return String(sql).replace(/'(?:[^']|'')*'|--[^\n]*|\/\*[\s\S]*?\*\//g, (m) => (m[0] === "'" ? m : ''));
}

/** The text between the bracket at `open` and the one that closes it. */
function bracketed(sql, open) {
  let depth = 0;
  for (let i = open; i < sql.length; i++) {
    if (sql[i] === "'") i = sql.indexOf("'", i + 1) === -1 ? sql.length : sql.indexOf("'", i + 1);
    else if (sql[i] === '(') depth++;
    else if (sql[i] === ')' && --depth === 0) return sql.slice(open + 1, i);
  }
  return sql.slice(open + 1);
}

/** The parts of a column list, split at the commas outside brackets and quotes. */
function parts(body) {
  const out = [];
  let depth = 0, start = 0;
  for (let i = 0; i < body.length; i++) {
    if (body[i] === "'") i = body.indexOf("'", i + 1) === -1 ? body.length : body.indexOf("'", i + 1);
    else if (body[i] === '(') depth++;
    else if (body[i] === ')') depth--;
    else if (body[i] === ',' && depth === 0) { out.push(body.slice(start, i)); start = i + 1; }
  }
  out.push(body.slice(start));
  return out.map((p) => p.trim()).filter(Boolean);
}

/** The column names a CREATE TABLE body declares. Table-level keys and checks are not columns. */
export function columnsOf(body) {
  return parts(body).filter((p) => !NOT_A_COLUMN.test(p)).map((p) => new RegExp(`^${NAME}`).exec(p)?.[1]).filter(Boolean);
}

/**
 * The tables left after every migration ran, in the order given.
 * `migrations` is [{ file, sql }]; the result maps table name to { file, columns }.
 */
export function schemaOf(migrations) {
  const tables = new Map();
  for (const { file, sql: raw } of migrations) {
    const sql = stripComments(raw);
    for (const m of sql.matchAll(STATEMENT)) {
      const [, created, addTo, added, from, to, inTable, oldName, newName, dropFrom, dropped, gone] = m;
      if (created) tables.set(created, { file, columns: columnsOf(bracketed(sql, m.index + m[0].length - 1)) });
      else if (addTo) tables.get(addTo)?.columns.push(added);
      else if (from) { const t = tables.get(from); if (t) { tables.delete(from); tables.set(to, t); } }
      else if (inTable) { const t = tables.get(inTable); if (t) t.columns = t.columns.map((c) => (c === oldName ? newName : c)); }
      else if (dropFrom) { const t = tables.get(dropFrom); if (t) t.columns = t.columns.filter((c) => c !== dropped); }
      else if (gone) tables.delete(gone);
    }
  }
  return tables;
}

/**
 * Why a column name suggests personal data. The first rule that matches wins.
 * These are name patterns, not a reading of what the code stores.
 */
export const RULES = [
  [/email/, 'email address'],
  [/^(?:first|last|full|display|author|reviewer|user)_?name$/, "a person's name"],
  [/(?:^|_)ip(?:_|$)|ip_address|remote_addr/, 'network address'],
  [/user_agent|(?:^|_)ua(?:_|$)|browser|device/, 'browser or device details'],
  [/country|city|region|locale|timezone/, 'location or locale'],
  [/password|secret|verifier|(?:^|_)token(?:_hash)?$|_hash$|(?:^|_)code(?:_|$)/, 'sign-in secret or token (or its hash)'],
  [/^(?:google|twitter|github|apple)_(?:id|sub)$|auth_subject|stripe_customer|customer_id|subscription_id/, 'account identifier at an outside service'],
  [/profile_image|avatar/, 'profile picture reference'],
  [/r2_(?:key|prefix)|(?:thumbnail|reference|output|object|storage|file)_keys?$|^(?:path|filename|file_name|attachments?|uploads?)$/, 'reference to a stored or uploaded file'],
  [/^(?:body|notes?|message|last_message|content|text|comment|instructions?|prompt|brief|description|title|name|label|reason|summary|feedback|caption|goal)$|_(?:notes?|message|prompt|brief|description|reason|text|comment|title|label|name)$/, 'free text typed by a person'],
  [/_json$|^(?:design_intent|spatial_constraints|creation_request|request|proposal|graph|snapshot|entry|rows|calls|tags|outputs)$/, 'structured data that can contain text a person typed'],
  [/^(?:user_id|owner_id|actor_id|account_id|assignee|actor)$|_user_id$|_by$/, 'links the row to an account or names a person'],
];

/** The reason a column is flagged, or null. */
export function reasonFor(column) {
  const name = column.toLowerCase();
  return RULES.find(([pattern]) => pattern.test(name))?.[1] ?? null;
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
    const hits = columns.map((c) => [c, reasonFor(c)]).filter(([, why]) => why);
    for (const [column, why] of hits) flagged.push(`| \`${table}\` | \`${column}\` | ${why} | ${RETENTION} |`);
    const plain = columns.filter((c) => !reasonFor(c));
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
    '- A column is flagged by its name alone (the rules are in the script). Nobody has checked what the code writes to it.',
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
