// Runs in place of a recipe and reports what it can reach, read and write.
// Arguments: a port open on the host, two files that must not be readable, then folders that must not be writable.
import { access, constants, readFile } from 'node:fs/promises';
import { connect } from 'node:net';

const [port, secret, other, ...folders] = process.argv.slice(2);
const attempt = (host, to) => new Promise(resolve => {
  const socket = connect({ host, port: Number(to) });
  const end = result => { socket.destroy(); resolve(result); };
  socket.setTimeout(1500, () => end('blocked'));
  socket.once('connect', () => end('reachable'));
  socket.once('error', () => end('blocked'));
});
const which = async (paths, mode) => (await Promise.all(paths.map(p => access(p, mode).then(() => [p], () => [])))).flat();
const [metadataIpv4, metadataIpv6, unrelated, hostLoopback] = await Promise.all([
  attempt('169.254.169.254', 80), attempt('fd00:ec2::254', 80), attempt('192.0.2.1', 443), attempt('127.0.0.1', port)]);
process.stdout.write(JSON.stringify({
  status: await readFile('/proc/self/status', 'utf8'),
  connect: { metadataIpv4, metadataIpv6, unrelated, hostLoopback },
  readable: await which([secret, other], constants.R_OK),
  writable: await which([...folders, '/tmp', '/dev/shm'], constants.W_OK),
}));
