// Runs in place of a recipe and tries to pass one limit. limits.ts judges the outcome.
import { spawn } from 'node:child_process';
import { appendFileSync, writeFileSync } from 'node:fs';

const what = process.argv[2], chunk = Buffer.alloc(8 * 1024 * 1024, 1);
if (what === 'memory') { const held = []; for (let i = 0; i < 100; i++) held.push(Buffer.alloc(chunk.length, 1)); process.exit(held.length ? 3 : 4); }
if (what === 'files' || what === 'disk') { for (let i = 0; i < 100; i++) appendFileSync('junk', chunk); process.exit(3); }
if (what === 'output') writeFileSync('out/copy', Buffer.alloc(1001));
if (what === 'tasks') {
  // Ends well only if some were refused.
  const started = await Promise.all(Array.from({ length: 60 }, () => new Promise(resolve => { const c = spawn('/bin/sleep', ['5'], { stdio: 'ignore' }); c.once('spawn', () => resolve(true)); c.once('error', () => resolve(false)); })));
  process.exit(started.includes(false) ? 0 : 3);
}
