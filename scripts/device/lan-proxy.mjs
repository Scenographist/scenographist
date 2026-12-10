// Device-operator wire counter (#147, #157). A TCP forwarder in front of the
// disposable local server that counts every byte the server sends to the
// device: HTTP and WebSocket, headers included. This is the same method as the
// desktop harness's loopback proxy, so device and desktop wire bytes compare.
//
//   node scripts/device/lan-proxy.mjs [--listen 0.0.0.0:4190] [--target 127.0.0.1:4180] [--control 127.0.0.1:4191]
//                                     [--tls-cert cert.pem --tls-key key.pem]
//
// With --tls-cert and --tls-key the counter terminates HTTPS itself, so an iPhone or
// iPad on Wi-Fi gets a secure context from https://<LAN address>:<port> once it
// trusts the certificate's local CA (operator packet, section 4). The counted bytes
// are then the server's bytes inside TLS; TLS framing adds a few percent on the air.
//
// Android (secure context through localhost):  adb reverse tcp:4190 tcp:4190, then open http://127.0.0.1:4190
// iPhone/tablet over Wi-Fi: http://<printed LAN address>:4190. Note that this is NOT a secure context.
// Read and reset from the operator's computer only (the control port binds loopback):
//   curl -s 127.0.0.1:4191/wire         -> {"downBytes":…,"upBytes":…,"connections":…,"sinceReset":"…"}
//   curl -s -X POST 127.0.0.1:4191/reset
// Nothing is logged except counts: no URLs, headers, cookies or bodies.
import { createServer, connect } from 'node:net';
import { createServer as createTls } from 'node:tls';
import { readFileSync } from 'node:fs';
import { createServer as createHttp } from 'node:http';
import { networkInterfaces } from 'node:os';

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  const [host, port] = (i > 0 ? process.argv[i + 1] : fallback).split(/:(?=\d+$)/);
  if (!host || !Number.isInteger(Number(port))) throw new Error(`--${name} must be host:port`);
  return { host, port: Number(port) };
};
const listen = arg('listen', '0.0.0.0:4190');
const target = arg('target', '127.0.0.1:4180');
const control = arg('control', '127.0.0.1:4191');
if (!['127.0.0.1', 'localhost', '::1'].includes(target.host)) throw new Error('--target must be the local disposable server');
if (!['127.0.0.1', 'localhost', '::1'].includes(control.host)) throw new Error('--control binds loopback only');

const opt = (name) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : null; };
const certFile = opt('tls-cert'), keyFile = opt('tls-key');
if (!certFile !== !keyFile) throw new Error('--tls-cert and --tls-key go together');
const tls = certFile ? { cert: readFileSync(certFile), key: readFileSync(keyFile) } : null;

let down = 0, up = 0, connections = 0, sinceReset = new Date().toISOString();
const sockets = new Set();
const forward = (client) => {
  connections++;
  const upstream = connect(target.port, target.host);
  sockets.add(client); sockets.add(upstream);
  upstream.on('data', (chunk) => { down += chunk.length; });
  client.on('data', (chunk) => { up += chunk.length; });
  client.pipe(upstream); upstream.pipe(client);
  const end = () => { client.destroy(); upstream.destroy(); sockets.delete(client); sockets.delete(upstream); };
  for (const s of [client, upstream]) { s.on('error', end); s.on('close', end); }
};
export const proxy = tls ? createTls(tls, forward) : createServer(forward);
// A device that does not trust the certificate fails the handshake: say so once, count nothing.
if (tls) proxy.on('tlsClientError', (e) => { if (!proxy.warned) { proxy.warned = true; console.log(`TLS handshake refused by a client (${e.code ?? e.message}): is the local CA trusted on the device?`); } });
const controlServer = createHttp((req, res) => {
  if (req.method === 'POST' && req.url === '/reset') { down = 0; up = 0; connections = 0; sinceReset = new Date().toISOString(); }
  else if (!(req.method === 'GET' && req.url === '/wire')) { res.writeHead(404).end(); return; }
  res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ downBytes: down, upBytes: up, connections, sinceReset }) + '\n');
});

await new Promise((r) => proxy.listen(listen.port, listen.host, r));
await new Promise((r) => controlServer.listen(control.port, control.host, r));
const lan = Object.values(networkInterfaces()).flat().filter((a) => a && a.family === 'IPv4' && !a.internal).map((a) => a.address);
console.log(`wire counter${tls ? ' (HTTPS)' : ''}: ${listen.host}:${listen.port} -> ${target.host}:${target.port}; control http://${control.host}:${control.port}/wire`);
const scheme = tls ? 'https' : 'http';
console.log(`device URLs: ${tls ? '' : `adb reverse -> http://127.0.0.1:${listen.port}; `}${listen.host === '0.0.0.0' && lan.length ? `Wi-Fi -> ${lan.map((a) => `${scheme}://${a}:${listen.port}`).join(', ')}` : `${scheme}://${listen.host}:${listen.port}`}`);
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { for (const s of sockets) s.destroy(); proxy.close(); controlServer.close(); process.exit(0); });
