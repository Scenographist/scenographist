/** Strict offline runner for a trusted fixture interpreter under Linux Bubblewrap. */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants, closeSync, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const BWRAP = '/usr/bin/bwrap';
const MAX_FILES = 256;
const MAX_FILE = 1_048_576;
const MAX_PROJECTION = 16 * MAX_FILE;
const MAX_OUTPUT = 262_144;
const SYSTEM_LIBRARY_PATHS = ['/lib', '/lib64', '/usr/lib', '/usr/lib64'];

function plan(directory, argv) {
  return [
    '--unshare-user', '--unshare-net', '--unshare-pid', '--unshare-ipc', '--unshare-uts',
    '--disable-userns', '--cap-drop', 'ALL', '--die-with-parent', '--new-session', '--clearenv',
    '--info-fd', '3', '--dev', '/dev', '--proc', '/proc',
    ...SYSTEM_LIBRARY_PATHS.flatMap((path) => ['--ro-bind-try', path, path]),
    '--dir', '/runtime', '--ro-bind', realpathSync(process.execPath), '/runtime/node',
    '--ro-bind', directory, '/project',
    '--size', '16777216', '--tmpfs', '/tmp', '--chdir', '/project',
    '--setenv', 'HOME', '/tmp', '--setenv', 'TMPDIR', '/tmp',
    '--setenv', 'LANG', 'C', '--setenv', 'TZ', 'UTC', '--setenv', 'PATH', '/runtime',
    '--', '/runtime/node', ...argv.slice(1),
  ];
}

function start(directory, argv, timeoutMs) {
  return spawnSync(BWRAP, plan(directory, argv), {
    stdio: ['ignore', 'pipe', 'pipe', 'pipe'], env: {}, timeout: timeoutMs,
    maxBuffer: MAX_OUTPUT, killSignal: 'SIGKILL', shell: false,
  });
}

function started(result) {
  try {
    const info = JSON.parse(result.output[3].toString());
    return Number.isSafeInteger(info['child-pid']) && info['child-pid'] > 0;
  } catch {
    return false;
  }
}

/** Proves that the installed host backend can launch the exact bounded profile. */
export function strictIsolationAvailable() {
  if (process.platform !== 'linux') return false;
  const directory = mkdtempSync(join(tmpdir(), 'sceno-probe-'));
  try {
    const binary = lstatSync(BWRAP);
    if (!binary.isFile() || binary.uid !== 0 || (binary.mode & 0o6022) !== 0) return false;
    const result = start(directory, [process.execPath, '--version'], 5_000);
    return started(result) && result.status === 0;
  } catch {
    return false;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

/** Copy approved regular files into a separate read-only mount. */
export function copyPublicProjection(root, directory, files) {
  root = realpathSync(root);
  if (!Array.isArray(files) || files.length === 0 || files.length > MAX_FILES || new Set(files).size !== files.length)
    throw new Error('invalid public file allowlist');
  const entries = [];
  let total = 0;
  for (const file of [...files].sort()) {
    const pieces = typeof file === 'string' ? file.split('/') : [];
    if (!pieces.length || pieces.length > 24 || !pieces.every((piece) => /^[A-Za-z0-9_@+-][A-Za-z0-9_.@+-]{0,127}$/.test(piece)))
      throw new Error('invalid public path');
    let current = root;
    for (const part of pieces) {
      current = join(current, part);
      if (lstatSync(current).isSymbolicLink()) throw new Error('public file passes through a link');
    }
    if (realpathSync(current) !== current) throw new Error('public file path changed');
    const fd = openSync(current, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_FILE || total + stat.size > MAX_PROJECTION)
        throw new Error('unsafe or oversized public file');
      const bytes = Buffer.alloc(stat.size + 1);
      let count = 0;
      while (count < bytes.length) {
        const read = readSync(fd, bytes, count, bytes.length - count, null);
        if (read === 0) break;
        count += read;
      }
      if (count !== stat.size || fstatSync(fd).mtimeMs !== stat.mtimeMs) throw new Error('public file changed while copying');
      const out = join(directory, file);
      mkdirSync(dirname(out), { recursive: true, mode: 0o700 });
      writeFileSync(out, bytes.subarray(0, count), { flag: 'wx', mode: 0o400 });
      total += count;
      entries.push([file, createHash('sha256').update(bytes.subarray(0, count)).digest('hex')]);
    } finally {
      closeSync(fd);
    }
  }
  return createHash('sha256').update(JSON.stringify(entries)).digest('hex');
}

/** No fallback to the host. An unavailable setup produces a refused result. */
export function runStrictCommand(argv, { root, files, timeoutMs }) {
  if (!Array.isArray(argv) || argv[0] !== process.execPath || argv.length < 2 || argv.length > 32 ||
    !argv.every((value) => typeof value === 'string' && value.length <= 1024 && !value.includes('\0')) ||
    !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 600_000)
    return { refused: 'invalid trusted fixture command' };
  if (!strictIsolationAvailable()) return { refused: 'filesystem and network isolation are unavailable' };
  const directory = mkdtempSync(join(tmpdir(), 'sceno-projection-'));
  try {
    const projectionDigest = copyPublicProjection(root, directory, files);
    const result = start(directory, argv, timeoutMs);
    if (!started(result)) return { refused: 'filesystem and network sandbox did not start' };
    if (result.error || result.signal) return { refused: 'isolated command timed out or exceeded output limits' };
    return {
      exitCode: result.status,
      stdout: result.stdout,
      stderr: result.stderr,
      isolation: { filesystem: 'read-only-projection', network: 'namespace' },
      projectionDigest,
    };
  } catch {
    return { refused: 'could not build the isolated public snapshot' };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
