/**
 * #447: a second look at the CPU bundle by someone who did not write it. It
 * checks the tar with tar and sha256sum instead of the repo's own reader, starts
 * damaged installs through their real launcher, and asks the real Worker in
 * local emulation to enrol them. CPU only, loopback only; keys live in memory.
 *
 * Tests marked `todo` describe protection that is still missing. They run and
 * report, but do not fail the suite. Remove the mark with the fix.
 */
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { generateKeyPairSync, sign } from 'node:crypto';
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { bundleDigest } from '../agent/capabilities';
import { startFleetService } from '../agent/testing/fleet-service';
import { fakeProbes, tempConfig } from '../agent/testing/harness';
import { bundleProblems, type BundleManifest } from './bundle';
import { assemble, lockedPackages, packageFiles } from './bundle-pack';
import { signatureProblem, statementBytes, statementFor } from './bundle-review';
import { canonicalJson, sha256 } from './canonical';

const repo = path.resolve(import.meta.dirname, '../..'), lock = JSON.parse(readFileSync(path.join(repo, 'package-lock.json'), 'utf8'));
type Bundle = Awaited<ReturnType<typeof assemble>>;
let dir: string, root: string, bundle: Bundle, again: Bundle, config: string;

/** The same inputs from another folder, with other times, modes, order, time zone and working folder. */
async function rebuildElsewhere(packages: Parameters<typeof assemble>[0]['packages']): Promise<Bundle> {
  const copy = path.join(dir, 'elsewhere'), cwd = process.cwd(), zone = process.env.TZ, mask = process.umask(0o077);
  try {
    process.env.TZ = 'Pacific/Kiritimati';
    process.chdir(dir);
    for (const folder of ['shared', 'native']) cpSync(path.join(repo, folder), path.join(copy, folder), { recursive: true });
    for (const name of readdirSync(copy, { recursive: true, encoding: 'utf8' })) utimesSync(path.join(copy, name), 1, 1);
    return await assemble({ repo: copy, revision: 'independent', node: readFileSync(process.execPath), nodeLicense: Buffer.from('fixture'),
      packages: packages.map(p => ({ ...p, files: new Map([...p.files].reverse()) })) });
  } finally { process.umask(mask); process.chdir(cwd); if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; }
}
before(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'bundle-independent-'));
  root = path.join(dir, 'installed');
  config = path.join(dir, 'agent.json');
  const packages = await Promise.all(lockedPackages(lock).map(async p => ({ ...p, files: await packageFiles(path.join(repo, 'node_modules', p.name)) })));
  bundle = await assemble({ revision: 'independent', node: readFileSync(process.execPath), nodeLicense: Buffer.from('fixture'), packages });
  again = await rebuildElsewhere(packages);
  writeFileSync(`${root}.tar`, bundle.tar);
  mkdirSync(root);
  execFileSync('tar', ['-xf', `${root}.tar`, '-C', root, '--no-same-owner']);
  writeFileSync(config, JSON.stringify(await tempConfig({ environment: 'test', pool: 'local', slots: 1 })));
});
after(() => rmSync(dir, { recursive: true, force: true }));

test('the real bundle has the same bytes from another folder, time zone, file order, file times and modes', () => {
  assert.ok(bundle.bytes > 100 * 1024 * 1024, 'this is the whole bundle, with Node');
  assert.equal(Buffer.compare(bundle.tar, again.tar), 0);
});

test('tar and sha256sum agree with the manifest: every file is listed, plain, unowned and unchanged', () => {
  const files = (JSON.parse(readFileSync(path.join(root, 'bundle.json'), 'utf8')) as BundleManifest).files;
  const listed = execFileSync('tar', ['--numeric-owner', '--full-time', '--utc', '-tvf', `${root}.tar`], { encoding: 'utf8' }).trim().split('\n').map(line => line.split(/\s+/));
  assert.deepEqual(listed.map(entry => entry[5]), ['bundle.json', ...files.map(f => f.path)]);
  const mode = new Map(files.map(f => [f.path, f.executable ? '-rwxr-xr-x' : '-rw-r--r--']));
  for (const [seen, owner, , date, , name, ...rest] of listed) assert.deepEqual([seen, owner, date, rest], [mode.get(name) ?? '-rw-r--r--', '0/0', '1970-01-01', []], name);
  const onDisk = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter(name => !lstatSync(path.join(root, name)).isDirectory());
  assert.deepEqual(onDisk.sort(), ['bundle.json', ...files.map(f => f.path)].sort());
  execFileSync('sha256sum', ['--check', '--strict', '--quiet'], { cwd: root, input: files.map(f => `${f.sha256}  ${f.path}\n`).join('') });
  assert.equal(execFileSync('sha256sum', [`${root}.tar`], { encoding: 'utf8' }).slice(0, 64), bundle.sha256);
});

/** Starts the installed agent as a node would. `Not enrolled` means that it passed the check of its own files. */
const start = (env: Record<string, string> = {}, cwd = '/') => new Promise<string>(done => execFile(path.join(root, 'bin/agent'), ['--config', config, '--run'],
  { cwd, env: { PATH: '/usr/bin:/bin', TMPDIR: dir, ...env }, timeout: 20_000 }, (error, out, err) => { assert.equal(error?.code, 1, out + err); done(out + err); }));
const at = (name: string) => path.join(root, name), notice = 'licenses/node.txt';
/** Makes one change, runs `check`, and puts the file or folder back. */
async function changed(name: string, change: () => void, check: () => Promise<void>) {
  const kept = path.join(mkdtempSync(path.join(dir, 'kept-')), 'it'), existed = existsSync(at(name));
  if (existed) cpSync(at(name), kept, { recursive: true });
  try { change(); await check(); }
  finally { rmSync(at(name), { recursive: true, force: true }); if (existed) renameSync(kept, at(name)); }
}

test('a damaged install does not start, and says which file is wrong', { timeout: 60_000 }, async () => {
  assert.match(await start(), /Not enrolled/);
  const refused = (name: string, change: () => void, reason: RegExp) => changed(name, change, async () => assert.match(await start(), reason));
  await refused(notice, () => rmSync(at(notice)), /Not starting: .*licenses\/node\.txt is missing/);
  const twin = path.join(dir, 'twin.txt'), folder = path.join(dir, 'twin-folder');
  cpSync(at(notice), twin); cpSync(at('licenses'), folder, { recursive: true });
  await refused(notice, () => { rmSync(at(notice)); symlinkSync(twin, at(notice)); }, /Not starting: .*licenses\/node\.txt is not part of the bundle/);
  await refused('licenses', () => { rmSync(at('licenses'), { recursive: true }); symlinkSync(folder, at('licenses')); }, /Not starting: .*licenses is not part of the bundle/);
  await refused('native/package.json', () => writeFileSync(at('native/package.json'), '{"type":"module"}'), /Not starting: .*native\/package\.json is not part of the bundle/);
  await refused('native/node_modules', () => { mkdirSync(at('native/node_modules/zod'), { recursive: true }); writeFileSync(at('native/node_modules/zod/index.js'), ''); }, /Not starting: .*zod\/index\.js is not part of the bundle/);
  await refused('bundle.json', () => writeFileSync(at('bundle.json'), '{'), /Not starting: Installed bundle/);
  await refused('bundle.json', () => writeFileSync(at('bundle.json'), JSON.stringify({ ...bundle.manifest, files: bundle.manifest.files.slice(1) })), /Not starting: .*is not part of the bundle/);
  assert.match(await start(), /Not enrolled/);
});

test('a changed file with a matching manifest gets another digest, and the service enrols only the approved one', { timeout: 60_000 }, async () => {
  const fleet = await startFleetService(bundle.sha256), enrol = () => fleet.agent({ probes: { ...fakeProbes, digest: () => bundleDigest(root) } });
  try {
    assert.ok((await enrol()).agent.identity);
    const other = Buffer.from('changed'), files = bundle.manifest.files.map(f => (f.path === notice ? { ...f, bytes: other.length, sha256: sha256(other) } : f));
    await changed('bundle.json', () => writeFileSync(at('bundle.json'), canonicalJson({ ...bundle.manifest, files })), () => changed(notice, () => writeFileSync(at(notice), other), async () => {
      const digest = await bundleDigest(root);
      assert.ok(digest.state === 'available' && digest.value !== `sha256:${bundle.sha256}`);
      await assert.rejects(enrol(), /refused the identity/);
    }));
    assert.equal((await fleet.operate('release.withdraw', bundle.sha256)).status, 200);
    await assert.rejects(enrol(), /refused the identity/);
    assert.equal((await fleet.operate('release.approve', bundle.sha256)).status, 409, 'a withdrawn digest cannot come back');
    await assert.rejects(enrol(), /refused the identity/);
  } finally { await fleet.stop(); }
});

test('a signature covers every field of the statement, and a malformed one is refused, not an error', () => {
  const { privateKey } = generateKeyPairSync('ed25519'), trusted = { keyId: 'memory-only', publicKey: privateKey.export({ format: 'jwk' }).x! };
  const statement = statementFor(bundle.tar, 'independent'), signature = { keyId: 'memory-only', signature: sign(null, statementBytes(statement), privateKey).toString('base64url') };
  assert.equal(signatureProblem(statement, signature, [trusted]), null);
  for (const change of [{ bundleSha256: '0'.repeat(64) }, { bytes: statement.bytes + 1 }, { revision: 'later' }, { schema: 'another/1' as typeof statement.schema }])
    assert.match(signatureProblem({ ...statement, ...change }, signature, [trusted])!, /does not match/, JSON.stringify(change));
  const cut = signature.signature.slice(0, -4);
  for (const bad of [{ signature: '' }, { signature: cut }, { signature: undefined as unknown as string }, { keyId: 'MEMORY-ONLY' }, { keyId: '' }]) assert.ok(signatureProblem(statement, { ...signature, ...bad }, [trusted]), JSON.stringify(bad));
  assert.match(signatureProblem(statement, signature, [{ ...trusted, publicKey: 'short' }])!, /cannot be checked/);
});

test('a manifest cannot use a path that a shell or tar reads in another way', () => {
  const one = (name: string) => bundleProblems({ ...bundle.manifest, files: [{ ...bundle.manifest.files[0], path: name }] });
  assert.deepEqual(one('a/b'), []);
  for (const name of ['a\nb', 'a b', 'a\0b', 'a\\..\\b', 'a/', 'a/..', '~/a/../b', 'é']) assert.ok(one(name).length, JSON.stringify(name));
});

/** Asked of the kernel, not of the agent's own probe: with that, broken isolation would look like a machine that has none. */
const canIsolate = () => {
  try {
    execFileSync('unshare', ['--user', '--map-root-user', '--mount', '--net', '--ipc', '--pid', '--fork', 'sh', '-c',
      'mount --make-rprivate / && mount -t proc proc /proc && mount -t tmpfs tmpfs /tmp && unshare --user --map-user=65534 --map-group=65534 true'], { stdio: 'ignore' });
    return true;
  } catch { return false; }
};
/** Runs a script as a recipe of the installed bundle and returns what it found, or null where this machine cannot isolate. */
async function asRecipe(script: string, ...args: string[]): Promise<Record<string, unknown> | null> {
  const { recipeCommand, RECIPE_ENV } = await import(path.join(root, 'native/agent/isolation.ts')) as typeof import('../agent/isolation');
  const places = await tempConfig({ recipeIsolation: 'required' }), work = path.join(places.scratchRoot, 'attempt'), file = path.join(dir, 'recipe.mjs');
  if (!canIsolate()) return null;
  mkdirSync(path.dirname(places.identityFile), { recursive: true });
  mkdirSync(work, { recursive: true });
  writeFileSync(places.identityFile, 'credential');
  writeFileSync(file, `import fs from 'node:fs'; import net from 'node:net'; import os from 'node:os';
    const [root, identity, ...args] = process.argv.slice(2), can = f => { try { f(); return true; } catch { return false; } };
    const reach = path => new Promise(r => { const s = net.connect({ path }); s.on('connect', () => { s.destroy(); r(true); }); s.on('error', () => r(false)); });
    console.log(JSON.stringify(${script}));`);
  const { file: program, args: rest } = recipeCommand(places, work, [at('bin/node'), file, root, places.identityFile, ...args]);
  return new Promise((done, fail) => execFile(program, rest, { cwd: work, env: RECIPE_ENV(work), timeout: 20_000 }, (error, out) => (error ? fail(error) : done(JSON.parse(out)))));
}

test('a recipe of the installed bundle has no interface, no credential and cannot change the bundle', async t => {
  const seen = await asRecipe(`{ interfaces: Object.keys(os.networkInterfaces()), credential: can(() => fs.readFileSync(identity)), changes: can(() => fs.appendFileSync(root + '/shared/fleet.ts', '')),
    adds: can(() => fs.writeFileSync(root + '/extra', '')), secrets: Object.keys(process.env).filter(k => /SCENOGRAPHIST|NODE/.test(k)), root: can(() => process.setuid(0)) }`);
  if (!seen) return t.skip('this machine has no user namespaces; the agent refuses to start there');
  assert.deepEqual(seen, { interfaces: [], credential: false, changes: false, adds: false, secrets: [], root: false });
});

test('a recipe cannot read private files of the agent\'s user or use a socket file', { todo: 'only the state folders are hidden; a recipe keeps the file rights of the user who runs the agent' }, async t => {
  const socket = path.join(dir, 'service.sock'), server = createServer(s => s.destroy()), secret = path.join(dir, 'private.txt');
  writeFileSync(secret, 'private', { mode: 0o600 });
  await new Promise<void>(done => server.listen(socket, done));
  try {
    const seen = await asRecipe('{ file: can(() => fs.readFileSync(args[0])), socket: await reach(args[1]) }', secret, socket);
    if (!seen) return t.skip('this machine has no user namespaces');
    assert.deepEqual(seen, { file: false, socket: false });
  } finally { server.close(); }
});

test('the agent runs no code from outside the bundle', { todo: 'tsx reads its cache and tsconfig.json from outside the bundle, and Node reads NODE_OPTIONS' }, async () => {
  const outside = path.join(dir, 'outside'), cache = path.join(dir, `tsx-${process.geteuid!()}`), ran: string[] = [];
  mkdirSync(outside);
  writeFileSync(path.join(outside, 'zod.mjs'), `export * from ${JSON.stringify(at('node_modules/zod/index.js'))}; console.log('OUTSIDE');`);
  writeFileSync(path.join(outside, 'tsconfig.json'), '{"compilerOptions":{"baseUrl":".","paths":{"zod":["./zod.mjs"]}}}');
  const attempt = async (name: string, output: Promise<string>) => { if ((await output).includes('OUTSIDE')) ran.push(name); };
  await attempt('tsconfig.json in the working folder', start({}, outside));
  await attempt('NODE_OPTIONS', start({ NODE_OPTIONS: '--import=data:text/javascript,console.log(%22OUTSIDE%22)' }));
  await start(); // Fills the cache.
  for (const name of existsSync(cache) ? readdirSync(cache) : []) {
    const entry = JSON.parse(readFileSync(path.join(cache, name), 'utf8')) as { code: string };
    writeFileSync(path.join(cache, name), JSON.stringify({ ...entry, code: `console.log("OUTSIDE");${entry.code}` }));
  }
  try { await attempt('changed tsx cache', start()); } finally { rmSync(cache, { recursive: true, force: true }); }
  assert.deepEqual(ran, []);
});
