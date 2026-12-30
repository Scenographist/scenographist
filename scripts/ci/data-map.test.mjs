/** #1371: policy/data-map.json covers everything the product stores, and says what the code really does. */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import test from 'node:test';
import { deleters, platform, sources, tables, userFolders } from './data-map.mjs';
import { hasTest } from './security-controls.test.mjs';
import { KEY_MODULE, ROOTS, read } from './tenant-writes.mjs';

const map = JSON.parse(read('policy/data-map.json'));
const names = (list) => list.map((entry) => entry.name).sort();
const add = (what) => `add ${what} to policy/data-map.json, or remove what is gone: see docs/data-map.md`;
const stored = tables(), source = sources();

test('every table has an entry that says what its rows go with and where they are deleted', () => {
  assert.deepEqual(names(map.tables), Object.keys(stored).sort(), add('each new table'));
  const deleted = deleters(source, new Set(Object.keys(stored)));
  for (const entry of map.tables) {
    assert.deepEqual(entry.goesWith, stored[entry.name], `${entry.name}: goesWith is not what the migrations say`);
    assert.deepEqual(entry.deletedIn, deleted[entry.name] ?? [], `${entry.name}: deletedIn is not what the Worker does`);
    assert.ok(entry.goesWith.length || entry.deletedIn.length || entry.note || !entry.readers.includes('owner'), `${entry.name}: nothing removes it, so say so in a note`);
  }
});

test('every storage folder has an entry', () => {
  const made = [...userFolders(source).map((folder) => `users/${folder}`), ...ROOTS.filter((root) => root !== 'users')].sort();
  assert.deepEqual(names(map.files), made, add('each new folder'));
  for (const entry of map.files) {
    assert.ok(entry.removedIn?.length || entry.note, `${entry.name}: name what removes it, or say that nothing does`);
    for (const file of entry.removedIn ?? []) assert.match(read(file), /\.delete\(/, `${entry.name}: ${file} deletes no file`);
  }
  assert.ok(source.some(([file]) => file === KEY_MODULE));
});

test('every Durable Object class and queue has an entry, in every environment', () => {
  const found = platform(read('wrangler.toml'));
  assert.deepEqual(names(map.objects), found.objects, add('each new Durable Object class'));
  assert.deepEqual(names(map.queues), found.queues, add('each new queue'));
  assert.ok(map.queues.filter((q) => q.name.endsWith('dlq')).every((q) => q.deleter && q.source), 'a dead-letter queue names what empties it');
});

test('every entry says what it holds and who reads it, and a period is the one in the code', () => {
  for (const entry of [...map.tables, ...map.files, ...map.objects, ...map.queues, ...map.logs]) {
    assert.ok(entry.holds?.length > 5 && entry.readers?.length, entry.name);
    if (!entry.limit) continue;
    const { file, constant, days, hours } = entry.limit, line = new RegExp(`const ${constant} = ([^;]+);`).exec(read(file));
    assert.ok(line, `${entry.name}: ${file} has no ${constant}`);
    // Days are written as a number of days, hours as a product of seconds.
    if (days) assert.equal(line[1], String(days), `${entry.name}: ${constant}`);
    else assert.equal(line[1].split('*').reduce((product, factor) => product * Number(factor), 1), hours * 3600, `${entry.name}: ${constant}`);
  }
  for (const log of map.logs) assert.ok(log.deleter && log.source, log.name);
});

test('every trust boundary names code and running tests, and no residual risk is approved without a named approval', () => {
  assert.deepEqual(map.boundaries.map((b) => b.id), ['another-user', 'reviewer-link', 'connected-assistant', 'hostile-file', 'compromised-node', 'third-party-provider', 'operator']);
  for (const b of map.boundaries) {
    assert.ok(b.who && b.risk && b.residualRisk && b.enforcedBy.length && b.tests.length, b.id);
    for (const file of b.enforcedBy) assert.ok(existsSync(new URL(`../../${file}`, import.meta.url)), `${b.id}: ${file} does not exist`);
    for (const { file, title } of b.tests) assert.ok(hasTest(read(file), title), `${b.id}: no running test "${title}" in ${file}`);
    assert.match(b.approval, /^(awaiting owner approval|approved by the owner, https:\/\/github\.com\/\S+)$/, b.id);
  }
});

test('control: the scans see a new table, folder, class and queue', () => {
  assert.deepEqual(deleters([['a.ts', '"DELETE FROM notes WHERE id=?"; "DELETE FROM entries"']], new Set(['notes'])), { notes: ['a.ts'] });
  assert.deepEqual(userFolders([['a.ts', '`${userRoot(u)}notes/${id}` `${userRoot(u)}projects/${p}/plans/${id}` `${userRoot(a.id)}${new Date().getTime()}/x` `${userRoot(u)}` `${userRoot(u)}projects/${p}/`']]), ['<date>', 'notes', 'projects/*/plans']);
  assert.deepEqual(platform('new_sqlite_classes = ["A", "B"]\nnew_classes = ["C"]\n[[queues.consumers]]\nqueue = "scenographist-preview-mail"\ndead_letter_queue = "scenographist-mail-dlq"'), { objects: ['A', 'B', 'C'], queues: ['mail', 'mail-dlq'] });
});
