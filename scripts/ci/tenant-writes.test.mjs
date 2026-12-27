/** #1372: every storage key is built in one place, and every change to a user's record names the user. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { KEY_MODULE, ROOTS, rawKeys, read, tenantTables, unownedWrites, workerFiles } from './tenant-writes.mjs';

const { writes: allowed } = JSON.parse(read('policy/unowned-writes.json'));
const files = workerFiles();

test('no storage key is written by hand', () => {
  const found = files.filter((file) => file !== KEY_MODULE).flatMap((file) => rawKeys(read(file)).map((key) => `${file}: ${key}`));
  assert.deepEqual(found, [], `build it with ${KEY_MODULE}`);
});

test('every prefix the scan knows is one the key module makes, and the reverse', () => {
  const made = [...read(KEY_MODULE).matchAll(/["'`]([a-z][a-z-]*)\//g)].map((m) => m[1]);
  assert.deepEqual([...new Set(made)].sort(), [...ROOTS].sort());
});

test('an update or delete that does not name the user is listed with its reason, and nothing else is', () => {
  const tables = tenantTables();
  assert.ok(tables.has('generation_jobs') && tables.has('scenes'));
  const found = files.flatMap((file) => unownedWrites(read(file), tables).map((sql) => `${file}: ${sql}`)).sort();
  const listed = allowed.flatMap(({ file, statements, why }) => {
    assert.ok(why?.length > 20, `${file}: say why it is safe`);
    return statements.map((sql) => `${file}: ${sql}`);
  }).sort();
  assert.deepEqual(found, listed, 'add "AND user_id = ?", or list it in policy/unowned-writes.json with the reason');
  assert.ok(!listed.some((s) => /UPDATE generation_jobs/.test(s)), 'a job row is always changed with its owner');
});

test('control: the statement scan', () => {
  const scan = (source) => unownedWrites(source, new Set(['takes']));
  assert.equal(scan('db.prepare("UPDATE takes SET name = ? WHERE id = ?")').length, 1);
  assert.equal(scan('db.prepare(`\n  DELETE FROM takes\n  WHERE id = ?`)').length, 1);
  assert.equal(scan('db.prepare("UPDATE takes SET user_id = ? WHERE id = ?")').length, 1);
  assert.equal(scan('db.prepare("UPDATE takes SET x = 1 WHERE id = ? RETURNING user_id")').length, 1);
  assert.equal(scan('db.prepare("DELETE FROM takes")').length, 1);
  assert.equal(scan('db.prepare("UPDATE takes SET name = ? WHERE id = ? AND " + "status = 1")').length, 1);
  assert.equal(scan('db.prepare("UPDATE takes SET name = ? WHERE id = ? AND " + "user_id = ?")').length, 0);
  assert.equal(scan('db.prepare("UPDATE takes SET name = ? WHERE id = ? AND user_id = ?")').length, 0);
  assert.equal(scan('app.get("/api/x/*", h);\ndb.prepare("DELETE FROM takes"); /* end */').length, 1);
  assert.equal(scan('db.prepare("UPDATE prices SET x = 1"); // "UPDATE takes SET x = 1"').length, 0);
});

test('control: the key scan', () => {
  for (const bad of [
    'await env.BUCKET.put(`users/${userId}/x`, body)', 'const own = "users/" + userId;', 'c.env.BUCKET.put("logo.png", body)',
    'env.BUCKET.put(`uploads/${id}`, body)', 'const key = `uploads/${id}`;\nawait env.BUCKET!.put(key, body)',
    'const keyOf = (id: string) => `uploads/${id}`;\nawait bucket.delete(keyOf(id))',
    'function keyOf(id: string) { return `uploads/${id}`; }\nbucket.createMultipartUpload(keyOf(id))',
    'env.BUCKET.list({ prefix: "uploads/" })', 'const prefix = `uploads/${id}/`;\nenv.BUCKET.list({ prefix, cursor })', 'env.BUCKET.delete(["a", "b"])',
  ]) assert.notDeepEqual(rawKeys(bad), [], bad);
  for (const good of [
    'await env.BUCKET.put(`${userRoot(userId)}x`, body)', 'const key = `${userRoot(id)}x`;\nenv.BUCKET.put(key, body)', 'env.BUCKET.put(file.r2_key, body)',
    'env.BUCKET.list({ limit: 1 })', 'env.BUCKET.delete(page.objects.map((o) => o.key))', 'app.get("/api/users/:id", h) // `users/${id}/`', 'const path = "/api/users/me"',
  ]) assert.deepEqual(rawKeys(good), [], good);
});
