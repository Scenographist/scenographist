import { mkdir, mkdtemp, readFile, writeFile, rm, cp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { spawn } from 'node:child_process';

// A disposable local-only Worker: no AI binding, no secrets file, no production
// D1/R2 data, no writes to the repository's tracked .wrangler runtime artifacts.
const root = resolve(import.meta.dirname, '..');
const port = Number(process.env.SCENOGRAPHIST_E2E_PORT ?? 4180);
if (!Number.isInteger(port) || port < 1024 || port > 65534) throw new Error('SCENOGRAPHIST_E2E_PORT must be an integer from 1024 to 65534');
const temporary = await mkdtemp(join(tmpdir(), 'scenographist-e2e-'));
const configPath = join(temporary, 'wrangler.toml');
const statePath = join(temporary, 'state');
// Allows opt-in >25 MB original-provider fixtures to be staged with Wrangler's
// LOCAL R2 command, matching the generation result storage path. This is never
// a production route and does not relax the generic upload limit.
await mkdir(join(root, '.wrangler'), { recursive: true });
const runtimePath = join(root, '.wrangler/e2e-runtime.json');
await writeFile(runtimePath, JSON.stringify({ configPath, statePath }));
let config = await readFile(join(root, 'wrangler.toml'), 'utf8');
config = config
  .replace(/\[ai\]\s*\nbinding = "AI"\s*\n/, '')
  .replace('main = "worker/index.ts"', `main = ${JSON.stringify(join(root, 'worker/index.ts'))}`)
  .replace('directory = "dist/public"', `directory = ${JSON.stringify(join(root, 'dist/public'))}`)
  .replace('migrations_dir = "migrations"', `migrations_dir = ${JSON.stringify(join(root, 'migrations'))}`)
  .replace('[vars]', '[vars]\nSESSION_SECRET = "local-e2e-only-not-a-production-secret"');
await writeFile(configPath, config);
const wrangler = join(root, 'node_modules/wrangler/bin/wrangler.js');
const environment = { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false', WRANGLER_LOG_PATH: join(temporary, 'logs') };
// The first-operator bootstrap digest never reaches a local Worker (#126/#165).
delete environment.SUPER_ADMIN_BOOTSTRAP_SHA256;
const migrate = spawn(process.execPath, [wrangler, 'd1', 'migrations', 'apply', 'scenographist', '--local', '--config', configPath, '--persist-to', statePath], { cwd: root, env: environment, stdio: 'inherit' });
const migrationCode = await new Promise((resolve) => migrate.once('exit', resolve));
if (migrationCode !== 0) { await rm(temporary, { recursive: true, force: true }); process.exit(1); }
const server = spawn(process.execPath, [wrangler, 'dev', '--local', '--config', configPath, '--persist-to', statePath, '--ip', '127.0.0.1', '--port', String(port), '--inspector-port', '0'], { cwd: root, env: environment, stdio: 'inherit' });
let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { stopping = true; server.kill(signal); });
const { code, signal } = await new Promise((resolve) => server.once('exit', (code, signal) => resolve({ code, signal })));
if (!stopping) {
  const diagnostics = join(root, 'test-results', 'worker-logs');
  await mkdir(diagnostics, { recursive: true });
  // Keep logs, never the disposable database/assets or inherited environment.
  await cp(join(temporary, 'logs'), diagnostics, { recursive: true }).catch(() => undefined);
  await writeFile(join(diagnostics, 'exit.json'), JSON.stringify({ code, signal, port }));
  console.error(`Local Worker exited unexpectedly (${code ?? signal}); diagnostics: ${diagnostics}`);
}
await rm(temporary, { recursive: true, force: true });
await rm(runtimePath, { force: true });
process.exit(stopping ? (code ?? 0) : (code || 1));
