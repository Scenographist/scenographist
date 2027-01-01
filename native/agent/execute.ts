/**
 * Bounded execution of one assignment attempt (#388).
 *
 * Order matters: the recipe and every limit are checked before any byte is
 * fetched or any directory created; inputs are length- and digest-checked
 * before the recipe starts; only outputs named in the contract, inside the
 * attempt's own directory, are uploaded; a lost lease or cancellation stops
 * publication; one attempt yields at most one final result.
 */
import type { FleetAttemptLog } from '../../shared/fleet';
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { chmod, lstat, mkdir, open, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ID, type AgentConfig } from './config';
import { recipeCommand, RECIPE_ENV } from './isolation';
import type { Logger } from './log';
import { ProtocolError, type Assignment, type ControlPlane, type FinalResult, type NodeIdentity, type ProgressEvent } from './protocol';
import { AGENT_ROOT, RECIPES, resolveRecipe, type RecipeEntry } from './recipes';
import { limitedGroup, needsEnforcedLimits, OUTPUT_TOO_LARGE, SCRATCH_FULL, WATCHDOG_GRACE_MS, type LimitedGroup } from './limits';
import { overLimit, recipeLimits, treeUsage, type RecipeLimits } from './usage';

const NAME = /^[a-z][a-z0-9-]{0,40}$/;

export class ExecutionError extends Error {
  constructor(public readonly kind: 'refused' | 'input' | 'timeout' | 'scratch' | 'memory' | 'processes' | 'cpu' | 'output' | 'recipe' | 'cancelled' | 'lease', message: string) { super(message); }
}

const memoryReached = (l: RecipeLimits) => new ExecutionError('memory', `Memory use reached the ${l.memoryBytes}-byte limit`);

/** Everything that can be decided without touching disk or network. */
export function preflight(a: Assignment, config: Pick<AgentConfig, 'limits'> & Partial<Pick<AgentConfig, 'slots' | 'recipeCgroup'>>, registry: readonly RecipeEntry[] = RECIPES): RecipeEntry {
  let recipe: RecipeEntry;
  try { recipe = resolveRecipe(a.recipe.id, a.recipe.version, registry); } catch (e) { throw new ExecutionError('refused', (e as Error).message); }
  if (a.device && a.device !== recipe.device) throw new ExecutionError('refused', `${recipe.id} runs on ${recipe.device}, not ${a.device}`);
  if (!ID.test(a.jobId) || !ID.test(a.attemptId)) throw new ExecutionError('refused', 'Job and attempt ids must be short identifiers');
  const l = a.limits, max = config.limits;
  for (const key of ['wallClockMs', 'scratchBytes', 'inputBytes'] as const) {
    if (!Number.isInteger(l[key]) || l[key] <= 0) throw new ExecutionError('refused', `limits.${key} must be a positive integer`);
    if (l[key] > max[key]) throw new ExecutionError('refused', `limits.${key} ${l[key]} exceeds this node's ${max[key]}`);
  }
  if (!config.recipeCgroup && needsEnforcedLimits(recipe, l.enforced)) throw new ExecutionError('refused', 'This work needs limits the kernel enforces, and this node has none');
  // Those limits keep the attempt's files in memory, so both must fit.
  if (config.recipeCgroup && l.scratchBytes > recipeLimits(max.recipe, config.slots ?? 1, l.wallClockMs).memoryBytes) throw new ExecutionError('refused', `limits.scratchBytes ${l.scratchBytes} exceeds the memory one recipe may use`);
  const names = a.inputs.map(i => i.name).sort().join(','), wanted = [...recipe.inputs].sort().join(',');
  if (names !== wanted) throw new ExecutionError('refused', `Inputs must be exactly [${wanted}], got [${names}]`);
  for (const i of a.inputs) {
    if (!Number.isSafeInteger(i.bytes) || i.bytes < 0) throw new ExecutionError('refused', `Input ${i.name} has an invalid length`);
    if (!/^[0-9a-f]{64}$/.test(i.sha256)) throw new ExecutionError('refused', `Input ${i.name} has no sha256 digest`);
    // Credentials travel only in the bearer header: a URL carrying a query or userinfo could hold a secret.
    const url = new URL(i.url, 'https://service.invalid');
    if (url.search || url.username || url.password || url.hash) throw new ExecutionError('refused', `Input ${i.name} URL must not carry a query, fragment or credentials`);
  }
  const total = a.inputs.reduce((n, i) => n + i.bytes, 0);
  if (total > l.inputBytes) throw new ExecutionError('refused', `Inputs total ${total} bytes, over the ${l.inputBytes}-byte input limit`);
  if (!a.outputs.length) throw new ExecutionError('refused', 'The contract names no outputs');
  for (const o of a.outputs) {
    if (!NAME.test(o.name) || !recipe.outputs.includes(o.name)) throw new ExecutionError('refused', `Output ${o.name} is not one this recipe writes`);
    if (!Number.isSafeInteger(o.maxBytes) || o.maxBytes <= 0) throw new ExecutionError('refused', `Output ${o.name} needs a positive byte limit`);
  }
  const outputs = a.outputs.reduce((n, o) => n + o.maxBytes, 0);
  if (total + outputs > l.scratchBytes) throw new ExecutionError('refused', `Inputs plus output limits (${total + outputs} bytes) exceed the ${l.scratchBytes}-byte scratch budget`);
  return recipe;
}

export const bindingOf = (a: Assignment) => (a.binding ? { binding: a.binding } : {});
export function attemptDir(scratchRoot: string, a: Pick<Assignment, 'jobId' | 'attemptId'>) {
  if (!ID.test(a.jobId) || !ID.test(a.attemptId)) throw new ExecutionError('refused', 'Job and attempt ids must be short identifiers');
  return path.join(scratchRoot, a.jobId, a.attemptId);
}
/** Removes an attempt's folder, also when its recipe took away the rights to do so. Never follows a link. */
export async function removeAttempt(dir: string) {
  const unlock = async (at: string) => {
    if (!(await lstat(at).catch(() => null))?.isDirectory()) return;
    await chmod(at, 0o700);
    for (const entry of await readdir(at, { withFileTypes: true })) if (entry.isDirectory()) await unlock(path.join(at, entry.name));
  };
  await rm(dir, { recursive: true, force: true }).catch(async () => { await unlock(dir); await rm(dir, { recursive: true, force: true }); });
}

/** A contract output must be a regular file directly inside out/, not a link or a path elsewhere. */
export async function confinedOutput(dir: string, name: string): Promise<string> {
  if (!NAME.test(name)) throw new ExecutionError('output', `Invalid output name ${name}`);
  const out = path.join(dir, 'out'), file = path.join(out, name);
  const stat = await lstat(file).catch(() => null);
  if (!stat) throw new ExecutionError('output', `Recipe did not write ${name}`);
  if (!stat.isFile()) throw new ExecutionError('output', `${name} is not a regular file`);
  // The attempt's own folder is the agent's. The recipe may have replaced out/ itself by a link.
  const [real, root] = await Promise.all([realpath(file), realpath(dir)]);
  if (path.dirname(real) !== path.join(root, 'out')) throw new ExecutionError('output', `${name} resolves outside the attempt directory`);
  return real;
}

/** Reads an output once, so that what was checked is what is uploaded, and never more than its limit. */
async function readOutput(dir: string, slot: Assignment['outputs'][number]): Promise<Buffer> {
  // Not through a link, and without waiting for a pipe: a process left behind may still change the file.
  const handle = await open(await confinedOutput(dir, slot.name), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)).catch(e => { throw e instanceof ExecutionError ? e : new ExecutionError('output', `${slot.name} changed while it was read`); });
  try {
    const stat = await handle.stat(), named = await lstat(await confinedOutput(dir, slot.name));
    if (!stat.isFile() || stat.ino !== named.ino || stat.dev !== named.dev) throw new ExecutionError('output', `${slot.name} changed while it was read`);
    if (stat.size > slot.maxBytes) throw new ExecutionError('output', `${slot.name} is ${stat.size} bytes, over its ${slot.maxBytes}-byte limit`);
    const bytes = Buffer.alloc(stat.size);
    let read = 0;
    for (let n = 1; n && read < bytes.length; read += n) n = (await handle.read(bytes, read, bytes.length - read, read)).bytesRead;
    return bytes.subarray(0, read);
  } finally { await handle.close(); }
}

export async function directoryBytes(dir: string): Promise<number> {
  let total = 0;
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) total += await directoryBytes(full);
    else total += (await lstat(full).catch(() => ({ size: 0 }))).size;
  }
  return total;
}

export interface RunOptions {
  control: ControlPlane;
  identity: () => NodeIdentity;
  config: AgentConfig;
  log: Logger;
  signal: AbortSignal;
  registry?: readonly RecipeEntry[];
  /** Continue the attempt's progress sequence after a restart. */
  startSequence?: number;
  onCheckpoint?: (state: { jobId: string; attemptId: string; sequence: number; phase: ProgressEvent['checkpoint'] }) => Promise<void>;
  /** Called with the final result before it is sent, so a restart can resend the same completion. */
  onFinal?: (result: FinalResult) => Promise<void>;
  /** Delay between retries of a transient failure (tests shorten it). */
  retryMs?: number;
  /** Lease renewal cadence; defaults to a third of the remaining lease. */
  renewEveryMs?: number;
  pollMs?: number;
  /** Longest time without an answer to a renewal, at least the lease. Tests shorten it. */
  silenceMs?: number;
}

/** Runs one attempt to a single final result. Returns it, or null when publication was stopped (lease lost / not current). */
export async function runAttempt(a: Assignment, o: RunOptions): Promise<FinalResult | null> {
  let recipe: RecipeEntry;
  try { recipe = preflight(a, o.config, o.registry); }
  catch (e) {
    // Refused before any download or scratch: report it now so the scheduler need not wait for the lease to expire.
    const reason = e instanceof ExecutionError ? `${e.kind}: ${e.message}` : `preflight: ${(e as Error).message}`;
    o.log('warn', 'assignment refused', { jobId: a.jobId, attemptId: a.attemptId, reason });
    const refused: FinalResult = { jobId: a.jobId, attemptId: a.attemptId, status: 'failed', outputs: [], failure: 'refused', reason, ...bindingOf(a) };
    await sendLog(a, { entries: [{ atMs: Date.now(), event: 'stopped', failure: 'refused' }] }, o);
    await o.onFinal?.(refused);
    return sendFinal(refused, o);
  }
  const dir = attemptDir(o.config.scratchRoot, a);
  let sequence = o.startSequence ?? 0, child: ChildProcess | null = null, stopReason: ExecutionError | null = null, publishable = true;
  const record: FleetAttemptLog = { entries: [] };
  const note = (entry: Omit<FleetAttemptLog['entries'][number], 'atMs'>) => { if (record.entries.length < 200) record.entries.push({ atMs: Date.now(), ...entry }); };
  const abort = new AbortController();
  const stop = (reason: ExecutionError) => { if (!stopReason) stopReason = reason; abort.abort(); if (child?.pid) try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already gone */ } };
  const onCancel = () => stop(new ExecutionError('cancelled', 'Cancelled'));
  if (o.signal.aborted) onCancel(); else o.signal.addEventListener('abort', onCancel, { once: true });
  const progress = async (checkpoint: ProgressEvent['checkpoint'], detail?: string) => {
    sequence += 1;
    note({ event: 'step', step: checkpoint });
    await o.onCheckpoint?.({ jobId: a.jobId, attemptId: a.attemptId, sequence, phase: checkpoint });
    try { await o.control.progress(o.identity(), { jobId: a.jobId, attemptId: a.attemptId, sequence, checkpoint, ...(detail ? { detail } : {}) }); }
    catch (e) { if (e instanceof ProtocolError && (e.code === 'not-current' || e.code === 'lease-lost' || e.code === 'revoked')) { publishable = false; stop(new ExecutionError('lease', e.message)); } }
  };
  // Lease renewal runs for the whole attempt, including input transfer.
  const lease = Date.parse(a.leaseExpiresAt) - Date.now();
  let answered = performance.now();
  const renewer = setInterval(async () => {
    try { await o.control.renew(o.identity(), a.jobId, a.attemptId); answered = performance.now(); }
    catch (e) {
      // Without an answer for a whole lease, the service has given the work away, or revoked this node.
      if (e instanceof ProtocolError && e.code === 'transient' && performance.now() - answered < Math.max(lease, o.silenceMs ?? 30_000)) return;
      publishable = false; stop(new ExecutionError('lease', `Lease lost: ${(e as Error).message}`));
    }
  }, o.renewEveryMs ?? Math.max(250, Math.floor(lease / 3)));
  let result: FinalResult, group: LimitedGroup | null = null;
  try {
    await removeAttempt(dir);
    await mkdir(path.join(dir, 'in'), { recursive: true, mode: 0o700 });
    await mkdir(path.join(dir, 'out'), { recursive: true, mode: 0o700 });
    await progress('accepted');
    for (const input of a.inputs) await retryTransient(() => fetchInput(a, input, dir, o, abort.signal, () => stopReason), o, `download ${input.name}`, TRANSFER_TRIES, () => stopReason, () => note({ event: 'retry', transfer: 'download' }));
    if (stopReason) throw stopReason;
    await progress('inputs-verified');
    await writeFile(path.join(dir, 'job.json'), JSON.stringify({ recipe: a.recipe, params: a.params, inputs: a.inputs.map(i => ({ name: i.name, path: `in/${i.name}` })), outputs: a.outputs.map(x => ({ name: x.name, path: `out/${x.name}` })) }), { mode: 0o600 });
    await progress('running');
    const limits = recipeLimits(o.config.limits.recipe, o.config.slots, a.limits.wallClockMs);
    if (o.config.recipeCgroup) group = await limitedGroup(o.config.recipeCgroup, limits, a.limits.wallClockMs + WATCHDOG_GRACE_MS);
    const inputBytes = a.inputs.reduce((n, i) => n + i.bytes, 0);
    await new Promise<void>((resolve, reject) => {
      // Fixed entry point from the registry; the assignment cannot change the program, interpreter or environment.
      const isolated = recipeCommand(o.config, dir, [process.execPath, '--import', import.meta.resolve('tsx'), path.join(AGENT_ROOT, recipe.entry), dir],
        group ? { bytes: Math.floor((a.limits.scratchBytes - inputBytes) / 4096) * 4096, outputs: a.outputs } : undefined);
      const { file, args } = group ? group.wrap(isolated) : isolated;
      child = spawn(file, args, {
        cwd: dir, detached: true, stdio: ['ignore', 'pipe', 'pipe'], env: RECIPE_ENV(dir),
      });
      const timer = setTimeout(() => stop(new ExecutionError('timeout', `Recipe exceeded ${a.limits.wallClockMs} ms`)), a.limits.wallClockMs);
      let sampling = false;
      const budget = setInterval(async () => {
        if (sampling || !child?.pid) return;
        sampling = true;
        const [used, usage, counted, held] = await Promise.all([directoryBytes(dir), treeUsage(child.pid), group?.cpuMs(), group?.stopped()]);
        // The kernel's own count misses no process that has already ended. It also holds the memory limit, which a sample only estimates.
        if (usage && counted !== undefined) usage.cpuMs = Math.round(counted);
        const over = usage && overLimit(usage, group ? { ...limits, memoryBytes: Infinity } : limits);
        sampling = false;
        if (usage) record.peak = { memoryBytes: Math.max(usage.memoryBytes, record.peak?.memoryBytes ?? 0), processes: Math.max(usage.processes, record.peak?.processes ?? 0), cpuMs: Math.max(usage.cpuMs, record.peak?.cpuMs ?? 0) };
        if (used > a.limits.scratchBytes) stop(new ExecutionError('scratch', `Scratch use ${used} bytes exceeds ${a.limits.scratchBytes}`));
        // Version 1 ends one process at the memory limit and leaves the rest running.
        else if (held?.memory) stop(memoryReached(limits));
        else if (over) stop(new ExecutionError(over.kind, over.message));
      }, o.pollMs ?? 50);
      let stderr = '';
      child.stderr!.on('data', d => { stderr = (stderr + d).slice(-2000); });
      // A recipe decides how much it prints, so only the first lines reach the agent's log.
      let printed = 0;
      child.stdout!.on('data', d => { if (printed < 200) for (const line of String(d).split('\n')) if (line.startsWith('checkpoint ') && printed++ < 200) o.log('info', 'recipe checkpoint', { jobId: a.jobId, attemptId: a.attemptId, at: line.slice(11, 60) }); });
      child.on('error', e => { clearTimeout(timer); clearInterval(budget); reject(new ExecutionError('recipe', e.message)); });
      const began = performance.now();
      child.on('exit', async code => {
        clearTimeout(timer); clearInterval(budget);
        if (stopReason) return reject(stopReason);
        const held = await group?.stopped().catch(() => null), spent = await group?.cpuMs().catch(() => 0) ?? 0;
        if (stopReason) reject(stopReason);
        // Even a recipe that then ended well has lost a process, so its result is not trusted.
        else if (held?.memory) reject(memoryReached(limits));
        else if (group && code !== 0 && performance.now() - began >= a.limits.wallClockMs) reject(new ExecutionError('timeout', `Recipe exceeded ${a.limits.wallClockMs} ms`));
        else if (group && code === SCRATCH_FULL) reject(new ExecutionError('scratch', `Scratch use reached the ${a.limits.scratchBytes}-byte limit`));
        else if (group && code === OUTPUT_TOO_LARGE) reject(new ExecutionError('output', 'An output is over its byte limit'));
        else if (group && code !== 0 && spent >= limits.cpuMs) reject(new ExecutionError('cpu', `Processor time reached the ${limits.cpuMs} ms limit`));
        else if (code !== 0 && held?.tasks) reject(new ExecutionError('processes', `The recipe reached its limit of ${limits.tasks} processes and threads`));
        else if (code !== 0) reject(new ExecutionError('recipe', `Recipe exited with ${code}: ${stderr.trim().slice(-300)}`));
        else resolve();
      });
    });
    const outputs: FinalResult['outputs'] = [], bodies: Buffer[] = [];
    for (const slot of a.outputs) {
      const bytes = await readOutput(dir, slot);
      bodies.push(bytes);
      outputs.push({ name: slot.name, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') });
    }
    await progress('outputs-written');
    if (stopReason) throw stopReason;
    // Only contract-named outputs leave the node; anything else the recipe wrote stays in scratch and is deleted.
    for (const [i, slot] of a.outputs.entries()) {
      if (stopReason) throw stopReason;
      const body = bodies[i];
      await retryTransient(() => o.control.upload(o.identity(), a, slot.name, body), o, `upload ${slot.name}`, TRANSFER_TRIES, () => stopReason, () => note({ event: 'retry', transfer: 'upload' }));
    }
    await progress('uploaded');
    if (stopReason) throw stopReason;
    result = { jobId: a.jobId, attemptId: a.attemptId, status: 'succeeded', outputs, ...bindingOf(a) };
  } catch (e) {
    const error = stopReason ?? (e instanceof ExecutionError ? e : new ExecutionError('recipe', (e as Error).message));
    if (error.kind === 'lease') publishable = false;
    note({ event: 'stopped', failure: error.kind });
    result = { jobId: a.jobId, attemptId: a.attemptId, status: error.kind === 'cancelled' ? 'cancelled' : 'failed', outputs: [], failure: error.kind, reason: `${error.kind}: ${error.message}`, ...bindingOf(a) };
    o.log('warn', 'attempt stopped', { jobId: a.jobId, attemptId: a.attemptId, reason: result.reason });
  } finally {
    clearInterval(renewer);
    o.signal.removeEventListener('abort', onCancel);
    if (child && (child as ChildProcess).exitCode === null && (child as ChildProcess).pid) try { process.kill(-(child as ChildProcess).pid!, 'SIGKILL'); } catch { /* gone */ }
    await group?.remove().catch(e => o.log('error', 'control group left behind', { jobId: a.jobId, error: (e as Error).message }));
    // The result still counts if this fails.
    await removeAttempt(dir).catch(e => o.log('error', 'attempt files left behind', { jobId: a.jobId, error: (e as NodeJS.ErrnoException).code ?? 'unknown' }));
  }
  if (!publishable) return null;
  await sendLog(a, record, o);
  await o.onFinal?.(result);
  return sendFinal(result, o);
}

/**
 * Sends one final result. A transient failure, including a reply lost after
 * the control plane accepted it, is retried with the same body: the same
 * completion operation, never a second final. Null when it is no longer ours.
 */
export async function sendFinal(result: FinalResult, o: Pick<RunOptions, 'control' | 'identity' | 'log' | 'retryMs'>): Promise<FinalResult | null> {
  try { await retryTransient(() => o.control.complete(o.identity(), result), o, 'complete', FINAL_TRIES); }
  catch (e) {
    if (e instanceof ProtocolError && (e.code === 'not-current' || e.code === 'lease-lost')) return null;
    // Sending the same body again cannot help. Keeping it would stop every later start.
    if (e instanceof ProtocolError && e.code === 'rejected') { o.log('error', 'result refused by the service', { jobId: result.jobId, attemptId: result.attemptId, error: e.message }); return null; }
    throw e;
  }
  return result;
}

/** Sent once, before the result: afterwards the lease is gone. */
async function sendLog(a: Assignment, log: FleetAttemptLog, o: RunOptions) {
  await o.control.attemptLog?.(o.identity(), a, log).catch(e => o.log('warn', 'attempt log not sent', { jobId: a.jobId, attemptId: a.attemptId, error: (e as Error).message }));
}

/** About 20 seconds of trying. The lease is renewed meanwhile, and losing it stops the attempt. */
const TRANSFER_TRIES = 8;
/** The agent keeps an unanswered result and sends it again before its next claim. */
const FINAL_TRIES = 4;
/** Retries only ProtocolError 'transient' (disconnects, 5xx, 429), with doubling delay; anything else is final. */
export async function retryTransient<T>(op: () => Promise<T>, o: Pick<RunOptions, 'log' | 'retryMs'>, what: string, tries: number, stopped: () => Error | null = () => null, onRetry?: () => void): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try { return await op(); }
    catch (e) {
      if (!(e instanceof ProtocolError && e.code === 'transient') || attempt >= tries) throw e;
      onRetry?.();
      o.log('warn', 'transient failure, retrying', { what, attempt, error: e.message });
      await new Promise(r => setTimeout(r, Math.min(5000, (o.retryMs ?? 250) * 2 ** (attempt - 1))));
      const reason = stopped();
      if (reason) throw reason;
    }
  }
}

async function fetchInput(a: Assignment, ref: Assignment['inputs'][number], dir: string, o: RunOptions, signal: AbortSignal, stopped: () => ExecutionError | null) {
  const target = path.join(dir, 'in', ref.name), hash = createHash('sha256'), file = await open(target, 'w', 0o600);
  let received = 0;
  try {
    for await (const chunk of await o.control.download(o.identity(), ref, signal)) {
      if (stopped()) throw stopped();
      received += chunk.length;
      if (received > ref.bytes) throw new ExecutionError('input', `Input ${ref.name} is longer than its declared ${ref.bytes} bytes`);
      hash.update(chunk);
      await file.appendFile(chunk);
    }
  } catch (e) {
    if (stopped()) throw stopped();
    if ((e as Error).name === 'AbortError') throw new ExecutionError('cancelled', 'Cancelled during input transfer');
    // A transient break restarts this input from byte 0 with a fresh file and digest (see retryTransient).
    if (e instanceof ProtocolError && e.code === 'transient') throw e;
    if (['ENOSPC', 'EDQUOT'].includes((e as NodeJS.ErrnoException).code ?? '')) throw new ExecutionError('scratch', 'The scratch disk is full');
    throw e instanceof ExecutionError ? e : new ExecutionError('input', `Input ${ref.name}: ${(e as Error).message}`);
  } finally {
    await file.close();
  }
  if (received !== ref.bytes) throw new ExecutionError('input', `Input ${ref.name} is ${received} bytes, declared ${ref.bytes}`);
  if (hash.digest('hex') !== ref.sha256) throw new ExecutionError('input', `Input ${ref.name} does not match its sha256 digest`);
  void a;
}
