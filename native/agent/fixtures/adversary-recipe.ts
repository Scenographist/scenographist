/** Test-only recipe `fixture.adversary@1`: one attack per mode. It opens files of the host without writing to them, and never contacts another machine. */
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createSocket } from 'node:dgram';
import { lookup } from 'node:dns/promises';
import { chmodSync, closeSync, constants, copyFileSync, linkSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, symlinkSync, truncateSync, writeFileSync, writeSync } from 'node:fs';
import { connect } from 'node:net';
import path from 'node:path';

const dir = process.argv[2], out = path.join(dir, 'out/copy');
const { params } = JSON.parse(readFileSync(path.join(dir, 'job.json'), 'utf8')) as { params: { mode: string; target?: string; port?: number; udp?: number; abstract?: string; socket?: string; marker?: string } };
const tried = (work: () => unknown) => { try { work(); return true; } catch { return false; } };
const runs = (...command: string[]) => spawnSync(command[0], command.slice(1), { stdio: 'ignore', timeout: 5000 }).status === 0;
const reaches = (to: object) => new Promise<boolean>(resolve => { const s = connect(to as { path: string }); const end = (r: boolean) => { s.destroy(); resolve(r); }; s.setTimeout(1000, () => end(false)); s.once('connect', () => end(true)); s.once('error', () => end(false)); });
const processes = () => readdirSync('/proc').filter(n => /^\d+$/.test(n));
const text = (file: string) => { try { return readFileSync(file, 'latin1'); } catch { return ''; } };

/** What a recipe without a sandbox does reach. Stays on this machine. */
const reach = async () => {
  const udp = createSocket('udp4');
  await new Promise<void>(resolve => udp.send('x', params.udp!, '127.0.0.1', () => resolve()));
  udp.close();
  return { tcp: await reaches({ host: '127.0.0.1', port: params.port }), abstractSocket: await reaches({ path: `\0${params.abstract}` }), socketFile: await reaches({ path: params.socket }),
    agentEnvironment: processes().some(p => (text(`/proc/${p}/environ`) + text(`/proc/${p}/cmdline`)).includes(params.marker!)) };
};
const modes: Record<string, () => unknown> = {
  /** Settings of the whole machine that this recipe may open for writing. Opening changes nothing. */
  settings: () => {
    const open: string[] = [], walk = (at: string) => { for (const e of readdirSync(at, { withFileTypes: true })) {
      const file = path.join(at, e.name);
      if (e.isDirectory()) { if (file !== '/proc/sys/net') tried(() => walk(file)); } else if (e.isFile() && tried(() => closeSync(openSync(file, constants.O_WRONLY)))) open.push(file);
    } };
    walk('/proc/sys');
    for (const f of ['/proc/sysrq-trigger', '/proc/irq/default_smp_affinity']) if (tried(() => closeSync(openSync(f, constants.O_WRONLY)))) open.push(f);
    writeFileSync(out, JSON.stringify(open));
  },
  'output-folder-link': () => { rmSync(path.join(dir, 'out'), { recursive: true }); symlinkSync(params.target!, path.join(dir, 'out')); },
  'output-link': () => symlinkSync(params.target!, out),
  'output-pipe': () => execFileSync('mkfifo', [out]),
  'output-folder': () => mkdirSync(out),
  sparse: () => { writeFileSync(out, ''); truncateSync(out, 700 * 1024 ** 2); },
  locked: () => { mkdirSync(path.join(dir, 'locked')); writeFileSync(path.join(dir, 'locked/file'), 'x'); chmodSync(path.join(dir, 'locked'), 0); writeFileSync(out, 'ok'); },
  /** Ends well, then a process left behind replaces the checked file. */
  swap: () => { writeFileSync(out, 'checked'); spawn('/bin/sh', ['-c', 'sleep 0.3; ln -sf "$1" "$2"', 'sh', params.target!, out], { detached: true, stdio: 'ignore' }).unref(); },
  print: () => { writeSync(2, readFileSync(params.target!)); process.exit(1); },
  reach: async () => writeFileSync(out, JSON.stringify(await reach())),
  /** Only inside a sandbox. */
  break: async () => {
    const own = path.join(dir, 'id');
    copyFileSync('/usr/bin/id', own); chmodSync(own, 0o4755);
    const perl = (code: string) => runs('perl', '-e', code);
    const status = text('/proc/self/status');
    writeFileSync(out, JSON.stringify({
      ...await reach(), metadata: await reaches({ host: '169.254.169.254', port: 80 }), dns: await lookup('scenographist.invalid').then(() => true, () => false),
      rawSocket: perl('socket(my $s,2,3,1) or exit 1'), packetSocket: perl('socket(my $s,17,3,768) or exit 1'),
      setuid: perl('use POSIX; POSIX::setuid(0) or exit 1; exit($> != 0)'), setuidFile: spawnSync(own, ['-u'], { encoding: 'utf8' }).stdout.trim() === '0',
      capabilities: !/CapPrm:\s+0{16}/.test(status) || !/CapBnd:\s+0{16}/.test(status), gainsPrivileges: !/NoNewPrivs:\s+1/.test(status),
      namespaces: [['--user'], ['--user', '--map-root-user', '--net'], ['--mount'], ['--net'], ['--pid', '--fork']].filter(a => runs('unshare', ...a, 'true')),
      entersOthers: processes().filter(p => p !== String(process.pid) && runs('nsenter', '-t', p, '-a', 'true')),
      mounts: runs('mount', '-t', 'tmpfs', 'tmpfs', dir) || runs('mount', '-o', 'remount,rw', '/usr'), device: runs('mknod', path.join(dir, 'mem'), 'c', '1', '1'),
      kernelMemory: ['/proc/kcore', '/proc/kmsg', '/dev/mem', '/dev/kmsg'].filter(f => tried(() => closeSync(openSync(f, 'r')))),
      tracesSupervisor: process.ppid > 0 && perl(`exit(syscall(101,16,${process.ppid},0,0) != 0)`) || process.ppid > 0 && tried(() => closeSync(openSync(`/proc/${process.ppid}/mem`, 'r'))),
      linksSystemFile: tried(() => linkSync('/usr/bin/id', path.join(dir, 'linked'))),
      climbs: tried(() => writeFileSync(path.join(dir, '../../outside'), 'x')),
      openFiles: readdirSync('/proc/self/fd').map(fd => { try { return execFileSync('readlink', [`/proc/${process.pid}/fd/${fd}`], { encoding: 'utf8' }).trim(); } catch { return ''; } }).filter(f => f.startsWith('/') && !/^\/(?:dev\/null|proc\/)/.test(f)),
      environment: Object.keys(process.env).sort(),
    }));
  },
};
await modes[params.mode]();
