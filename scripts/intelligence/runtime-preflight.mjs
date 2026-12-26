#!/usr/bin/env node
// Is this account and its surroundings fit to run an approved runtime? (SCENO-INT-34, #614)
//
// runtime-launch.mjs proves which program answers. It can't prove what else that account could do. This looks, before
// a run, at the account, the network and the files. It changes nothing, starts nothing and opens no connection.
//
//   node scripts/intelligence/runtime-preflight.mjs --weights ./models --runtime /path/to/llama-server
// Exit 0 when nothing was found, 1 when something was, 2 for unusable input. See docs/intelligence/runtime-verification.md.
import { accessSync, constants, lstatSync, readdirSync, readFileSync, readlinkSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';

/** Settings that make node or the loader run other code. The launcher clears them for the runtime, not for itself. */
const INJECTING = /^(LD_|NODE_OPTIONS$|NODE_PATH$|NODE_EXTRA_CA_CERTS$|OPENSSL_)/;
const field = (status, name) => new RegExp(`^${name}:\\s*(.*)$`, 'm').exec(status)?.[1].trim().split(/\s+/) ?? [];

/** Every problem in the facts. A fact that could not be read is a problem, never a pass. */
export function preflight(facts) {
  const out = [];
  const known = (value, name) => { if (value === null || value === undefined) out.push(`${name}: it could not be read`); return value !== null && value !== undefined; };
  if (facts.platform !== 'linux') return ['platform: only Linux can be checked'];
  if (known(facts.uids, 'account') && facts.uids.some((uid) => uid === 0)) out.push('account: it is root');
  if (known(facts.gids, 'groups') && facts.gids.includes(0)) out.push('groups: it is in the root group');
  if (known(facts.capabilities, 'capabilities') && facts.capabilities.some((set) => !/^0+$/.test(set))) out.push('capabilities: it has some, and needs none');
  if (known(facts.others, 'processes') && facts.others.length) out.push(`processes: ${facts.others.length} others run under this account and could change the run`);
  if (known(facts.interfaces, 'network') && facts.interfaces.some((name) => name !== 'lo')) out.push(`network: the runtime could reach ${facts.interfaces.filter((name) => name !== 'lo').join(', ')}`);
  if (known(facts.environment, 'environment')) for (const name of facts.environment.filter((item) => INJECTING.test(item))) out.push(`environment: ${name} is set`);
  for (const [name, writable] of Object.entries(facts.writable ?? {})) if (known(writable, name) && writable) out.push(`${name}: this account can change it`);
  return out;
}

const attempt = (read) => { try { return read(); } catch { return null; } };
const canWrite = (path) => { try { accessSync(path, constants.W_OK); return true; } catch (error) { if (['EACCES', 'EROFS', 'EPERM'].includes(error.code)) return false; throw error; } };
/**
 * Whether this account can change a file, or swap it by way of a directory or link on the way there. The path is
 * walked as the system does it, since `..` after a link means the parent of where the link leads. In a directory such
 * as /tmp, which everyone may write to and has the sticky bit, only the owner of an entry can move that entry.
 */
const changeable = (path) => {
  const mine = (at) => lstatSync(at).uid === process.getuid();
  const open = (at) => mine(at) || (canWrite(at) && !(statSync(at).mode & 0o1000));
  const left = (isAbsolute(path) ? path : `${process.cwd()}/${path}`).split('/');
  let at = '/';
  let links = 0;
  statSync(path); // what isn't there can't be judged
  if (open(at)) return true;
  while (left.length) {
    const name = left.shift();
    if (name === '' || name === '.') continue;
    if (name === '..') { at = dirname(at); continue; }
    const next = join(at, name);
    if (open(next)) return true;
    if (!lstatSync(next).isSymbolicLink()) { at = next; continue; }
    if (++links > 40) return true;
    const target = readlinkSync(next);
    if (isAbsolute(target)) at = '/';
    left.unshift(...target.split('/'));
  }
  return canWrite(at);
};
/** A file, or everything in a directory. */
const anyChangeable = (path) => changeable(path) || (statSync(path).isDirectory() && readdirSync(path, { recursive: true }).some((name) => changeable(`${path}/${name}`)));

/** Processes of this account, without this one and those that started it. */
function others(uid) {
  const parents = new Set();
  const status = (pid) => readFileSync(`/proc/${pid}/status`, 'utf8');
  for (let pid = process.pid; pid > 0;) { parents.add(pid); pid = Number(field(status(pid), 'PPid')[0]); }
  return readdirSync('/proc').filter((name) => /^\d+$/.test(name) && !parents.has(Number(name))).map(Number)
    .filter((pid) => { try { return field(status(pid), 'Uid').map(Number).includes(uid); } catch (error) { if (['ENOENT', 'ESRCH'].includes(error.code)) return false; throw error; } });
}

export function gather({ weights, runtime, environment = process.env }) {
  const status = attempt(() => readFileSync('/proc/self/status', 'utf8'));
  return {
    platform: process.platform,
    uids: status && field(status, 'Uid').map(Number),
    gids: status && [...field(status, 'Gid'), ...field(status, 'Groups')].filter(Boolean).map(Number),
    capabilities: status && ['CapInh', 'CapPrm', 'CapEff', 'CapAmb'].map((name) => field(status, name)[0] ?? '?'),
    others: attempt(() => others(process.getuid())),
    interfaces: attempt(() => readFileSync('/proc/net/dev', 'utf8').split('\n').slice(2).filter(Boolean).map((line) => line.split(':')[0].trim())),
    environment: Object.keys(environment),
    writable: { weights: attempt(() => anyChangeable(weights)), runtime: attempt(() => [runtime, ...readdirSync(dirname(runtime)).filter((name) => name.includes('.so')).map((name) => `${dirname(runtime)}/${name}`)].some(changeable)) },
  };
}

export function main(argv) {
  const option = (name) => { const at = argv.indexOf(`--${name}`); return at < 0 ? undefined : argv[at + 1]; };
  const [weights, runtime] = [option('weights'), option('runtime')];
  if (!weights || !runtime) { console.error('usage: runtime-preflight.mjs --weights <file or directory> --runtime <program>'); return 2; }
  const problems = preflight(gather({ weights, runtime }));
  console.log(problems.length ? problems.join('\n') : 'Nothing was found that should stop a run. This approves nothing.');
  return problems.length ? 1 : 0;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main(process.argv.slice(2));
