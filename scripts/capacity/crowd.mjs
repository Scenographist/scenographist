#!/usr/bin/env node
// Many people at once, against a disposable local Worker (#1327).
//   node scripts/capacity/crowd.mjs [--people 8] [--reviewers 3] [--seconds 20] [--out <file.json>]
// Each person signs up, opens a scene live in two tabs, edits it once a second,
// exports it and asks for generation; reviewers open the scene by its link.
// It exits 1 when an accepted edit is lost or doubled, a tab misses one, or
// the server fails. Times are recorded and never judged: this is one machine
// with synthetic data, not Cloudflare. It cannot be pointed at another host.
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { cpus } from 'node:os';
import { resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { WebSocket } from 'undici';

const root = resolve(import.meta.dirname, '../..');
const args = process.argv.slice(2), option = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const whole = (name, fallback, max) => {
  const n = Number(option(name, fallback));
  if (!Number.isInteger(n) || n < 1 || n > max) { console.error(`${name} must be a whole number from 1 to ${max}`); process.exit(2); }
  return n;
};
// The sign-up limit is 10 a minute per address, and here everyone shares one.
const people = whole('--people', 8, 10), reviewers = whole('--reviewers', 3, 12), seconds = whole('--seconds', 20, 86_400), out = option('--out');
// A free port, so the answers can only come from the Worker started below.
const port = await new Promise((done, fail) => {
  const probe = createServer().once('error', fail).listen(0, '127.0.0.1', () => { const { port: free } = probe.address(); probe.close(() => done(free)); });
});
const origin = `http://127.0.0.1:${port}`;

const answers = {}, times = {}, faults = [];
async function call(name, path, { method = 'GET', data, cookie, status } = {}) {
  const started = performance.now();
  const res = await fetch(origin + path, { method, headers: { Origin: origin, ...(cookie ? { Cookie: cookie } : {}), ...(data ? { 'Content-Type': 'application/json' } : {}) }, body: data ? JSON.stringify(data) : undefined, signal: AbortSignal.timeout(60_000) });
  const text = await res.text();
  (times[name] ??= []).push(performance.now() - started);
  answers[name] ??= {}; answers[name][res.status] = (answers[name][res.status] ?? 0) + 1;
  // 503 is a stated refusal here (nothing is configured). It must say why.
  if (res.status >= 500 && !(res.status === 503 && /"error"/.test(text))) faults.push(`${name} answered ${res.status}`);
  if (res.status === 429 && !res.headers.get('retry-after')) faults.push(`${name} refused without a time to try again`);
  if (status && res.status !== status) throw new Error(`${name}: expected ${status}, got ${res.status}`);
  return { status: res.status, headers: res.headers, body: text && /json/.test(res.headers.get('content-type') ?? '') ? JSON.parse(text) : null };
}

function watch(path, headers = {}) {
  const socket = new WebSocket(origin.replace('http', 'ws') + path, { headers }), seen = new Set();
  socket.addEventListener('message', ({ data }) => {
    const revision = JSON.parse(String(data)).revision;
    if (Number.isInteger(revision)) seen.add(revision);
  });
  const open = new Promise((done, fail) => {
    socket.addEventListener('open', done, { once: true });
    socket.addEventListener('error', () => fail(new Error(`${path.split('/')[2]} live connection failed`)), { once: true });
  });
  return { socket, seen, open };
}

// A grid without overlaps: 25 in a row, up to 401 objects.
const box = (id, i) => ({
  id, parentId: null, name: id, group: 'set', role: 'scenery', kind: 'box', params: {}, position: { x: -10 + (i % 25) * 0.8, y: 0.25, z: -8 + Math.floor(i / 25) * 0.8 },
  size: { width: 0.5, height: 0.5, depth: 0.5 }, rotation: { x: 0, y: 0, z: 0 }, status: 'draft', asset: null, material: null, notes: null, visible: true, locked: false,
});

async function person(n, until) {
  const signUp = await call('sign up', '/api/auth/register', { method: 'POST', data: { email: `crowd-${n}-${crypto.randomUUID()}@example.test`, password: 'test-password-123' }, status: 201 });
  const cookie = signUp.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  const post = (name, path, data, status) => call(name, path, { method: 'POST', data, cookie, status });
  const project = (await post('new project', '/api/projects', { title: `Crowd ${n}`, category: 'stage-design', chatType: 'concept' }, 201)).body;
  const scene = (await post('new scene', `/api/projects/${project.id}/scenes`, { title: `Crowd ${n}` }, 201)).body;
  const path = `/api/scenes/${scene.id}`;
  const tabs = [0, 1].map(() => watch(`${path}/live`, { Cookie: cookie }));
  await Promise.all(tabs.map((t) => t.open));

  let revision = (await call('read scene', path, { cookie, status: 200 })).body.revision, accepted = 0, i = 0;
  const first = revision + 1;
  await post('edit', `${path}/ops`, { baseRevision: revision++, ops: [{ type: 'add', object: box('box', 0) }] }, 200);
  const link = (await post('review link', `${path}/review-links`, { access: 'comment' }, 201)).body;
  const token = (link.token ?? link.url).split('/').at(-1);
  const guests = await Promise.all(Array.from({ length: n === 0 ? reviewers : 1 }, async () => {
    await call('open review', `/api/review/${token}`, { status: 200 });
    return watch(`/api/review/${token}/live`);
  }));
  await Promise.all(guests.map((g) => g.open));
  await post('export', `${path}/exports`, { kind: 'stage' }, 202);
  await Promise.all(Array.from({ length: 5 }, () => post('generate', '/api/generate', { prompt: 'A chair', mode: 'Image' })));

  while (Date.now() < until) {
    const added = `box-${++i}`;
    const res = await post('edit', `${path}/ops`, { baseRevision: revision, ops: i <= 400 ? [{ type: 'add', object: box(added, i) }] : [{ type: 'update', id: 'box', patch: { notes: `${i}` } }] });
    if (res.status === 200) { revision++; accepted++; }
    else if (res.status !== 429) faults.push(`edit answered ${res.status}: ${JSON.stringify(res.body).slice(0, 200)}`);
    else i--;
    await wait(res.status === 429 ? 1000 * Number(res.headers.get('retry-after') ?? 5) : 1000);
  }
  // The limit is per minute, so the last read can be refused once.
  let last = await call('read scene', path, { cookie });
  if (last.status === 429) { await wait(1000 * Number(last.headers.get('retry-after') ?? 60)); last = await call('read scene', path, { cookie, status: 200 }); }
  if (last.body.revision !== revision) faults.push(`a scene is at revision ${last.body.revision}, but its accepted edits lead to ${revision}`);
  if (last.body.objects.length !== Math.min(accepted, 400) + 1) faults.push(`a scene has ${last.body.objects.length} objects after ${accepted} accepted edits`);
  await wait(500);
  for (const tab of tabs) {
    const missed = Array.from({ length: revision - first + 1 }, (_, k) => first + k).filter((r) => !tab.seen.has(r));
    if (missed.length) faults.push(`an open tab missed ${missed.length} of ${revision - first + 1} revisions: ${missed.slice(0, 5).join(', ')}`);
  }
  const live = tabs.length + guests.length;
  for (const { socket } of [...tabs, ...guests]) socket.close();
  return { accepted, live };
}

mkdirSync(resolve(root, 'dist/public'), { recursive: true });
const server = spawn(process.execPath, [resolve(root, 'scripts/e2e-server.mjs')], { cwd: root, env: { ...process.env, SCENOGRAPHIST_E2E_PORT: String(port) }, stdio: 'ignore' });
const stopped = new Promise((done) => server.once('exit', done));
let code = 1;
try {
  for (let i = 0; !(await fetch(`${origin}/api/health`).then((r) => r.ok, () => false)); i++) {
    if (i > 180 || server.exitCode !== null) throw new Error('the local Worker did not start');
    await wait(500);
  }
  if (server.exitCode !== null) throw new Error('the local Worker stopped');
  const until = Date.now() + seconds * 1000;
  const done = await Promise.all(Array.from({ length: people }, (_, n) => person(n, until)));
  const round = (ms) => Math.round(ms * 10) / 10;
  const report = {
    people, reviewers, seconds, logicalCpus: cpus().length, liveConnections: done.reduce((n, p) => n + p.live, 0), acceptedEdits: done.reduce((n, p) => n + p.accepted, 0), faults,
    requests: Object.fromEntries(Object.entries(times).map(([name, list]) => {
      const sorted = list.toSorted((a, b) => a - b), at = (q) => round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))]);
      return [name, { count: list.length, answers: answers[name], medianMs: at(0.5), p95Ms: at(0.95), longestMs: at(1) }];
    })),
    notMeasured: ['Cloudflare', 'a real network', 'paid generation', 'memory of the Worker'],
  };
  if (out) writeFileSync(out, `${JSON.stringify(report, null, 1)}\n`);
  console.log(JSON.stringify(report, null, 1));
  code = faults.length ? 1 : 0;
} catch (error) {
  console.error(error instanceof Error ? error.message : 'failed');
} finally {
  server.kill('SIGTERM');
  await stopped;
}
process.exit(code);
