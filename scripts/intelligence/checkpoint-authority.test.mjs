// Checkpoints held under another account (SCENO-INT-31, #611).
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, copyFileSync, cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { CheckpointAuthority } from './checkpoint-client.mjs';
import { TeamStore } from './team-store.mjs';

const PROGRAM = fileURLToPath(new URL('./checkpoint-authority.mjs', import.meta.url));
const rejects = (fn, code) => assert.throws(fn, { code });
const root = process.getuid?.() === 0;

function setup(t) {
  const base = mkdtempSync(join(tmpdir(), 'authority-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const dirs = Object.fromEntries(['held', 'seen', 'team'].map((name) => [name, join(base, name)]));
  for (const dir of Object.values(dirs)) mkdirSync(dir, { mode: 0o700 });
  const command = [process.execPath, PROGRAM, 'request', dirs.held];
  const open = (name = 'team', over = {}) => new CheckpointAuthority({ command, allowSameAccount: true, ...over }).checkpoint(name, dirs.seen);
  const run = (verb, input = '') => { const out = spawnSync(process.execPath, [PROGRAM, verb, dirs.held], { input, encoding: 'utf8' }); return { status: out.status, ...JSON.parse(out.stdout) }; };
  const save = (dir, to) => { rmSync(join(base, to), { recursive: true, force: true }); cpSync(dirs[dir], join(base, to), { recursive: true }); };
  const put = (from, dir) => { rmSync(dirs[dir], { recursive: true, force: true }); cpSync(join(base, from), dirs[dir], { recursive: true }); chmodSync(dirs[dir], 0o700); };
  return { base, dirs, command, open, run, save, put };
}

test('marks are kept, counted per name and joined to the one before', (t) => {
  const f = setup(t);
  assert.equal(f.open().read(), null);
  const mark = f.open();
  mark.write({ b: 1, a: null });
  mark.write({ a: 2, b: null });
  f.open('memory').write({ x: 1 });
  assert.deepEqual(f.open().read(), { a: 2, b: null });
  const { status: _, ...heads } = f.run('heads');
  assert.deepEqual(Object.entries(heads).map(([name, { seq }]) => [name, seq]), [['memory', 1], ['team', 2]]);
});

test('an authority that is put back or emptied is refused, and so is one that went on from an older copy', (t) => {
  const f = setup(t);
  f.open().write({ n: 1 });
  f.save('held', 'old-held');
  f.open().write({ n: 2 });
  const kept = JSON.stringify(f.run('heads'));
  f.put('old-held', 'held');
  rejects(() => f.open().read(), 'authority-restored');
  rejects(() => f.open().write({ n: 9 }), 'authority-restored');
  // Somebody without this side's files goes on from the older copy, past the number that was seen.
  f.save('seen', 'mine');
  rmSync(join(f.dirs.seen, 'team.seen.json'));
  for (const n of [3, 4, 5]) f.open().write({ n });
  f.put('mine', 'seen');
  rejects(() => f.open().read(), 'authority-restored');
  rmSync(f.dirs.held, { recursive: true });
  mkdirSync(f.dirs.held, { mode: 0o700 });
  rejects(() => f.open().read(), 'authority-restored');
  assert.equal(JSON.parse(kept).team.seq, 2);
});

test('the list the owner keeps finds a restore of everything on the machine', (t) => {
  const f = setup(t);
  f.open().write({ n: 1 });
  for (const dir of ['held', 'seen']) f.save(dir, `old-${dir}`);
  f.open().write({ n: 2 });
  const { status: _, ...heads } = f.run('heads');
  const kept = JSON.stringify(heads);
  f.open().write({ n: 3 });
  assert.deepEqual(f.run('check', kept), { status: 0, ok: true }, 'going on is fine');
  for (const dir of ['held', 'seen']) f.put(`old-${dir}`, dir);
  assert.deepEqual(f.open().read(), { n: 1 }, 'nothing on this machine can tell');
  assert.deepEqual(f.run('check', kept), { status: 1, ok: false, code: 'authority-restored' });
  for (const n of [4, 5, 6]) f.open().write({ n });
  assert.equal(f.run('check', kept).code, 'authority-restored', 'also after it went on');
});

test('of two writers that read the same mark one wins and the other changes nothing', (t) => {
  const f = setup(t);
  f.open().write({ n: 1 });
  const [a, b] = [f.open(), f.open()];
  a.read();
  b.read();
  a.write({ n: 'a' });
  rejects(() => b.write({ n: 'b' }), 'stale-checkpoint');
  assert.deepEqual(f.open().read(), { n: 'a' });
});

test('of eight writers at the same moment exactly one wins', async (t) => {
  const f = setup(t);
  let last = { seq: 0, head: null };
  for (let round = 1; round <= 3; round++) {
    const answers = await Promise.all(Array.from({ length: 8 }, async (_, i) => {
      const child = spawn(f.command[0], f.command.slice(1), { stdio: ['pipe', 'pipe', 'inherit'] });
      child.stdin.end(JSON.stringify({ name: 'team', op: 'write', seen: last, mark: `${round}-${i}` }));
      let out = '';
      for await (const chunk of child.stdout) out += chunk;
      return JSON.parse(out);
    }));
    const [won, ...more] = answers.filter((a) => a.ok);
    assert.deepEqual([more.length, won.seq], [0, round]);
    assert.ok(answers.every((a) => a.ok || a.code === 'stale-checkpoint'), JSON.stringify(answers));
    last = { seq: won.seq, head: won.head };
    assert.equal(f.run('heads').team.head, won.head, 'the winner is what is kept');
  }
  // The newest entry must follow the one before it.
  rmSync(join(f.dirs.held, 'team', readdirSync(join(f.dirs.held, 'team')).sort()[1]));
  assert.equal(f.run('heads').code, 'authority-damaged');
});

test('a damaged, open or missing directory, a bad request and a silent program are refused', (t) => {
  const f = setup(t);
  f.open().write({ n: 1 });
  f.open().write({ n: 2 });
  const file = join(f.dirs.held, 'team', readdirSync(join(f.dirs.held, 'team')).at(-1));
  const good = readFileSync(file, 'utf8');
  writeFileSync(file, good.replace('\\"n\\":2', '\\"n\\":7'));
  rejects(() => f.open().read(), 'authority-damaged');
  writeFileSync(file, good.slice(0, 20));
  rejects(() => f.open().read(), 'authority-damaged');
  writeFileSync(file, good);
  chmodSync(f.dirs.held, 0o750);
  rejects(() => f.open().read(), 'authority-directory');
  chmodSync(f.dirs.held, 0o700);
  for (const request of ['', '[]', '{"op":"read","name":"../x","seen":{"seq":0,"head":null}}', '{"op":"read","name":"team"}', '{"op":"drop","name":"team","seen":{"seq":0,"head":null}}']) assert.equal(f.run('request', request).code, 'authority-request', request);
  rejects(() => f.open().write({ big: 'x'.repeat(5_000) }), 'authority-request');
  rejects(() => f.open('team', { command: [process.execPath, '-e', '0'] }).read(), 'authority-unavailable');
  rejects(() => f.open('team', { command: ['/nonexistent'] }).read(), 'authority-unavailable');
  rejects(() => new CheckpointAuthority({ command: [] }), 'authority-command');
  assert.deepEqual(f.open().read(), { n: 2 });
});

test('the same account is refused unless a test asks for it', (t) => {
  const f = setup(t);
  rejects(() => f.open('team', { allowSameAccount: false }).read(), 'authority-same-account');
});

test('an authority killed while it writes holds the old mark or the new one', async (t) => {
  const f = setup(t);
  const rounds = Number(process.env.SUPERVISOR_KILLS ?? 8);
  f.open().write({ n: 0 });
  let landed = 0;
  let last = 0;
  // Its own start takes most of the time, so the kills are spread around the moment a full run needs.
  const started = performance.now();
  f.open().read();
  const usual = performance.now() - started;
  for (let i = 1; i <= rounds; i++) {
    const { team: seen } = f.run('heads');
    const child = spawn(f.command[0], f.command.slice(1), { stdio: ['pipe', 'ignore', 'ignore'] });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify({ op: 'write', name: 'team', seen, mark: JSON.stringify({ n: i }) }));
    await new Promise((resolve) => { setTimeout(resolve, usual * (0.6 + 0.6 * (i / rounds))); });
    child.kill('SIGKILL');
    if (child.exitCode === null && child.signalCode === null) await once(child, 'exit');
    const { n } = f.open().read();
    assert.ok(n === i || n === last, `${n} is neither ${last} nor ${i}`);
    if (n === i) landed++;
    last = n;
    f.open().write({ n: last }); // nothing to clean up by hand
  }
  t.diagnostic(`${landed} of ${rounds} writes had landed when the kill came`);
});

/** How to run a command as an account that is not this one, or null where that is impossible. */
function otherAccount() {
  const as = root ? ['/usr/bin/setpriv', '--reuid=65534', '--regid=65534', '--clear-groups'] : ['/usr/bin/sudo', '-n', '-u', 'nobody'];
  const out = spawnSync(as[0], [...as.slice(1), process.execPath, '-p', 'process.getuid()'], { cwd: '/', encoding: 'utf8' });
  return out.status === 0 && Number(out.stdout) !== process.getuid() ? as : null;
}

test('under its own account the marks survive a restore of everything the supervisor can write', (t) => {
  const as = otherAccount();
  if (!as) return t.skip('this machine has no second account to use');
  const f = setup(t);
  const place = mkdtempSync(join(tmpdir(), 'authority-other-'));
  const other = (...args) => spawnSync(as[0], [...as.slice(1), ...args], { cwd: '/', encoding: 'utf8' });
  const held = join(place, 'held');
  t.after(() => { other('/bin/rm', '-rf', held); rmSync(place, { recursive: true, force: true }); });
  const program = join(place, 'checkpoint-authority.mjs');
  copyFileSync(PROGRAM, program); // one file is the whole installation
  chmodSync(program, 0o644);
  chmodSync(place, 0o777);
  assert.equal(other('/bin/mkdir', '-m', '700', held).status, 0);
  chmodSync(place, 0o755);
  const authority = new CheckpointAuthority({ command: [...as, process.execPath, program, 'request', held] });
  const team = () => new TeamStore(f.dirs.team, { roster: {}, reviewOf: () => null, checkpoint: authority.checkpoint('team', f.dirs.seen) });
  team().create();
  for (const dir of ['team', 'seen']) f.save(dir, `old-${dir}`);
  // Any saved change will do: a mark for another state, as a claim makes.
  const mark = authority.checkpoint('team', f.dirs.seen);
  mark.write({ ...mark.read(), current: 'f'.repeat(64) });
  for (const dir of ['team', 'seen']) f.put(`old-${dir}`, dir);
  rejects(() => team().retire('run'), 'store-restored');
  rejects(() => team().create(), 'state-exists');
  // The supervisor's account cannot open the marks. Root can open everything, so a third account stands in for it.
  const outsider = root ? ['/usr/bin/setpriv', '--reuid=65533', '--regid=65533', '--clear-groups'] : [];
  for (const act of [['/bin/ls', held], ['/usr/bin/touch', join(held, 'x')], ['/bin/rm', '-rf', join(held, 'team')]]) {
    const [cmd, ...args] = [...outsider, ...act];
    assert.notEqual(spawnSync(cmd, args, { cwd: '/' }).status, 0, act.join(' '));
  }
});
