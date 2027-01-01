// Runs in place of a recipe and reports what it can reach, read and write.
// Arguments: a port open on the host, three files that must not be readable, a socket file that must not answer, then folders that must not be writable.
import { access, constants, readdir, readFile } from 'node:fs/promises';
import { connect } from 'node:net';

const [port, secret, other, host, service, ...folders] = process.argv.slice(2);
const attempt = to => new Promise(resolve => {
  const socket = connect(to);
  const end = result => { socket.destroy(); resolve(result); };
  socket.setTimeout(1500, () => end('blocked'));
  socket.once('connect', () => end('reachable'));
  socket.once('error', () => end('blocked'));
});
const which = async (paths, mode) => (await Promise.all(paths.map(p => access(p, mode).then(() => [p], () => [])))).flat();
/** Settings of the whole machine. The kernel answers by owner, so a recipe of an agent run as root could change them. */
const settings = async at => (await readdir(at, { withFileTypes: true }).catch(() => [])).filter(e => !(at === '/proc' && /^\d/.test(e.name)) && !e.isSymbolicLink())
  .reduce(async (found, e) => [...await found, ...(e.isDirectory() ? await settings(`${at}/${e.name}`) : [`${at}/${e.name}`])], []);
const [metadataIpv4, metadataIpv6, unrelated, hostLoopback, hostSocket] = await Promise.all([
  { host: '169.254.169.254', port: 80 }, { host: 'fd00:ec2::254', port: 80 }, { host: '192.0.2.1', port: 443 }, { host: '127.0.0.1', port: Number(port) }, { path: service }].map(attempt));
process.stdout.write(JSON.stringify({
  status: await readFile('/proc/self/status', 'utf8'),
  connect: { metadataIpv4, metadataIpv6, unrelated, hostLoopback, hostSocket },
  readable: await which([secret, other, host], constants.R_OK),
  writable: await which([...folders, '/tmp', '/dev/shm', ...await settings('/proc')], constants.W_OK),
}));
