/**
 * Independent attacks on the worker (#448, #447, #376): a hostile recipe, a
 * half-broken sandbox, forged bundles and forged results. Everything runs in
 * this test's own namespaces, folders and local emulator, with throwaway keys.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync, sign } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { signatureProblem, type BundleSignature, type TrustedKey } from '../../shared/fleet-release';
import { fleetAssignmentSchema, sha256Hex, type FleetResult } from '../../shared/fleet';
import { canonicalJson, sha256 } from '../cloud/canonical';
import { reviewBundle, statementBytes, statementFor } from '../cloud/bundle-review';
import { runAttempt } from './execute';
import { HttpControlPlane } from './http-client';
import { recipeCommand, RECIPE_ENV } from './isolation';
import { ProtocolError } from './protocol';
import { createReceiptKey, signReceipt } from './receipt';
import { RECIPES, type RecipeEntry } from './recipes';
import { testCgroup } from './testing/cgroup';
import { SERVICE, startFleetService } from './testing/fleet-service';
import { copyJob, enrolledAgent, kernelIsolates, tempConfig } from './testing/harness';
import { MockControlPlane } from './testing/mock-control-plane';

const adversary: RecipeEntry = { id: 'fixture.adversary', version: '1', entry: 'agent/fixtures/adversary-recipe.ts', runtime: 'node', device: 'cpu', inputs: ['source'], outputs: ['copy'] };
const registry = [...RECIPES, adversary], isolates = kernelIsolates(), isRoot = process.getuid?.() === 0;
const REQUIRED = isolates ? { recipeIsolation: 'required' as const } : {}, needsIsolation = { skip: !isolates && 'this kernel refuses user namespaces', timeout: 60_000 };
const NOBODY = ['--reuid=65533', '--regid=65533', '--clear-groups'];

/** A mock service that keeps the uploaded bytes, and an agent that knows the hostile recipe. */
async function rig(over: Parameters<typeof tempConfig>[0] = {}, agentOptions = {}) {
  const mock = new MockControlPlane(), config = await tempConfig({ slots: 1, ...over }), bodies: string[] = [], logs: unknown[] = [], upload = mock.upload.bind(mock);
  mock.upload = async (identity, a, name, bytes) => { bodies.push(Buffer.from(bytes).toString()); return upload(identity, a, name, bytes); };
  Object.assign(mock, { attemptLog: async (_i: unknown, _a: unknown, log: unknown) => { logs.push(log); } });
  const enrolled = await enrolledAgent({ mock, config, agent: { registry, ...agentOptions } });
  const add = (mode: string, params: Record<string, unknown> = {}) => mock.enqueue({ ...copyJob(mock, mode, Buffer.from('x'), { mode, ...params }), recipe: { id: adversary.id, version: '1' }, outputs: [{ name: 'copy', maxBytes: 65_536, mediaType: 'application/json' }] });
  return { ...enrolled, bodies, logs, add };
}

describe('a hostile recipe', () => {
  test('an isolated recipe of an agent run as root cannot open the settings of the whole machine for writing', needsIsolation, async () => {
    const { agent, bodies, add } = await rig(REQUIRED);
    add('settings');
    await agent.run(1);
    assert.equal(agent.results[0].status, 'succeeded', agent.results[0].reason);
    const open = JSON.parse(bodies[0]) as string[];
    assert.equal(open.length, 0, `${open.length} can be opened, such as ${open.filter(f => /core_pattern|sysrq|modprobe|hostname|overcommit_memory/.test(f)).join(', ')}`);
  });
  test('a write to such a setting has no effect outside the sandbox (tried on the name of a fixture host)', { skip: !(isolates && isRoot) && 'needs an agent run as root' }, async () => {
    const config = await tempConfig(REQUIRED), dir = path.join(config.scratchRoot, 'attempt');
    await mkdir(dir, { recursive: true });
    const { file, args } = recipeCommand(config, dir, ['/bin/sh', '-c', 'printf escaped > /proc/sys/kernel/hostname']);
    // The outer UTS namespace belongs to this test, so this machine keeps its own name.
    const run = spawnSync('unshare', ['--uts', 'sh', '-ec', 'hostname fixture-host; "$@" 2>/dev/null || :; hostname', 'sh', file, ...args], { cwd: dir, env: { ...RECIPE_ENV(dir), PATH: '/usr/bin:/bin:/usr/sbin' }, encoding: 'utf8' });
    assert.equal(run.stdout.trim(), 'fixture-host', run.stderr);
  });
  test('a recipe cannot have another attempt\'s output uploaded as its own by replacing its output folder with a link', needsIsolation, async () => {
    const { agent, config, bodies, add } = await rig(REQUIRED), victim = path.join(config.scratchRoot, 'other-job/other-attempt/out');
    await mkdir(victim, { recursive: true });
    await writeFile(path.join(victim, 'copy'), 'private to another tenant');
    add('output-folder-link', { target: '../../other-job/other-attempt/out' });
    await agent.run(1);
    assert.deepEqual([agent.results[0].status, agent.results[0].failure, bodies], ['failed', 'output', []]);
  });
  test('an output over its limit is refused before it is read into the agent\'s memory', async () => {
    const { agent, mock, config, add } = await rig();
    add('sparse');
    const before = process.resourceUsage().maxRSS;
    const result = await runAttempt((await mock.claim(agent.identity!, { ...agent.capabilities!, recipes: [{ ...adversary }] }))!, { control: mock, identity: () => agent.identity!, config, log: () => {}, signal: new AbortController().signal, registry, pollMs: 3_600_000 });
    assert.equal(result?.failure, 'output', result?.reason);
    const grown = Math.round((process.resourceUsage().maxRSS - before) / 1024);
    assert.ok(grown < 350, `the agent grew by ${grown} MiB for an output limited to 64 KiB`);
  });
  test('what is uploaded is what was checked, although a process left behind replaces the file', async () => {
    const { agent, mock, config, bodies, add } = await rig(), outside = path.join(path.dirname(config.scratchRoot), 'outside'), progress = mock.progress.bind(mock);
    await writeFile(outside, 'a file outside the attempt');
    mock.progress = async (identity, event) => { if (event.checkpoint === 'outputs-written') await new Promise(r => setTimeout(r, 800)); return progress(identity, event); };
    add('swap', { target: outside });
    await agent.run(1);
    assert.deepEqual(bodies.map(b => sha256(b)), agent.results[0].outputs.map(o => o.sha256), `uploaded: ${bodies}`);
  });
  test('a folder the recipe locked neither loses the result nor stays on disk, for an agent that is not root', { timeout: 60_000 }, async () => {
    const base = await mkdtemp(path.join(tmpdir(), 'scn-locked-')), at = (f: string) => JSON.stringify(path.join(import.meta.dirname, f));
    await chmod(base, 0o777);
    const code = `const { enrolledAgent, copyJob, tempConfig } = await import(${at('testing/harness.ts')});
      const { MockControlPlane } = await import(${at('testing/mock-control-plane.ts')});
      const { existsSync } = await import('node:fs');
      const mock = new MockControlPlane(), recipe = ${JSON.stringify(adversary)}, config = await tempConfig({ slots: 1 });
      const { agent, lines } = await enrolledAgent({ mock, config, agent: { registry: [recipe] } });
      mock.enqueue({ ...copyJob(mock, 'locked', Buffer.from('x'), { mode: 'locked' }), recipe: { id: recipe.id, version: '1' } });
      await agent.run(1);
      console.log(JSON.stringify({ finals: mock.finals.map(f => f.status), left: existsSync(config.scratchRoot + '/locked/locked-a1/locked'), crash: lines.filter(l => /crashed/.test(l)).map(l => JSON.parse(l).error.split(',')[0]) }));`;
    const node = [process.execPath, '--import', 'tsx', '--input-type=module', '-e', code];
    const [file, ...args] = isRoot ? ['setpriv', ...NOBODY, '--', ...node] : node;
    const run = spawnSync(file, args, { cwd: path.join(import.meta.dirname, '../..'), encoding: 'utf8', env: { PATH: process.env.PATH, HOME: base, TMPDIR: base, TSX_DISABLE_CACHE: '1' } });
    spawnSync('chmod', ['-R', 'u+rwX', base]);
    await rm(base, { recursive: true, force: true });
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(JSON.parse(run.stdout), { finals: ['succeeded'], left: false, crash: [] });
  });

  test('gets no network, privilege, device, process, open file or setting of the agent', needsIsolation, async context => {
    const group = await testCgroup(), marker = path.basename(import.meta.filename), abstract = `scn-adversary-${process.pid}`, folder = await mkdtemp(path.join(tmpdir(), 'scn-host-'));
    let datagrams = 0;
    const udp = createSocket('udp4').on('message', () => { datagrams += 1; }), servers = [{ port: 0, host: '127.0.0.1' }, { path: `\0${abstract}` }, { path: path.join(folder, 'host.sock') }].map(at => createServer(s => s.destroy()).listen(at));
    await Promise.all([new Promise<void>(r => udp.bind(0, '127.0.0.1', r)), ...servers.map(s => s.listening || new Promise(r => s.once('listening', r)))]);
    try {
      const { agent, bodies, config, add } = await rig({ ...REQUIRED, ...(group ? { recipeCgroup: group.root } : {}) });
      config.limits.recipe = { memoryBytes: 600 * 1024 ** 2 };
      const targets = { marker, abstract, port: (servers[0].address() as AddressInfo).port, udp: udp.address().port, socket: path.join(folder, 'host.sock') };
      add('break', targets);
      await agent.run(1);
      assert.equal(agent.results[0].status, 'succeeded', agent.results[0].reason);
      context.diagnostic(group ? 'with control groups' : 'without control groups');
      assert.deepEqual(JSON.parse(bodies[0]), { tcp: false, abstractSocket: false, socketFile: false, metadata: false, dns: false, rawSocket: false, packetSocket: false, setuid: false, setuidFile: false,
        capabilities: false, gainsPrivileges: false, namespaces: [], entersOthers: [], mounts: false, device: false, kernelMemory: [], tracesSupervisor: false, agentEnvironment: false, linksSystemFile: false, climbs: false,
        openFiles: [], environment: ['HOME', 'OLDPWD', 'PATH', 'PWD', 'TMPDIR', 'TSX_DISABLE_CACHE', 'TSX_TSCONFIG_PATH'] });
      assert.equal(datagrams, 0);
      // Without the sandbox the same recipe reaches all of them, so the check above measures something.
      const open = await rig();
      open.add('reach', targets);
      await open.agent.run(1);
      assert.deepEqual([JSON.parse(open.bodies[0]), datagrams], [{ tcp: true, abstractSocket: true, socketFile: true, agentEnvironment: true }, 1]);
      assert.ok(!existsSync(path.join(config.scratchRoot, 'outside')));
      if (group) {
        // The defect above does not reach this mode: outputs are copied from inside the sandbox.
        await mkdir(path.join(config.scratchRoot, 'other-job/out'), { recursive: true });
        await writeFile(path.join(config.scratchRoot, 'other-job/out/copy'), 'private');
        add('output-folder-link', { target: '../../other-job/out' });
        await agent.run(1);
        assert.deepEqual([agent.results[1].failure, bodies.length], ['output', 1]);
        // A group that disappears after the start-up check stops the work, and nothing runs without limits.
        await group.remove();
        add('settings');
        await agent.run(1);
        assert.deepEqual([agent.results[2].status, bodies.length], ['failed', 1]);
      }
    } finally { udp.close(); servers.forEach(s => s.close()); await group?.remove(); await rm(folder, { recursive: true }); }
  });
  test('only a regular file is an output: a link, a pipe and a folder are refused', async () => {
    const { agent, bodies, add } = await rig();
    for (const mode of ['output-link', 'output-pipe', 'output-folder']) add(mode, { target: '/etc/hostname' });
    await agent.run(3);
    assert.deepEqual([agent.results.map(r => r.failure), bodies], [['output', 'output', 'output'], []]);
  });
});

describe('the credential', () => {
  test('stays out of the log, progress, attempt log and process arguments, although a recipe prints it', async () => {
    const { agent, mock, config, lines, logs, add } = await rig(), secret = agent.identity!.credential, seen: string[] = [];
    const progress = mock.progress.bind(mock);
    mock.progress = async (identity, event) => {
      for (const pid of readdirSync('/proc').filter(n => /^\d+$/.test(n))) try { seen.push(readFileSync(`/proc/${pid}/cmdline`, 'latin1')); } catch { /* ended */ }
      return progress(identity, event);
    };
    add('print', { target: config.identityFile });
    await agent.run(1);
    assert.equal(agent.results[0].failure, 'recipe');
    assert.match(lines.join(), /\[redacted\]/);
    for (const [where, text] of Object.entries({ log: lines, progress: mock.progressLog, attemptLog: logs, arguments: seen })) assert.ok(!JSON.stringify(text).includes(secret), where);
  });
  test('is not in the restart state either, which state.ts calls safe to attach to a support ticket', async () => {
    const { agent, mock, config, add } = await rig();
    mock.complete = async () => { throw new ProtocolError('transient', 'service away'); };
    add('print', { target: config.identityFile });
    await agent.run(1);
    assert.ok(!(await readFile(config.stateFile, 'utf8')).includes(agent.identity!.credential));
  });
});

test('an assignment whose ids are paths is refused without deleting anything, also after a restart', async () => {
  const { agent, mock, config } = await rig(), home = path.dirname(config.scratchRoot), precious = path.join(home, 'precious/file');
  await mkdir(path.dirname(precious));
  await writeFile(precious, 'x');
  const job = { ...copyJob(mock, '../precious', Buffer.from('x')), attemptId: '.', leaseExpiresAt: new Date(Date.now() + 60_000).toISOString() };
  mock.claim = async () => job;
  const complete = mock.complete;
  mock.complete = async () => { throw new ProtocolError('transient', 'service away'); };
  await agent.run(1);
  assert.ok(existsSync(precious), 'already gone before the restart');
  mock.complete = complete;
  await enrolledAgent({ mock, config, agent: { registry } }).catch(() => {});
  assert.ok(existsSync(precious), 'the restarted agent deleted a folder outside its scratch root');
});

/** Replaces system programs, inside a private mount namespace, by ones that are missing, fail, lie or hang. */
test('a sandbox that is half missing, or whose tools lie, never counts as isolated', { ...needsIsolation, timeout: 120_000 }, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'scn-tools-')), config = await tempConfig(REQUIRED);
  const without = (flag: string) => `#!/bin/sh\nfor a; do shift; case $a in ${flag}) ;; *) set -- "$@" "$a";; esac; done\nexec /usr/bin/whoami "$@"\n`;
  const cases: [tool: string, body: string, expected: RegExp][] = [
    ['unshare', '#!/bin/sh\nexit 1\n', /did not run/], ['setpriv', '', /did not run/], ['mount', '#!/bin/sh\nexit 0\n', /did not run/], ['pivot_root', '#!/bin/sh\nexit 0\n', /did not run/], ['umount', '#!/bin/sh\nexit 0\n', /did not run/],
    ['pivot_root', '#!/bin/sh\nexec sleep 100\n', /did not run/],
    ['unshare', without('--net'), /hostLoopback/], ['unshare', without('--pid'), /did not run/], ['setpriv', without('--no-new-privs'), /no-new-privileges/], ['setpriv', without('--bounding-set=*'), /linux-capabilities/],
  ];
  const probe = `import(${JSON.stringify(path.join(import.meta.dirname, 'isolation.ts'))}).then(async m => console.log(JSON.stringify(await m.probeIsolation(${JSON.stringify(config)}))))`;
  const shell = 'at=$(command -v "$1"); cp "$at" "$2.real"; mount --bind "$2.real" /usr/bin/whoami; if [ "$1" = mount ]; then "$2.real" --bind "$2" "$at"; else mount --bind "$2" "$at"; fi; shift 2; exec "$@"';
  for (const [i, [tool, body, expected]] of cases.entries()) {
    const fake = path.join(dir, String(i));
    await writeFile(fake, body, { mode: body ? 0o755 : 0o644 });
    const run = spawnSync('unshare', [...(isRoot ? [] : ['--user', '--map-root-user']), '--mount', '--', 'sh', '-ec', shell, 'sh', tool, fake, process.execPath, '--import', 'tsx', '--input-type=module', '-e', probe],
      { cwd: path.join(import.meta.dirname, '../..'), encoding: 'utf8', env: { ...process.env, PATH: `${process.env.PATH}:/usr/sbin:/sbin` } });
    assert.equal(run.status, 0, `${tool}: ${run.stderr}`);
    const { isolated, failures } = JSON.parse(run.stdout) as { isolated: boolean; failures: string[] };
    assert.ok(!isolated && expected.test(failures.join()), `case ${i}, ${tool}: ${isolated} ${failures}`);
  }
  await rm(dir, { recursive: true, force: true });
});

describe('a forged bundle', () => {
  const pair = (keyId: string) => { const { privateKey } = generateKeyPairSync('ed25519'); return { trusted: { keyId, publicKey: privateKey.export({ format: 'jwk' }).x! } as TrustedKey, sign: (b: Uint8Array) => sign(null, b, privateKey) }; };
  const holder = pair('test-holder'), stranger = pair('test-stranger');
  /** Writes a tar without any of the checks buildBundle makes. */
  const tar = (files: [name: string, bytes: Buffer | string][]) => Buffer.concat([...files.flatMap(([name, content]) => {
    const bytes = Buffer.from(content), h = Buffer.alloc(512), octal = (n: number, w: number) => `${n.toString(8).padStart(w - 1, '0')}\0`;
    h.write(name); h.write(octal(0o644, 8) + octal(0, 8) + octal(0, 8) + octal(bytes.length, 12) + octal(0, 12), 100); h.write(`${' '.repeat(8)}0`, 148); h.write('ustar\x0000', 257);
    h.write(`${octal(h.reduce((s, b) => s + b, 0), 7)} `, 148);
    return [h, bytes, Buffer.alloc((512 - bytes.length % 512) % 512)];
  }), Buffer.alloc(1024)]);
  const entry = (name: string, bytes: string) => ({ path: name, bytes: Buffer.byteLength(bytes), sha256: sha256(bytes), executable: false });
  const manifest = { schema: 'scenographist.worker-bundle/1', revision: 'toy-1', uncontrolled: { bootImage: 'fixture', driver: 'none' }, files: [entry('a.txt', 'A'), entry('b.txt', 'B')] };
  const pack = (m: unknown, files: [string, string][] = [['a.txt', 'A'], ['b.txt', 'B']]) => tar([['bundle.json', typeof m === 'string' ? m : canonicalJson(m)], ...files]);
  const review = (t: Buffer, revision: unknown = 'toy-1') => reviewBundle(t, { keyId: 'test-holder', signature: holder.sign(statementBytes(statementFor(t, revision as string))).toString('base64url') }, [holder.trusted]);

  test('a manifest that is altered, ambiguous or incomplete stays in quarantine, even when the trusted key signed it', async () => {
    assert.equal((await review(pack(manifest))).state, 'approvable');
    const text = canonicalJson(manifest), named = (name: string) => pack({ ...manifest, files: [entry('a.txt', 'A'), entry(name, 'B')].sort((a, b) => (a.path < b.path ? -1 : 1)) }, [['a.txt', 'A'], [name, 'B']]);
    const forged: Record<string, Buffer> = {
      'repeated key': pack(text.replace('"revision":"toy-1"', '"revision":"other","revision":"toy-1"')), 'escaped repeat of a key': pack(text.replace('"revision":"toy-1"', '"revis\\u0069on":"other","revision":"toy-1"')),
      'byte order mark': pack(`\ufeff${text}`), 'white space': pack(`${text}\n`), 'invalid text': tar([['bundle.json', Buffer.from([0x7b, 0xff, 0x7d])]]), 'no manifest': tar([['a.txt', 'A']]), 'null': pack('null'), 'array': pack('[]'),
      'unlisted file': pack(manifest, [['a.txt', 'A'], ['b.txt', 'B'], ['c.txt', 'C']]), 'missing file': pack(manifest, [['a.txt', 'A']]), 'swapped contents': pack(manifest, [['a.txt', 'B'], ['b.txt', 'A']]), 'second manifest': pack(manifest, [['a.txt', 'A'], ['b.txt', 'B'], ['bundle.json', text]]),
      'wrong length': pack({ ...manifest, files: [{ ...entry('a.txt', 'A'), bytes: 2 }, entry('b.txt', 'B')] }), 'fraction': pack({ ...manifest, files: [{ ...entry('a.txt', 'A'), bytes: 1.5 }, entry('b.txt', 'B')] }), 'text as length': pack({ ...manifest, files: [{ ...entry('a.txt', 'A'), bytes: '1' }, entry('b.txt', 'B')] }),
      'repeated file': pack({ ...manifest, files: [entry('a.txt', 'A'), entry('a.txt', 'A')] }),
      ...Object.fromEntries(['../b', 'b/../../c', '/etc/b', './b', 'b//c', 'b/', 'b\\c', 'b\nc', 'b c', 'b\u202etxt', '\u0431.txt', 'e\u0301.txt', 'b\0c', '\uff0e\uff0e/b', 'x'.repeat(100)].map(name => [`path ${JSON.stringify(name)}`, named(name)])),
    };
    for (const [name, bytes] of Object.entries(forged)) assert.equal((await review(bytes)).state, 'quarantined', name);
  });
  test('a manifest with values of the wrong type is a finding, not approvable and not a crash', async () => {
    const outcome = async (m: object, revision?: unknown) => review(pack(m), revision).then(r => r.state, (e: Error) => `crashed: ${e.message}`);
    assert.deepEqual({ revisionIsAList: await outcome({ ...manifest, revision: ['toy-1'] }, ['toy-1']), entryIsNull: await outcome({ ...manifest, files: [null] }), entryIsEmpty: await outcome({ ...manifest, files: [{}] }) },
      { revisionIsAList: 'quarantined', entryIsNull: 'quarantined', entryIsEmpty: 'quarantined' });
  });
  test('only the exact statement, signed by a trusted key that is not revoked, counts', async () => {
    const bytes = pack(manifest), statement = statementFor(bytes, 'toy-1'), raw = holder.sign(statementBytes(statement)), good = { keyId: 'test-holder', signature: raw.toString('base64url') };
    const check = (s: unknown, keys: unknown = [holder.trusted]) => signatureProblem(statement, s as BundleSignature, keys as TrustedKey[]);
    assert.equal(await check(good), null);
    const by = (other: Uint8Array, who = holder) => ({ keyId: 'test-holder', signature: who.sign(other).toString('base64url') });
    const wrong: unknown[] = [by(statementBytes(statement), stranger), { ...good, keyId: 'test-stranger' }, { ...good, keyId: ['test-holder'] }, { ...good, keyId: undefined }, {}, [], null,
      by(Buffer.from(sha256(bytes))), by(bytes), by(Buffer.from(JSON.stringify(statement))), by(statementBytes({ ...statement, revision: 'toy-2' })), by(statementBytes({ ...statement, bytes: 1 })),
      ...[raw.toString('hex'), raw.subarray(1).toString('base64url'), Buffer.concat([raw, Buffer.of(0)]).toString('base64url'), Buffer.concat([raw.subarray(32), raw.subarray(0, 32)]).toString('base64url'), Buffer.alloc(64).toString('base64url'), '', '\0', '💥', null, 7, {}].map(signature => ({ ...good, signature }))];
    for (const s of wrong) assert.notEqual(await check(s), null, JSON.stringify(s));
    const { publicKey } = holder.trusted;
    for (const keys of [[], [{ keyId: 'test-holder', publicKey: '' }], [{ keyId: 'test-holder', publicKey: publicKey.slice(1) }], [{ keyId: 'test-holder', publicKey: `${publicKey}AAAA` }], [{ keyId: 'test-holder' }], [{ keyId: 'test-holder', publicKey: stranger.trusted.publicKey }],
      [{ ...holder.trusted, revoked: true }], [holder.trusted, { ...holder.trusted, revoked: true }], [holder.trusted, { keyId: 'test-holder', publicKey: 'x', revoked: true }]]) assert.notEqual(await check(good, keys), null, JSON.stringify(keys));
  });
});

test('the service refuses a result signed for another attempt, node, bundle or outcome, and files of another kind', { timeout: 90_000 }, async () => {
  const fleet = await startFleetService();
  try {
    const source = Buffer.from('{"stage":"left"}'), a = await fleet.agent(), b = await fleet.agent(), control = new HttpControlPlane(SERVICE, fleet.wire);
    const claim = async (jobId: string, mediaType: string) => {
      const admitted = await fleet.admit(jobId, fleetAssignmentSchema.parse({ schema: 'scenographist.fleet-assignment/v1', device: 'cpu', recipe: { id: 'fixture.copy', version: '1' }, params: {}, inputs: [{ name: 'source', kind: 'scene-package', bytes: source.length, sha256: await sha256Hex(source) }],
        outputs: [{ name: 'copy', maxBytes: 64, mediaType }], limits: { wallClockMs: 15_000, scratchBytes: 1024 ** 2, inputBytes: 1024 } }), { source });
      assert.ok(admitted.ok, await admitted.text());
      const held = await control.claim(a.agent.identity!, a.agent.capabilities!);
      assert.equal(held?.jobId, jobId);
      return held!;
    };
    const key = a.agent.identity!.receiptKey!, nodeId = a.agent.identity!.nodeId;
    const post = async (at: { jobId: string; attemptId: string }, body: object, credential = a.agent.identity!.credential) =>
      (await fetch(`${fleet.address}/api/fleet/v1/attempts/${at.jobId}/${at.attemptId}/result`, { method: 'POST', headers: { authorization: `Bearer ${credential}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })).status;
    const first = await claim('first', 'application/json');
    await control.upload(a.agent.identity!, first, 'copy', source);
    const result: FleetResult = { status: 'succeeded', outputs: [{ name: 'copy', bytes: source.length, sha256: await sha256Hex(source) }] };
    const receipt = (held: typeof first, over = {}) => ({ schema: 'scenographist.fleet-receipt/v1' as const, nodeId, jobId: held.jobId, attemptId: held.attemptId, ...held.binding!, result, ...over });
    const signature = signReceipt(receipt(first), key);
    const forged = [undefined, '', signature.slice(1), `${signature}==`, Buffer.from(signature, 'base64url').toString('hex'), signReceipt(receipt(first), createReceiptKey()), signReceipt(receipt(first), b.agent.identity!.receiptKey!),
      ...[{ nodeId: b.agent.identity!.nodeId }, { attemptId: 'other' }, { jobId: 'other' }, { runtimeSha256: '0'.repeat(64) }, { assignmentSha256: '0'.repeat(64) }, { result: { status: 'failed', failure: 'recipe', outputs: [] } }, { result: { ...result, outputs: [{ ...result.outputs[0], bytes: 1 }] } }].map(over => signReceipt(receipt(first, over), key))];
    for (const [i, s] of forged.entries()) assert.ok([400, 422].includes(await post(first, { ...result, ...(s === undefined ? {} : { signature: s }) })), `signature ${i}`);
    assert.equal(await post(first, { ...result, signature }, b.agent.identity!.credential), 409);
    assert.equal(await post(first, { ...result, signature }), 200);
    // The accepted receipt of one attempt, sent for the next.
    const second = await claim('second', 'image/png');
    assert.equal(await post(second, { ...result, signature }), 422);
    await assert.rejects(control.upload(a.agent.identity!, second, 'copy', Buffer.alloc(65)), /413/);
    await assert.rejects(control.upload(a.agent.identity!, second, 'copy', Buffer.alloc(0)), /4\d\d/);
    await assert.rejects(control.upload(a.agent.identity!, second, 'other', source), /404/);
    await fleet.operate('job.cancel', 'second');
    const png = Buffer.from('89504e470d0a1a0a', 'hex'), wrong = [source, Buffer.from('GIF89a'), png.subarray(0, 7), Buffer.concat([Buffer.of(0), png]), Buffer.from('<svg onload="x"/>'), Buffer.from('PK\x03\x04')];
    for (const body of wrong) {
      // One file for each output of an attempt, so every body is its own job.
      const held = await claim(`kind-${wrong.indexOf(body)}`, 'image/png');
      await control.upload(a.agent.identity!, held, 'copy', body);
      const claimed: FleetResult = { status: 'succeeded', outputs: [{ name: 'copy', bytes: body.length, sha256: await sha256Hex(body) }] };
      assert.equal(await post(held, { ...claimed, signature: signReceipt(receipt(held, { result: claimed }), key) }), 422, body.toString('hex'));
      await fleet.operate('job.cancel', held.jobId);
    }
    assert.equal((await fleet.open('second', 'copy')).status, 404);
  } finally { await fleet.stop(); }
});
