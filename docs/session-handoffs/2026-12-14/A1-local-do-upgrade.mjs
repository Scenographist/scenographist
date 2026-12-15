import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';

const wrangler = resolve('node_modules/wrangler/bin/wrangler.js');
const dir = await mkdtemp(join(tmpdir(), 'a1-do-upgrade-'));
const socket = createServer();
socket.listen(0, '127.0.0.1');
await once(socket, 'listening');
const { port } = socket.address();
await new Promise((resolve) => socket.close(resolve));
const url = 'http://127.0.0.1:' + port;
const conf = join(dir, 'wrangler.toml');
const state = join(dir, 'state');
const base = `name = "a1-upgrade-fixture"
main = "fixture.mjs"
compatibility_date = "2024-12-01"
[[durable_objects.bindings]]
name = "JOB"
class_name = "GenerationJob"
[[durable_objects.bindings]]
name = "SCENE"
class_name = "SceneGraph"
[[migrations]]
tag = "v1"
new_sqlite_classes = ["GenerationJob"]
[[migrations]]
tag = "v2"
new_sqlite_classes = ["SceneGraph"]
`;
const append = `[[durable_objects.bindings]]
name = "EXTRA"
class_name = "UpgradeProbe"
[[migrations]]
tag = "v3-a1-fixture"
new_sqlite_classes = ["UpgradeProbe"]
`;
await writeFile(join(dir, 'fixture.mjs'), `
class Stored {
  constructor(ctx) { this.ctx = ctx; }
  async fetch(req) {
    const sql = this.ctx.storage.sql;
    sql.exec('create table if not exists records (id text primary key, revision integer not null)');
    if (req.method === 'POST') {
      const {id, revision} = await req.json();
      sql.exec('insert into records values (?, ?)', id, revision);
    }
    return Response.json(sql.exec('select * from records order by id').toArray());
  }
}
export class GenerationJob extends Stored {}
export class SceneGraph extends Stored {}
export class UpgradeProbe extends Stored {}
export default {
  fetch(req, env) {
    const binding = new URL(req.url).pathname.slice(1);
    if (binding === 'ready') return new Response('ready');
    const objects = env[binding];
    return objects.get(objects.idFromName('a1-fixture')).fetch(req);
  }
};`);
let child;
async function stop() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const completed = once(child, 'exit');
  child.kill('SIGTERM');
  await completed;
}
async function start(contents) {
  await writeFile(conf, contents);
  child = spawn(process.execPath, [wrangler, 'dev', '--local', '--config', conf, '--persist-to', state, '--ip', '127.0.0.1', '--port', String(port), '--inspector-port', '0'], {
    cwd: dir, env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false', WRANGLER_LOG_PATH: join(dir, 'logs') }, stdio: 'inherit',
  });
  for (let tries = 0; tries < 80 && child.exitCode === null; tries++) {
    const response = await fetch(url + '/ready').catch(() => null);
    if (response?.ok && await response.text() === 'ready') return;
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error('Local worker failed to start');
}
async function read(binding, row) {
  const result = await fetch(url + '/' + binding, row ? { method: 'POST', body: JSON.stringify(row) } : {});
  assert.equal(result.status, 200);
  return result.json();
}
const fixture = { JOB: {id: 'job', revision: 2}, SCENE: {id: 'scene', revision: 7} };
try {
  await start(base);
  for (const [binding, row] of Object.entries(fixture)) assert.deepEqual(await read(binding, row), [row]);
  await stop();
  await start(base + append);
  for (const [binding, row] of Object.entries(fixture)) assert.deepEqual(await read(binding), [row]);
  assert.deepEqual(await read('EXTRA'), []);
  console.log('PASS: v1/v2 exact state after restart with v3 appended; v3 empty');
} finally {
  await stop();
  await rm(dir, { recursive: true, force: true });
}
