/**
 * #1372: two scans of the Worker's source for writes that could cross accounts.
 * Plain text, no packages: the job that runs this installs none.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const root = new URL('../../', import.meta.url);
export const read = (file) => readFileSync(new URL(file, root), 'utf8');
export const workerFiles = () => execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '--', 'worker'], { cwd: root, encoding: 'utf8' })
  .split('\n').filter((file) => /\.ts$/.test(file) && !file.startsWith('worker/test/'));
// Not the "/*" that ends a route such as "/api/assets/*".
const uncommented = (source) => source.replace(/(^|[\s(){}[\],;])\/\*[\s\S]*?\*\//g, '$1').replace(/(^|\s)\/\/.*$/gm, '$1');

/** Every table whose rows carry their user. */
export function tenantTables() {
  const db = new DatabaseSync(':memory:');
  for (const file of readdirSync(new URL('migrations/', root)).filter((f) => f.endsWith('.sql')).sort()) db.exec(read(`migrations/${file}`));
  const tables = db.prepare("SELECT m.name FROM sqlite_master m JOIN pragma_table_info(m.name) c WHERE m.type = 'table' AND c.name = 'user_id'").all();
  db.close();
  return new Set(tables.map((t) => t.name));
}

/** UPDATE and DELETE statements on `tables` whose WHERE does not compare user_id. */
export function unownedWrites(source, tables) {
  const found = [], start = /(["'`])\s*(?:WITH\b[^"'`]*?\)\s*)?(?:UPDATE(?:\s+OR\s+\w+)?|DELETE\s+FROM)\s+(\w+)/gi;
  for (const match of uncommented(source).matchAll(start)) {
    const [, quote, table] = match, code = match.input;
    if (!tables.has(table)) continue;
    // A statement may go on in the next string: "…" + "…".
    let at = match.index + 1, sql = '';
    for (;;) {
      const end = code.indexOf(quote, at);
      sql += code.slice(at, end);
      const more = /^\s*\+\s*(?=["'`])/.exec(code.slice(end + 1));
      if (!more || code[end + 1 + more[0].length] !== quote) break;
      at = end + 1 + more[0].length + 1;
    }
    sql = sql.replace(/\s+/g, ' ').trim();
    const where = /\bWHERE\b(.*)$/i.exec(sql)?.[1].replace(/\bRETURNING\b.*$/i, '') ?? '';
    if (!/\buser_id\s*(=|IN\b)/i.test(where)) found.push(sql);
  }
  return found;
}

/** The start of every storage key, all built in worker/lib/storage-keys.ts. */
export const KEY_MODULE = 'worker/lib/storage-keys.ts';
export const ROOTS = ['users', 'project-estimates', 'billing-checkouts', 'quarantine', 'fleet-fixture'];
const RAW = /^(?:"[^"]|'[^']|`(?!\$\{|`))/;

/**
 * Storage keys written by hand: a known prefix anywhere, or a bucket write,
 * delete or list whose key is text, directly or through a name in this file.
 */
export function rawKeys(source) {
  const code = uncommented(source), found = [];
  for (const m of code.matchAll(new RegExp(`["'\`](?:${ROOTS.join('|')})/[^"'\`]*`, 'g'))) found.push(m[0].slice(1));
  const calls = /[\w$.!?]*bucket[!?]?\s*\.\s*(put|delete|list|createMultipartUpload)\s*(?:<[^>]*>)?\(\s*/gi;
  for (const call of code.matchAll(calls)) {
    let key = code.slice(call.index + call[0].length);
    if (call[1] === 'list') {
      const prefix = /^\{[^}]*?\bprefix\b\s*(:\s*)?/.exec(key);
      if (!prefix) continue;
      key = prefix[1] ? key.slice(prefix[0].length) : 'prefix';
    }
    if (key.startsWith('[')) key = key.slice(1).trimStart();
    const name = /^(?:await\s+)?([A-Za-z_$][\w$]*)/.exec(key)?.[1];
    const values = [key];
    if (name) {
      const literal = name.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
      for (const d of code.matchAll(new RegExp(`\\b(?:const|let)\\s+${literal}\\b[^=;]*=\\s*(?:(?:async\\s*)?\\([^)]*\\)[^=]*=>\\s*)?`, 'g'))) values.push(code.slice(d.index + d[0].length));
      const body = new RegExp(`function\\s+${literal}\\b[\\s\\S]*?\\breturn\\s+`).exec(code);
      if (body) values.push(code.slice(body.index + body[0].length));
    }
    const raw = values.find((v) => RAW.test(v));
    if (raw) found.push(raw.slice(0, 60).split('\n')[0]);
  }
  return found;
}
