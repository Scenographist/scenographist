// Loopback runtime adapter (SCENO-INT-34, #614). The "server" is a throwaway
// node:http listener in this process that answers in llama.cpp's shape. No model runs.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fixtureAdapter, runPlan, RuntimeRefused } from './local-runtime.mjs';
import { LIMITS, loopbackAdapter } from './loopback-runtime.mjs';

const json = (path) => JSON.parse(readFileSync(new URL(`./fixtures/${path}`, import.meta.url), 'utf8'));
const suite = json('sealed-eval/suite.json');
const plan = json('sealed-eval/plan.json');
const registry = json('local-runtime/registry.json');
const model = registry.models.find((m) => m.format === 'fixture');
const refused = (promise, pattern) => assert.rejects(promise, (e) => e instanceof RuntimeRefused && pattern.test(e.message));
const ask = { prompt: 'p', seed: 1, maxTokens: 8, temperature: 0 };

/** Start a server. `answer` changes or replaces the completion; `health` replaces the health reply. */
async function serve(t, { answer = (reply) => reply, health = { status: 'ok' }, raw = null, socket = null } = {}) {
  const seen = [];
  const reference = fixtureAdapter();
  await reference.load(model);
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : null;
    seen.push({ method: req.method, url: req.url, headers: req.headers, body });
    const send = (value) => { res.setHeader('content-type', 'application/json; charset=utf-8'); res.end(JSON.stringify(value)); };
    if (req.url === '/health') return send(health);
    if (raw) return raw(req, res);
    const out = await reference.generate({ prompt: body.prompt, seed: body.seed, maxTokens: body.n_predict, temperature: body.temperature });
    send(answer({ content: out.text, tokens: Array(out.outputTokens).fill(1), model: model.id, stop: true, stop_type: 'eos', truncated: false }));
  });
  await new Promise((resolve) => (socket ? server.listen(socket, resolve) : server.listen(0, '127.0.0.1', resolve)));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const endpoint = socket ? `unix:${socket}` : `http://127.0.0.1:${server.address().port}`;
  return { seen, endpoint, adapter: loopbackAdapter({ endpoint, name: plan.runtime.name, version: plan.runtime.version }) };
}

test('a plan gives the same run over loopback HTTP as in process', async (t) => {
  const { adapter, seen } = await serve(t);
  const options = { registry, plan, suite, producedBy: 'runner-fixture', clock: { now: () => 0 } };
  const remote = await runPlan({ ...options, adapter });
  assert.deepEqual(remote, await runPlan({ ...options, adapter: fixtureAdapter() }));
  assert.deepEqual(seen.map((r) => `${r.method} ${r.url}`), ['GET /health', ...suite.tasks.map(() => 'POST /completion')]);
  assert.deepEqual(seen[1].body, { prompt: suite.tasks[0].prompt, n_predict: plan.budgets.maxOutputTokens, temperature: 0, seed: plan.seed,
    stream: false, return_tokens: true, cache_prompt: false });
});

test('a unix socket works the same way', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'loopback-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { adapter } = await serve(t, { socket: join(dir, 'llm.sock') });
  await adapter.load(model);
  assert.equal((await adapter.generate(ask)).outputTokens, 1);
});

test('only loopback IPs and unix sockets are accepted, before any connection', () => {
  const make = (endpoint) => () => loopbackAdapter({ endpoint, name: 'x', version: '1' });
  for (const endpoint of ['http://localhost:8080', 'http://10.0.0.5:8080', 'http://0.0.0.0:8080', 'https://127.0.0.1:8080', 'http://127.0.0.1', 'inproc:fixture'])
    assert.throws(make(endpoint), RuntimeRefused, endpoint);
  assert.doesNotThrow(make('http://[::1]:8080'));
});

test('real models, sampling and assistance are refused without a request', async (t) => {
  const { adapter, seen } = await serve(t);
  await refused(adapter.generate(ask), /no model loaded/);
  await refused(adapter.load(registry.models.find((m) => m.format !== 'fixture')), /no approved generation/);
  assert.equal(seen.length, 0);
  await adapter.load(model);
  await refused(adapter.generate({ ...ask, temperature: 0.7 }), /temperature must be 0/);
  await refused(adapter.generate({ ...ask, assistance: { retrieved: [] } }), /not supported/);
  await adapter.unload();
  await refused(adapter.generate(ask), /no model loaded/);
  assert.equal(seen.length, 1);
});

test('a redirect is refused and never followed, and proxy settings are ignored', async (t) => {
  const elsewhere = await serve(t);
  const { adapter } = await serve(t, { raw: (_req, res) => { res.writeHead(307, { location: `${elsewhere.endpoint}/completion` }); res.end(); } });
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  Object.assign(process.env, { HTTP_PROXY: elsewhere.endpoint, http_proxy: elsewhere.endpoint, NO_PROXY: '', no_proxy: '' });
  await adapter.load(model);
  await refused(adapter.generate(ask), /answered 307/);
  assert.equal(elsewhere.seen.length, 0);
});

test('wrong, partial and oversized answers are refused', async (t) => {
  const cases = [
    [{ answer: (r) => ({ ...r, model: 'something-else' }) }, /another model/],
    [{ answer: (r) => ({ ...r, truncated: true }) }, /truncated/],
    [{ answer: ({ tokens: _, ...r }) => r }, /no content or tokens/],
    [{ answer: () => null }, /no content or tokens/],
    [{ answer: (r) => ({ ...r, content: 'text', tokens: [] }) }, /text but no tokens/],
    ...[null, {}, 'x', 1.5, -1].map((id) => [{ answer: (r) => ({ ...r, tokens: [1, id] }) }, /not token IDs/]),
    [{ raw: (_q, res) => { res.setHeader('content-type', 'text/html'); res.end('<html>'); } }, /not JSON/],
    [{ raw: (_q, res) => { res.setHeader('content-type', 'application/json'); res.end('{"content":'); } }, /not JSON/],
    [{ raw: (_q, res) => { res.statusCode = 500; res.end('{}'); } }, /answered 500/],
    [{ raw: (_q, res) => { res.setHeader('content-type', 'application/json'); res.end(Buffer.alloc(LIMITS.responseBytes + 1, 32)); } }, /too large/],
    [{ raw: (_q, res) => { res.setHeader('content-type', 'application/json'); res.write('{'); setImmediate(() => res.destroy()); } }, /connection failed/],
  ];
  await Promise.all(cases.map(async ([options, pattern]) => {
    const { adapter } = await serve(t, options);
    await adapter.load(model);
    await refused(adapter.generate(ask), pattern);
  }));
  const loading = await serve(t, { health: { status: 'loading' } });
  await refused(loading.adapter.load(model), /not ready/);
});

test('an empty answer with no tokens is a real answer', async (t) => {
  const { adapter } = await serve(t, { answer: (r) => ({ ...r, content: '', tokens: [] }) });
  await adapter.load(model);
  assert.deepEqual(await adapter.generate(ask), { text: '', outputTokens: 0 });
});

test('a stalled server is cut off at the plan deadline and an absent one is refused', async (t) => {
  let closed;
  const gone = new Promise((resolve) => { closed = resolve; });
  const { adapter } = await serve(t, { raw: (_q, res) => { res.on('close', closed); } });
  const quick = { ...plan, budgets: { ...plan.budgets, maxWallMs: 50 } };
  await refused(runPlan({ adapter, registry, plan: quick, suite, producedBy: 'runner-fixture' }), /wall deadline/);
  await gone; // the connection was closed, not left running
  const server = http.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  await refused(loopbackAdapter({ endpoint: `http://127.0.0.1:${port}`, name: 'x', version: '1' }).load(model), /connection failed/);
});
