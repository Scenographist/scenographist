/**
 * Synthetic fixture recipe `fixture.copy@1`. Test-only behaviour is driven by
 * params so the agent's limits can be exercised against a real child process:
 *   steps, stepMs   — checkpoints with a pause between them (wall clock, interruption)
 *   bloatBytes      — write this much junk into scratch (scratch budget)
 *   extra           — also write out/extra, which no contract names
 *   recordPid       — record the exact child process for cancellation tests
 *   holdBytes       — keep this much memory in use
 *   children        — start this many processes that only wait
 *   spin            — keep one processor busy instead of waiting
 *   fail            — stop with this text as the error
 *   escape          — make out/copy a symlink to a file outside the attempt
 */
import { spawn } from 'node:child_process';
import { readFile, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

const dir = process.argv[2];
const job = JSON.parse(await readFile(path.join(dir, 'job.json'), 'utf8')) as { params: { steps?: number; stepMs?: number; bloatBytes?: number; extra?: boolean; escape?: string; recordPid?: boolean; holdBytes?: number; children?: number; spin?: boolean; fail?: string } };
const p = job.params;
if (p.recordPid) await writeFile(path.join(dir, "recipe.pid"), String(process.pid));
const source = await readFile(path.join(dir, 'in', 'source'));
const held = Buffer.alloc(p.holdBytes ?? 0, 1);
for (let i = 0; i < (p.children ?? 0); i++) spawn('sleep', ['30'], { stdio: 'ignore' });
for (let i = 1; i <= (p.steps ?? 1); i++) {
  process.stdout.write(`checkpoint ${i}/${p.steps ?? 1}\n`);
  if (p.bloatBytes) await writeFile(path.join(dir, `bloat-${i}`), Buffer.alloc(Math.ceil(p.bloatBytes / (p.steps ?? 1))));
  if (p.spin) for (const end = Date.now() + (p.stepMs ?? 0); Date.now() < end;);
  else await new Promise(r => setTimeout(r, p.stepMs ?? 0));
}
if (p.fail) throw new Error(p.fail);
if (p.escape) await symlink(p.escape, path.join(dir, 'out', 'copy'));
else await writeFile(path.join(dir, 'out', 'copy'), source);
if (p.extra) await writeFile(path.join(dir, 'out', 'extra'), 'not in the contract');
if (held.length && held[0] !== 1) throw new Error('unreachable: keeps the buffer in use');
if (p.children) process.exit(0);
