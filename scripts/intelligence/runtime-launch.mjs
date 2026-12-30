// Starts the approved runtime and proves that it is the program that answers (SCENO-INT-34, #614).
//
// An admission pins files on disk. This turns them into one running process and keeps checking the link:
//
//   program    copied with its approved libraries into a private directory, hashed on the way, started from there
//   weights    hashed through an open file, and handed to the process as that same open file
//   process    our own child; its running image, and every file it runs code from, is approved or belongs to the system
//   endpoint   exactly one listener, and its socket belongs to that process
//
// check() repeats this before and after every question. Linux only, because it reads /proc. It downloads nothing and
// starts nothing that is not admitted. Contract: docs/intelligence/model-admission.md.
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants, existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { RuntimeRefused } from './local-runtime.mjs';
import { loopbackAdapter } from './loopback-runtime.mjs';
import { recordDigest } from './schemas.mjs';

const SETPRIV = '/usr/bin/setpriv';
const STARTING = 'runtime: it is still starting';
const NVIDIA_SMI = '/usr/bin/nvidia-smi';
const MiB = 1024 * 1024;
const run = promisify(execFile);
const refuse = (problem) => { throw new RuntimeRefused([problem]); };
/**
 * Changes with the file, its owner or its mode, but not always at once with its bytes: a program that already has the file
 * mapped can write to it unseen. So the bytes are hashed again by verify(), before a result counts.
 */
const identity = (s) => [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(':');

/** The arguments of llama-server. They are fixed here, so the admission's context, device and endpoint are what runs. */
export function serverArguments({ model, machine, runtime }) {
  const unix = runtime.endpoint.startsWith('unix:');
  const url = unix ? null : new URL(runtime.endpoint);
  return ['--model', '/proc/self/fd/3', '--alias', model.id,
    ...(unix ? ['--host', runtime.endpoint.slice('unix:'.length)] : ['--host', url.hostname.replace(/^\[|\]$/g, ''), '--port', url.port]),
    // `--fit off`: otherwise it may quietly use a smaller context than the admission names.
    '--ctx-size', String(machine.context), '--fit', 'off', '--parallel', '1',
    ...(machine.device === 'cpu' ? ['--device', 'none', '--n-gpu-layers', '0'] : ['--n-gpu-layers', 'all']),
    '--offline', '--no-ui', '--no-agent', '--no-slots', '--log-disable'];
}
/** Nothing is inherited: llama.cpp takes settings from LLAMA_ARG_*, and the loader takes code from LD_*. */
export function serverEnvironment({ machine }) {
  return { PATH: '/usr/bin:/bin', LANG: 'C', HOME: '/nonexistent', CUDA_DEVICE_ORDER: 'PCI_BUS_ID', CUDA_VISIBLE_DEVICES: machine.device === 'cpu' ? '' : machine.device.slice('gpu:'.length) };
}

/** Copy one approved file into the private directory. What is hashed is what is written. */
async function stage(from, to, sha256, label) {
  let source;
  try {
    source = await open(from, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch {
    refuse(`${label} is missing or is a link`);
  }
  const target = await open(to, 'wx', 0o500);
  try {
    if (!(await source.stat()).isFile()) refuse(`${label} is not a file`);
    const hash = createHash('sha256');
    for await (const chunk of source.createReadStream({ autoClose: false })) {
      hash.update(chunk);
      await target.writeFile(chunk);
    }
    if (hash.digest('hex') !== sha256) refuse(`${label} is not the approved one`);
    // Taken now: a change while the other files are copied must not become the baseline.
    return identity(await target.stat({ bigint: true }));
  } finally {
    await source.close();
    await target.close();
  }
}

// ---- reading /proc ---------------------------------------------------------------

const lines = (path) => readFileSync(path, 'utf8').split('\n').filter(Boolean);
const ADDRESS = { '127.0.0.1': '0100007F', '[::1]': '00000000000000000000000001000000' };

/** Every listening socket on the endpoint's port or path: { inode, exact }, where exact means the very address approved. */
export function listeners(endpoint, read = lines) {
  if (endpoint.startsWith('unix:')) {
    const path = endpoint.slice('unix:'.length);
    return read('/proc/net/unix').slice(1).map((line) => line.trim().split(/\s+/)).filter((f) => f[7] === path && Number.parseInt(f[3], 16) & 0x10000).map((f) => ({ inode: f[6], exact: true }));
  }
  const url = new URL(endpoint);
  const port = Number(url.port).toString(16).toUpperCase().padStart(4, '0');
  return ['/proc/net/tcp', '/proc/net/tcp6'].flatMap((file) => { try { return read(file).slice(1); } catch { return []; } })
    .map((line) => line.trim().split(/\s+/)).filter((f) => f[3] === '0A' && f[1].endsWith(`:${port}`))
    .map((f) => ({ inode: f[9], exact: f[1] === `${ADDRESS[url.hostname]}:${port}` }));
}
/** Every TCP or Unix socket that listens, on any port or path. */
const listening = () => new Set([...['/proc/net/tcp', '/proc/net/tcp6'].flatMap((file) => { try { return lines(file).slice(1).map((line) => line.trim().split(/\s+/)).filter((f) => f[3] === '0A').map((f) => f[9]); } catch { return []; } }),
  ...lines('/proc/net/unix').slice(1).map((line) => line.trim().split(/\s+/)).filter((f) => Number.parseInt(f[3], 16) & 0x10000).map((f) => f[6])]);
const socketsOf = (pid) => readdirSync(`/proc/${pid}/fd`).flatMap((fd) => {
  try { return /^socket:\[(\d+)\]$/.exec(readlinkSync(`/proc/${pid}/fd/${fd}`))?.[1] ?? []; } catch { return []; }
});
/** Files that the process runs code from. */
const codeFiles = (pid) => [...new Set(lines(`/proc/${pid}/maps`).map((line) => /^\S+ ..x. \S+ \S+ (\d+)\s+(.*)$/.exec(line)).filter((m) => m && m[1] !== '0').map((m) => m[2]))];

/**
 * Whether /proc/<pid>/stat shows a process that has ended: a zombie, or one the
 * kernel is ending (PF_EXITING). For a moment such a process still says "running",
 * while nothing about it can be read any more. The name before ")" may hold anything.
 */
export function hasEnded(stat) {
  const [state, , , , , , flags] = stat.slice(stat.lastIndexOf(') ') + 2).split(' ');
  return /^[ZX]/.test(state) || (Number(flags) & 0x4) !== 0;
}

/** Whether only root can change this file: it and every directory above it. */
function belongsToSystem(path) {
  try {
    for (let at = realpathSync(path); ; at = dirname(at)) {
      const stat = lstatSync(at);
      if (stat.uid !== 0 || (stat.mode & 0o022) !== 0) return false;
      if (at === dirname(at)) return true;
    }
  } catch {
    return false;
  }
}

/** Video memory held by a process, in bytes, from nvidia-smi's own table, or null when it does not list the process. */
export function gpuBytes(csv, pid) {
  const rows = String(csv).split('\n').map((line) => /^\s*(\d+)\s*,\s*(\d+)\s*$/.exec(line)).filter((m) => m && Number(m[1]) === pid);
  return rows.length ? rows.reduce((sum, m) => sum + Number(m[2]) * MiB, 0) : null;
}

// ---- launch ----------------------------------------------------------------------

/**
 * Starts the admitted runtime and waits until it is ready.
 *   gate          modelAdmission(): nothing starts while it has a blocker
 *   admission, registry, weightsRoot, runtimePath   as given to modelAdmission()
 *   readyMs       how long loading the weights may take
 * Returns { pid, adapter, admitted, verify(), receipt, gpuMemory(), stop() }. `admitted` is the gate's own check and check()
 * together. verify() hashes every approved file again; call it before a result counts.
 */
export async function launchRuntime({ gate, admission, registry, weightsRoot, runtimePath, readyMs = 300_000, gpuEveryMs = 1_000, nvidiaSmi = NVIDIA_SMI }) {
  if (process.platform !== 'linux') refuse('launch: only Linux can show which process answers');
  // The gate answers for one admission. Another one here would start what nobody approved, under that approval's name.
  if (gate.digest !== recordDigest(admission)) refuse('admission: not the one the gate checked');
  const blockers = gate.blockers();
  if (blockers.length) throw new RuntimeRefused(blockers);
  if (!existsSync(SETPRIV)) refuse(`launch: ${SETPRIV} is needed, so that the runtime ends when this process does`);
  const launcher = realpathSync(SETPRIV);
  const { runtime, model, machine } = admission;
  const entry = registry.models.find((m) => m.id === model.id && m.weights.sha256 === model.sha256);
  if (runtime.endpoint.startsWith('unix:')) {
    const path = runtime.endpoint.slice('unix:'.length);
    const parent = lstatSync(dirname(path), { throwIfNoEntry: false });
    if (!path.endsWith('.sock') || !parent?.isDirectory() || parent.uid !== process.getuid() || (parent.mode & 0o077) !== 0) refuse('endpoint: a socket ends in .sock and is in a private directory');
    if (lstatSync(path, { throwIfNoEntry: false })) refuse('endpoint: something is already there');
  }
  if (listeners(runtime.endpoint).length) refuse('endpoint: another program already listens there');

  const directory = mkdtempSync(join(realpathSync(tmpdir()), 'runtime-'));
  const program = join(directory, 'runtime');
  const staged = new Map([[program, runtime.sha256], ...Object.entries(runtime.libraries).map(([name, sha256]) => [join(directory, name), sha256])]);
  let weights;
  let child;
  let timer;
  const killGroup = () => { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* the whole group has ended */ } };
  const stop = async () => {
    clearInterval(timer);
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      const ended = new Promise((resolve) => { child.once('exit', resolve); });
      killGroup();
      await ended;
    }
    await weights?.close();
    weights = undefined;
    rmSync(directory, { recursive: true, force: true });
  };
  try {
    const stagedAs = new Map();
    for (const [path, sha256] of staged) stagedAs.set(path, await stage(path === program ? runtimePath : join(dirname(runtimePath), path.slice(directory.length + 1)), path, sha256, path === program ? 'runtime: the program' : `runtime: ${path.slice(directory.length + 1)}`));

    weights = await open(join(await realpath(weightsRoot), entry.weights.path), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const weightsAs = identity(await weights.stat({ bigint: true }));
    const digestOf = async (handle) => {
      const hash = createHash('sha256');
      for await (const chunk of handle.createReadStream({ autoClose: false, start: 0 })) hash.update(chunk);
      return hash.digest('hex');
    };
    if (await digestOf(weights) !== model.sha256) refuse('weights: not the approved ones');
    const verify = async () => {
      if (await digestOf(weights) !== model.sha256) refuse('weights: no longer the approved ones');
      for (const [path, sha256] of staged) if (createHash('sha256').update(readFileSync(path)).digest('hex') !== sha256) refuse('runtime: a file is no longer the approved one');
    };
    /** Hashing and loading take minutes. An approval taken back meanwhile stops the start. */
    const stillApproved = () => { const out = gate.blockers(); if (out.length) throw new RuntimeRefused(out); };
    stillApproved();

    const args = serverArguments(admission);
    const env = serverEnvironment(admission);
    // setpriv replaces itself with the program, so the process number stays the child's.
    child = spawn(SETPRIV, ['--pdeathsig', 'KILL', '--no-new-privs', '--', program, ...args], { cwd: directory, env, detached: true, stdio: ['ignore', 'ignore', 'ignore', weights.fd] });
    let failed = null;
    // A program that leaves a child behind and ends must not leave it running.
    child.once('exit', killGroup);
    child.once('error', () => { failed = 'runtime: it could not be started'; });
    const { pid } = child;
    const weightsFile = `/proc/self/fd/${weights.fd}`;
    const system = new Map();
    let socketAs = null;

    /** The process may have ended before Node has heard of it: its number is then still there, as a zombie. */
    const ended = () => {
      if (child.exitCode !== null || child.signalCode !== null) return true;
      try { return hasEnded(readFileSync(`/proc/${pid}/stat`, 'utf8')); } catch (error) { return error.code === 'ENOENT' || error.code === 'ESRCH'; }
    };
    /** What no longer holds, or an empty list. */
    const check = () => {
      if (failed || !pid) return [failed ?? 'runtime: it could not be started'];
      const out = ended() ? [] : inspect();
      // It can end between two readings; what they found then says nothing about it.
      return ended() ? ['runtime: the approved process has ended'] : out;
    };
    const inspect = () => {
      const out = [];
      try {
        const exe = readlinkSync(`/proc/${pid}/exe`);
        if (exe === launcher) return [STARTING];
        if (exe !== program) return ['runtime: the process is not running the approved program'];
        for (const [path, as] of stagedAs) if (identity(statSync(path, { bigint: true })) !== as) out.push('runtime: an approved file has changed');
        if (weights === undefined || identity(statSync(weightsFile, { bigint: true })) !== weightsAs) out.push('weights: the file has changed since it was checked');
        for (const path of codeFiles(pid)) {
          if (staged.has(path) || system.has(path)) continue;
          if (belongsToSystem(path)) system.set(path, createHash('sha256').update(readFileSync(path)).digest('hex'));
          else out.push(`runtime: it runs code from a file that is not approved: ${path}`);
        }
        const found = listeners(runtime.endpoint);
        const own = socketsOf(pid);
        if (found.length !== 1 || !found[0].exact || !own.includes(found[0].inode)) out.push('endpoint: the approved process is not the only one that listens there');
        else {
          if (runtime.endpoint.startsWith('unix:')) {
            // The system lists the path a socket was bound to. Another one can since have been moved there.
            const at = identity(lstatSync(runtime.endpoint.slice('unix:'.length), { bigint: true }));
            if ((socketAs ??= at) !== at) out.push('endpoint: another socket has taken its place');
          }
          // Only once the approved one was seen: it may begin to listen between these two readings.
          const all = listening();
          if (own.some((inode) => all.has(inode) && inode !== found[0].inode)) out.push('endpoint: the runtime also listens somewhere else');
        }
      } catch {
        out.push('runtime: the process cannot be inspected');
      }
      return out;
    };

    const admitted = (m, info) => { const out = gate.admitted(m, info); return out.length ? out : check(); };
    const adapter = loopbackAdapter({ endpoint: runtime.endpoint, name: runtime.name, version: runtime.version, admitted });
    const deadline = performance.now() + readyMs;
    for (;;) {
      stillApproved();
      // Nothing is sent before the listener is known to be this process.
      const problems = check();
      if (!problems.length) {
        try { await adapter.load(entry); break; } catch (error) { if (!(error instanceof RuntimeRefused)) throw error; }
      } else if (failed || child.exitCode !== null || child.signalCode !== null || problems.some((p) => p !== STARTING && !p.startsWith('endpoint: the approved process'))) throw new RuntimeRefused(problems);
      if (performance.now() > deadline) throw new RuntimeRefused(problems.length ? problems : ['runtime: it was not ready in time']);
      await sleep(100);
    }
    // The image in memory, not the file it came from.
    const image = createHash('sha256').update(readFileSync(`/proc/${pid}/exe`)).digest('hex');
    if (image !== runtime.sha256) refuse('runtime: the process is not running the approved program');
    await verify();

    const gpu = { peakBytes: null, samples: 0 };
    const sample = async () => {
      try {
        const bytes = gpuBytes((await run(nvidiaSmi, ['--query-compute-apps=pid,used_gpu_memory', '--format=csv,noheader,nounits'], { timeout: 10_000, env: { PATH: '/usr/bin:/bin' } })).stdout, pid);
        if (bytes !== null) { gpu.samples++; gpu.peakBytes = Math.max(gpu.peakBytes ?? 0, bytes); }
      } catch { /* no reading is not a reading of zero */ }
    };
    if (machine.device !== 'cpu') {
      await sample();
      timer = setInterval(sample, gpuEveryMs);
      timer.unref();
    }
    return {
      pid, adapter, admitted, verify, stop,
      gpuMemory: () => (machine.device === 'cpu' ? { peakBytes: null, reason: 'the runtime uses no GPU' }
        : gpu.samples ? { ...gpu, source: 'nvidia-smi' } : { peakBytes: null, reason: 'nvidia-smi is missing or does not list this process' }),
      receipt: () => ({ admission: gate.digest, program: image, libraries: { ...runtime.libraries }, weights: model.sha256, endpoint: runtime.endpoint, arguments: args,
        environment: env, systemFiles: Object.fromEntries([...system].sort(([a], [b]) => (a < b ? -1 : 1))) }),
    };
  } catch (error) {
    await stop();
    throw error;
  }
}
