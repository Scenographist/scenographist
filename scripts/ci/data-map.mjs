/** #1371: what the code stores, read from the migrations, wrangler.toml and the Worker's source, to compare with policy/data-map.json. */
import { readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { read, workerFiles } from './tenant-writes.mjs';

/** Every table, and the tables whose deletion takes its rows along. */
export function tables() {
  const db = new DatabaseSync(':memory:');
  for (const file of readdirSync(new URL('../../migrations/', import.meta.url)).filter((f) => f.endsWith('.sql')).sort()) db.exec(read(`migrations/${file}`));
  const names = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((t) => t.name);
  const found = Object.fromEntries(names.map((name) => [name, db.prepare('SELECT DISTINCT "table" AS parent FROM pragma_foreign_key_list(?) WHERE on_delete = \'CASCADE\' ORDER BY 1').all(name).map((k) => k.parent).filter((p) => p !== name)]));
  db.close();
  return found;
}

/** Tables the Worker deletes rows of, with the files that do it. Durable Object tables are not in `known`. */
export function deleters(sources, known) {
  const found = {};
  for (const [file, source] of sources)
    for (const [, table] of source.matchAll(/DELETE FROM (\w+)/g)) if (known.has(table)) (found[table] ??= new Set()).add(file);
  return Object.fromEntries(Object.entries(found).map(([table, files]) => [table, [...files].sort()]));
}

// Folders under a user's own files, such as models, or projects/*/files.
export function userFolders(sources) {
  const found = new Set();
  for (const [, source] of sources)
    for (const [, rest] of source.matchAll(/\$\{userRoot\([^)]*\)\}([^`]*)/g)) {
      if (rest.startsWith('${new Date()')) found.add('<date>');
      else if (rest.startsWith('projects/')) {
        // The whole project folder is the parent of those below, not one more.
        const folder = /^projects\/\$\{[^}]*\}\/([\w.-]+)/.exec(rest);
        if (folder) found.add(`projects/*/${folder[1]}`);
      }
      else if (/^[a-z]/.test(rest)) found.add(rest.split('/')[0]);
      else if (rest) found.add(rest);
    }
  return [...found].sort();
}

/** Durable Object classes and queues of the default environment; the named ones repeat them under other names. */
export function platform(toml) {
  const values = (pattern) => [...toml.matchAll(pattern)].flatMap((m) => [...m[1].matchAll(/"([^"]+)"/g)].map((v) => v[1]));
  const queues = values(/^(?:queue|dead_letter_queue)\s*=\s*("[^"]+")/gm).map((q) => q.replace(/^scenographist-(?:preview-|production-)?/, ''));
  return { objects: [...new Set(values(/^new_(?:sqlite_)?classes\s*=\s*\[([^\]]*)\]/gm))].sort(), queues: [...new Set(queues)].sort() };
}

export const sources = () => workerFiles().map((file) => [file, read(file)]);
