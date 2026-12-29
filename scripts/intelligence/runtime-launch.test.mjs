// The approved program, weights, process and endpoint are one thing, or nothing runs (#614).
// A small C program plays the server. It is no model, and nothing here measures one.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { appendFileSync, chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { discoverHardware } from './local-runtime.mjs';
import { modelAdmission, SCHEMA } from './model-admission.mjs';
import { gpuBytes, hasEnded, launchRuntime, listeners, serverArguments } from './runtime-launch.mjs';
import { main, qualify, PUBLIC_CASES } from './runtime-qualification.mjs';
import { recordDigest } from './schemas.mjs';

const source = (name) => fileURLToPath(new URL(`./fixtures/runtime/${name}`, import.meta.url));
const registry = JSON.parse(readFileSync(new URL('./fixtures/local-runtime/registry.json', import.meta.url), 'utf8'));
const hardware = discoverHardware();
const repository = 'Scenographist/scenographist';
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const ABSTAIN = '{"action":"abstain","reason":"No."}';

const built = mkdtempSync(join(tmpdir(), 'runtime-built-'));
after(() => rmSync(built, { recursive: true, force: true }));
const cc = (...args) => spawnSync('cc', args, { cwd: built, encoding: 'utf8' });
const ready = process.platform === 'linux' && existsSync('/usr/bin/setpriv') &&
  cc('-shared', '-fPIC', '-o', 'libanswer.so', source('library.c')).status === 0 &&
  cc('-o', 'server', source('server.c'), '-L.', '-lanswer', '-ldl', '-Wl,-rpath,$ORIGIN').status === 0 &&
  cc('-o', 'mapper', source('mapper.c')).status === 0;
const skip = ready ? false : 'needs Linux, setpriv and a C compiler';

/** What still listens. A killed process takes a moment to go, longer on a busy machine; one that was not killed stays. */
async function left(endpoint) {
  for (let tries = 0; tries < 100 && listeners(endpoint).length; tries++) await sleep(50);
  return listeners(endpoint).length;
}

async function freePort() {
  const s = createServer().listen(0, '127.0.0.1');
  await once(s, 'listening');
  const { port } = s.address();
  s.close();
  await once(s, 'close');
  return port;
}

async function setup(t, { mode = '', text = ABSTAIN, runtime = {}, machine = {} } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'launch-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const file of ['server', 'libanswer.so']) copyFileSync(join(built, file), join(root, file));
  mkdirSync(join(root, 'weights'));
  const weights = `${mode}\n${text}`.padEnd(600);
  writeFileSync(join(root, 'weights/tiny.gguf'), weights);
  const entry = { ...registry.models[1], id: 'tiny', parameters: 600 / 8.5 | 0, quantization: 'q8_0', weights: { path: 'weights/tiny.gguf', bytes: 600, sha256: sha(weights) }, license: { spdx: 'Apache-2.0', reviewedBy: 'owner' }, architecture: { layers: 1, kvHeads: 1, headDim: 1, contextMax: 4096 } };
  const models = { ...registry, models: [entry] };
  const admission = {
    schema: SCHEMA, repository, model: { id: 'tiny', sha256: sha(weights) }, license: { spdx: 'Apache-2.0', textSha256: sha('licence'), reviewedBy: 'owner' },
    runtime: { name: 'llama.cpp', version: 'b1', sha256: sha(readFileSync(join(root, 'server'))), libraries: { 'libanswer.so': sha(readFileSync(join(root, 'libanswer.so'))) }, endpoint: `http://127.0.0.1:${await freePort()}`, ...runtime },
    machine: { fingerprint: hardware.fingerprint, device: 'cpu', context: 2048, ...machine }, purpose: 'qualification', requestedBy: 'operator', approver: 'owner',
    approvedAt: new Date(Date.now() - 1_000).toISOString(), expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  };
  const state = { approved: true };
  const gate = () => modelAdmission({ admission, licenseText: 'licence', registry: models, weightsRoot: root, runtimePath: join(root, 'server'), hardware, repository, isApproved: () => state.approved, killSwitch: () => false });
  const start = async (over = {}) => {
    const launched = await launchRuntime({ gate: await gate(), admission, registry: models, weightsRoot: root, runtimePath: join(root, 'server'), readyMs: 20_000, ...over });
    t.after(() => launched.stop());
    return launched;
  };
  const ask = (launched, over = {}) => qualify({ adapter: launched.adapter, registry: models, modelId: 'tiny', hardware, admitted: launched.admitted, pid: launched.pid, launch: launched, cases: PUBLIC_CASES.slice(0, 4), ...over });
  return { root, entry, models, admission, state, gate, start, ask };
}
const refused = (promise, pattern) => assert.rejects(promise, (error) => { assert.match(error.message, pattern); return true; });
const alive = (pid) => { try { return !/^State:\s+Z/m.test(readFileSync(`/proc/${pid}/status`, 'utf8')); } catch { return false; } };
const leftovers = () => readdirSync(tmpdir()).filter((name) => /^runtime-[A-Za-z0-9]{6}$/.test(name)).length;

test('the approved runtime is started, measured and named in the report, over a port and over a socket', { skip }, async (t) => {
  const before = leftovers();
  const f = await setup(t, { mode: 'w' });
  const launched = await f.start();
  const report = await f.ask(launched, { cases: PUBLIC_CASES });
  assert.deepEqual([report.categories.abstention.passed, report.runtimeErrors, report.repeatable, report.reportedTokensPerSecond], [6, 0, true, 42.5]);
  assert.ok(report.peakMemoryBytes > 0);
  assert.deepEqual(report.gpuMemory, { peakBytes: null, reason: 'the runtime uses no GPU' });
  const { launch } = report;
  assert.deepEqual([launch.program, launch.weights, launch.libraries], [f.admission.runtime.sha256, f.admission.model.sha256, f.admission.runtime.libraries]);
  assert.deepEqual(launch.arguments, serverArguments(f.admission));
  assert.ok(Object.keys(launch.systemFiles).some((path) => /libc[.-]/.test(path)) && !Object.keys(launch.systemFiles).some((path) => path.includes('setpriv')));
  await launched.stop();
  assert.equal(alive(launched.pid), false);

  const place = mkdtempSync(join(tmpdir(), 'socket-'));
  t.after(() => rmSync(place, { recursive: true, force: true }));
  const g = await setup(t, { runtime: { endpoint: `unix:${place}/r.sock` } });
  const over = await g.start();
  assert.equal((await g.ask(over)).runtimeErrors, 0);
  await over.stop();
  await refused(g.start(), /something is already there/);
  rmSync(join(place, 'r.sock'));
  chmodSync(place, 0o755);
  await refused(g.start(), /private directory/);
  assert.equal(leftovers(), before, 'nothing is left behind');
});

test('nothing the caller has set reaches the runtime', { skip }, async (t) => {
  const f = await setup(t, { mode: 'e' });
  for (const [name, value] of [['LLAMA_ARG_CTX_SIZE', '64'], ['LD_LIBRARY_PATH', '/x'], ['SECRET_TOKEN', 's']]) {
    process.env[name] = value;
    t.after(() => { delete process.env[name]; });
  }
  const launched = await f.start();
  const { text } = await launched.adapter.generate({ prompt: 'x', seed: 0, maxTokens: 1, temperature: 0 });
  assert.match(readFileSync(`/proc/${launched.pid}/status`, 'utf8'), /^NoNewPrivs:\s+1$/m);
  const given = serverArguments(f.admission);
  assert.equal(given[given.indexOf('--fit') + 1], 'off');
  assert.match(text, /^PATH=\/usr\/bin:\/bin\|/);
  assert.doesNotMatch(text, /LLAMA_ARG|LD_|SECRET|x\|/);
});

test('a program, a library or weights that are not the approved ones never start', { skip }, async (t) => {
  for (const [file, pattern] of [['server', /program is missing or is not/], ['libanswer.so', /libanswer.so is missing or is not/], ['weights/tiny.gguf', /weights: /]]) {
    const f = await setup(t);
    const gate = await f.gate(); // approved first, changed afterwards
    appendFileSync(join(f.root, file), 'x');
    assert.match((await f.gate()).blockers().join(), pattern);
    await refused(f.start({ gate }), /not the approved one/);
    await refused(f.start({ gate, admission: { ...f.admission, machine: { ...f.admission.machine, context: 1 } } }), /not the one the gate checked/);
  }
  const f = await setup(t);
  f.state.approved = false;
  await refused(f.start(), /has not approved/);
});

test('a script, a hidden child and code from elsewhere are refused', { skip }, async (t) => {
  const script = '#!/bin/sh\nsleep 5\n';
  const f = await setup(t, { runtime: { sha256: sha(script), libraries: {} } });
  writeFileSync(join(f.root, 'server'), script);
  await refused(f.start(), /not running the approved program/);
  const g = await setup(t, { mode: 'f' });
  await refused(g.start({ readyMs: 1_500 }), /not the only one that listens/);
  assert.equal(await left(g.admission.runtime.endpoint), 0, 'the child is gone too');
  const extra = join(built, 'extra.so');
  copyFileSync(join(built, 'libanswer.so'), extra);
  const h = await setup(t, { mode: `d${extra}` });
  await refused(h.start(), /code from a file that is not approved: .*extra\.so/);
  const i = await setup(t, { mode: 'b' });
  await refused(i.start(), /has ended/);
  assert.equal(await left(i.admission.runtime.endpoint), 0, 'what it left behind is gone too');
});

test('a program that ends before Node has heard of it is said to have ended', { skip }, async (t) => {
  const f = await setup(t, { mode: 'b' });
  // Approval is asked for right before each check. Waiting there without letting Node run leaves the ended program unnoticed.
  const gate = await modelAdmission({ admission: f.admission, licenseText: 'licence', registry: f.models, weightsRoot: f.root, runtimePath: join(f.root, 'server'), hardware, repository, killSwitch: () => false,
    isApproved: () => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500); return true; } });
  await refused(f.start({ gate }), /^Refused: runtime: the approved process has ended$/);
});

test('a process that the kernel is ending counts as ended, though it still says "running"', { skip }, () => {
  const stat = (state, flags, name = 'server') => `4711 (${name}) ${state} 1 4711 4711 0 -1 ${flags} 120 0 0 0 0 0 0 0 20 0 1 0 99 0 0`;
  for (const [state, flags] of [['R', 0x400004], ['D', 0x40000c], ['Z', 0x40000c], ['X', 0x4], ['Z', 0]]) assert.equal(hasEnded(stat(state, flags)), true, state);
  for (const [state, flags] of [['R', 0x400000], ['S', 0x400100], ['T', 0]]) assert.equal(hasEnded(stat(state, flags)), false, state);
  assert.equal(hasEnded(stat('S', 0x400000, 'a) Z 1 1 1 0 -1 4')), false, 'a name cannot look like a state');
  assert.equal(hasEnded(readFileSync('/proc/self/stat', 'utf8')), false, 'this process runs');
});

test('another program at the endpoint is noticed before and during a run', { skip }, async (t) => {
  const f = await setup(t);
  const port = Number(new URL(f.admission.runtime.endpoint).port);
  for (const host of ['127.0.0.1', '0.0.0.0']) {
    const other = createServer().listen(port, host);
    await once(other, 'listening');
    await refused(f.start(), /another program already listens/);
    other.close();
    await once(other, 'close');
  }
  // Two programs can share one port if both ask for it. Then the system picks who answers.
  const g = await setup(t, { mode: 'r' });
  const launched = await g.start();
  assert.equal((await g.ask(launched)).runtimeErrors, 0);
  const url = new URL(g.admission.runtime.endpoint);
  const rival = spawn(join(g.root, 'server'), ['--model', join(g.root, 'weights/tiny.gguf'), '--alias', 'tiny', '--host', url.hostname, '--port', url.port], { stdio: 'ignore' });
  t.after(() => rival.kill('SIGKILL'));
  while (listeners(g.admission.runtime.endpoint).length < 2) await sleep(10);
  await refused(g.ask(launched), /not the only one that listens/);
});

test('the runtime listens at the approved address and nowhere else', { skip }, async (t) => {
  await refused((await setup(t, { mode: 'l' })).start(), /also listens somewhere else/);
  await refused((await setup(t, { mode: 'a' })).start({ readyMs: 1_000 }), /not the only one that listens/);
});

test('a socket that is moved over the approved one is noticed', { skip }, async (t) => {
  const place = mkdtempSync(join(tmpdir(), 'socket-'));
  t.after(() => rmSync(place, { recursive: true, force: true }));
  const f = await setup(t, { runtime: { endpoint: `unix:${place}/r.sock` } });
  const launched = await f.start();
  const rival = spawn(join(f.root, 'server'), ['--model', join(f.root, 'weights/tiny.gguf'), '--alias', 'tiny', '--host', join(place, 'rival')], { stdio: 'ignore' });
  t.after(() => rival.kill('SIGKILL'));
  while (!listeners(`unix:${place}/rival`).length) await sleep(10);
  assert.equal((await f.ask(launched)).runtimeErrors, 0);
  renameSync(join(place, 'rival'), join(place, 'r.sock'));
  await refused(f.ask(launched), /another socket has taken its place/);
});

test('an approval taken back while the runtime starts stops it at once', { skip }, async (t) => {
  for (const when of ['before', 'during']) {
    const f = await setup(t, { mode: 'w' });
    const gate = await f.gate();
    const { blockers } = gate;
    // Asked once at the beginning, once before the program starts, and then while it loads.
    let asked = 0;
    gate.blockers = () => { if (++asked === (when === 'before' ? 2 : 4)) f.state.approved = false; return blockers(); };
    const from = performance.now();
    await refused(f.start({ gate }), /has not approved/);
    assert.ok(performance.now() - from < 1_000, 'before it was ready');
    assert.equal(listeners(f.admission.runtime.endpoint).length, 0);
  }
});

test('a library that is changed while the others are copied never counts as approved', { skip }, async (t) => {
  const f = await setup(t);
  const big = Buffer.alloc(200 * 1024 * 1024, 7);
  writeFileSync(join(f.root, 'libbig.so'), big);
  f.admission.runtime.libraries['libbig.so'] = sha(big);
  const temporary = join(f.root, 'tmp');
  mkdirSync(temporary);
  const before = process.env.TMPDIR;
  process.env.TMPDIR = temporary;
  t.after(() => { if (before === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = before; });
  const gate = await f.gate();
  const starting = f.start({ gate });
  starting.catch(() => {});
  let changed = false;
  for (let i = 0; i < 5_000 && !changed; i++) {
    const [name] = readdirSync(temporary);
    // The big file is being written, so the small one before it has been checked.
    if (name && existsSync(join(temporary, name, 'libbig.so'))) {
      chmodSync(join(temporary, name, 'libanswer.so'), 0o700);
      appendFileSync(join(temporary, name, 'libanswer.so'), 'x');
      changed = true;
    }
    await sleep(1);
  }
  assert.ok(changed);
  await refused(starting, /an approved file has changed/);
});

test('bytes that change without a trace void the result', { skip }, async (t) => {
  const f = await setup(t);
  const mapper = spawn(join(built, 'mapper'), [join(f.root, 'weights/tiny.gguf')], { stdio: ['pipe', 'pipe', 'ignore'] });
  t.after(() => mapper.kill('SIGKILL'));
  await once(mapper.stdout, 'data');
  const launched = await f.start();
  const before = statSync(join(f.root, 'weights/tiny.gguf'), { bigint: true }).ctimeNs;
  mapper.stdin.write('x');
  await once(mapper.stdout, 'data');
  assert.equal(readFileSync(join(f.root, 'weights/tiny.gguf'), 'latin1')[0], '#');
  assert.equal(statSync(join(f.root, 'weights/tiny.gguf'), { bigint: true }).ctimeNs, before, 'the times show nothing');
  await refused(f.ask(launched), /weights: no longer the approved ones/);
});

test('a run stops when the runtime ends, its files change or the approval goes', { skip }, async (t) => {
  const f = await setup(t, { mode: 'q' });
  await refused(f.ask(await f.start()), /process (has ended|cannot be inspected)/); // a moment passes before the system reports the end
  const g = await setup(t);
  const launched = await g.start();
  appendFileSync(join(g.root, 'weights/tiny.gguf'), 'x');
  await refused(g.ask(launched), /weights: the file has changed/);
  const i = await setup(t);
  const third = await i.start();
  const library = join(readFileSync(`/proc/${third.pid}/maps`, 'utf8').match(/\/\S*libanswer\.so/)[0]);
  chmodSync(library, 0o700);
  await refused(i.ask(third), /an approved file has changed/);
  const h = await setup(t);
  const other = await h.start();
  h.state.approved = false;
  await refused(h.ask(other), /has not approved/);
});

test('the runtime does not outlive a supervisor that is killed', { skip }, async (t) => {
  const f = await setup(t);
  const input = join(f.root, 'input.json');
  writeFileSync(input, JSON.stringify({ admission: f.admission, registry: f.models, weightsRoot: f.root, runtimePath: join(f.root, 'server') }));
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import { readFileSync } from 'node:fs';
    const [launcher, input, digest] = process.argv.slice(1);
    const { launchRuntime } = await import(launcher);
    const { pid } = await launchRuntime({ ...JSON.parse(readFileSync(input, 'utf8')), gate: { digest, blockers: () => [], admitted: () => [] } });
    process.stdout.write(String(pid));
    setInterval(() => {}, 1_000);`, new URL('./runtime-launch.mjs', import.meta.url).href, input, recordDigest(f.admission)], { stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, TMPDIR: f.root } }); // its private copy stays behind
  const pid = Number(String((await once(child.stdout, 'data'))[0]));
  assert.equal(alive(pid), true);
  child.kill('SIGKILL');
  for (let i = 0; i < 100 && alive(pid); i++) await sleep(20);
  assert.equal(alive(pid), false);
});

test('GPU memory is read for this process only, and no reading is not zero', { skip }, async (t) => {
  assert.equal(gpuBytes('11, 100\n22, 5\n11, 50\n', 11), 150 * 1024 * 1024);
  assert.equal(gpuBytes('1, 100\n11, [N/A]\n', 11), null);
  assert.equal(gpuBytes('', 11), null);
  // A made-up nvidia-smi: this machine may have no GPU.
  const f = await setup(t);
  const smi = join(f.root, 'smi');
  const cards = { ...hardware, gpus: [{ index: 0, name: 'made up', memoryBytes: 8 * 1024 ** 3 }] };
  const admission = { ...f.admission, machine: { ...f.admission.machine, device: 'gpu:0' } };
  const gate = await modelAdmission({ admission, licenseText: 'licence', registry: f.models, weightsRoot: f.root, runtimePath: join(f.root, 'server'), hardware: cards, repository, isApproved: () => true, killSwitch: () => false });
  // It names whichever process runs the staged program, with more memory at every reading.
  writeFileSync(smi, `#!/bin/sh\necho x >> ${smi}.log\nn=$(wc -l < ${smi}.log)\nfor p in /proc/[0-9]*; do case "$(readlink $p/exe)" in */runtime-*/runtime) grep -qz ${new URL(admission.runtime.endpoint).port} $p/cmdline && echo "\${p#/proc/}, $((n * 100))";; esac; done\n`, { mode: 0o755 });
  const launched = await f.start({ gate, admission, nvidiaSmi: smi, gpuEveryMs: 50 });
  while (launched.gpuMemory().samples < 3) await sleep(20);
  const { peakBytes, samples, source: from } = launched.gpuMemory();
  assert.deepEqual([peakBytes >= 300 * 1024 * 1024, samples >= 3, from], [true, true, 'nvidia-smi']);
  assert.deepEqual(serverArguments(admission).slice(-7, -5), ['--n-gpu-layers', 'all']);
  assert.equal(launched.receipt().environment.CUDA_VISIBLE_DEVICES, '0');
  await launched.stop();
  const silent = await f.start({ gate, admission, nvidiaSmi: '/nonexistent' });
  assert.match(silent.gpuMemory().reason, /does not list this process/);
});

test('the command starts the runtime itself, writes the report and stops it', { skip }, async (t) => {
  const f = await setup(t);
  const put = (name, value) => { const path = join(f.root, name); writeFileSync(path, value); return path; };
  const out = join(f.root, 'report.json');
  t.mock.method(console, 'log', () => {});
  const args = ['--registry', put('registry.json', JSON.stringify(f.models)), '--weights', f.root, '--admission', put('admission.json', JSON.stringify(f.admission)), '--license', put('LICENSE', 'licence'),
    '--runtime', join(f.root, 'server'), '--approved', recordDigest(f.admission), '--out', out];
  const fit = { inspect: () => [] };
  assert.equal(await main(['run', ...args, '--kill-switch', put('kill', 'engaged')], fit), 1);
  assert.equal(await main(['run', ...args, '--kill-switch', put('kill', 'released')]), 1, 'this account can change the weights');
  assert.equal(existsSync(out), false);
  assert.equal(await main(['run', ...args, '--kill-switch', put('kill', 'released')], fit), 0);
  const report = JSON.parse(readFileSync(out, 'utf8'));
  assert.deepEqual([report.model.id, report.launch.admission, report.countsTowardsLevel], ['tiny', recordDigest(f.admission), false]);
  assert.equal(listeners(f.admission.runtime.endpoint).length, 0);
});
