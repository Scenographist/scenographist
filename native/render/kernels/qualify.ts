/**
 * Runs the twelve kernels on a candidate program and writes a receipt (#446).
 *
 * The candidate is a separate program that reads jobs on stdin and prints
 * numbers. It is not trusted: it gets a time limit, a size limit and no say in
 * the result, which `judge` works out here from the CPU reference in float64.
 * A receipt names the device as the driver reports it. A software or virtual
 * device never counts as GPU evidence, and neither does a report alone: the
 * operator still has to say which machine it was (docs/render-kernels.md).
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { deviceNameKind } from '../../../shared/device-class';
import { cases, checkCase, judge, KERNEL, SPEC, type Case, type Verdict } from './conformance';
import { dispatches, refusal } from './input-rules';

/** As the candidate reports it. `type` is the driver's own word: cpu, discrete, integrated, virtual or other. */
export interface CandidateDevice {
  name: string; type: string; driver?: string; driverInfo?: string; vendorId?: number; deviceId?: number; driverVersion?: number; subPixelPrecisionBits?: number;
  limits?: { maxInvocationsPerWorkgroup: number; maxWorkgroupsPerDispatch: number; maxStorageBindingBytes: number };
}
export interface Budget { /** For one run of the program, start-up included. */ timeoutMs: number; /** All buffers of one run together. */ maxBytes: number; maxRecords: number }
export const BUDGET: Budget = { timeoutMs: 120_000, maxBytes: 256 * 1024 * 1024, maxRecords: 1_000_000 };
export class CandidateError extends Error { constructor(readonly code: 'refused-input' | 'over-budget' | 'timeout' | 'crash' | 'bad-output', message: string) { super(message); } }

/** Numbers as 32-bit words, by the letters in `types`, repeated. */
export function pack(values: number[], types: string): number[] {
  const f = new Float32Array(1), bits = new Uint32Array(f.buffer);
  return values.map((x, i) => { if (types[i % types.length] === 'i') return x >>> 0; f[0] = x; return bits[0]; });
}
export function unpack(words: number[], types: string): number[][] {
  const bits = Uint32Array.from(words), f = new Float32Array(bits.buffer), n = types.length;
  return Array.from({ length: words.length / n }, (_, r) => Array.from({ length: n }, (_, k) => (types[k] === 'i' ? bits[r * n + k] | 0 : f[r * n + k])));
}

/** What is sent to the program. Everything is checked and counted before it starts. */
function prepare(list: Case[], budget: Budget) {
  let bytes = 0, records = 0;
  const jobs = list.flatMap((c, index) => {
    try { checkCase(c); } catch (e) { throw new CandidateError('refused-input', (e as Error).message); }
    const why = refusal(c);
    if (why) throw new CandidateError('refused-input', why);
    // The conformance shaders use one invocation in each workgroup.
    return dispatches(c.kernel, c.records.length, 1).map(d => {
      const part = c.records.slice(d.firstRecord, d.firstRecord + d.records), k = KERNEL[c.kernel];
      bytes += 4 * (Math.max(1, c.params.length) + d.records * (k.in.length + k.out.length));
      records += d.records;
      return { index, job: { kernel: c.kernel, records: d.records, outputWords: k.out.length, params: pack(c.params.length ? c.params : [0], 'f'), input: pack(part.flat(), k.in) } };
    });
  });
  if (bytes > budget.maxBytes) throw new CandidateError('over-budget', `needs ${bytes} bytes of buffers, ${budget.maxBytes} are allowed`);
  if (records > budget.maxRecords) throw new CandidateError('over-budget', `needs ${records} records, ${budget.maxRecords} are allowed`);
  return jobs;
}

/** Runs the program once, in its own process group, and ends all of it at the time limit. */
function execute(command: string[], input: string, maxOutput: number, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command[0], command.slice(1), { stdio: ['pipe', 'pipe', 'pipe'], detached: true });
    const chunks: Buffer[] = [];
    let size = 0, errors = '', settled = false;
    const end = (error: CandidateError | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { process.kill(-child.pid!, 'SIGKILL'); } catch { /* already gone */ }
      // A process stuck inside a driver may not end. The caller gets its answer anyway.
      child.stdout.destroy(); child.stderr.destroy(); child.unref();
      if (error) reject(error); else resolve(Buffer.concat(chunks).toString());
    };
    const timer = setTimeout(() => end(new CandidateError('timeout', `no result within ${timeoutMs} ms`)), timeoutMs);
    child.on('error', e => end(new CandidateError('crash', e.message)));
    child.stdin.on('error', () => { /* It ended without reading everything; its exit says why. */ });
    child.stdout.on('data', (d: Buffer) => { size += d.length; if (size > maxOutput) end(new CandidateError('over-budget', `printed more than ${maxOutput} bytes`)); else chunks.push(d); });
    child.stderr.on('data', (d: Buffer) => { errors = (errors + d).slice(-2000); });
    child.on('close', (code, signal) => end(code === 0 ? null : new CandidateError('crash', `ended with ${signal ?? `code ${code}`}: ${errors.split('\n').filter(l => l.trim() && !l.startsWith('note:')).slice(-2).join(' ').trim()}`)));
    child.stdin.end(input);
  });
}

export interface Outcome { device: CandidateDevice; words: number[][]; milliseconds: number }
export async function runCandidate(command: string[], list: Case[], budget: Budget = BUDGET): Promise<Outcome> {
  const jobs = prepare(list, budget), began = performance.now();
  const expected = jobs.reduce((n, j) => n + j.job.records * j.job.outputWords, 0);
  // A 32-bit word takes at most 11 characters with its comma.
  const text = await execute(command, JSON.stringify(jobs.map(j => j.job)), expected * 11 + 65_536, budget.timeoutMs);
  const bad = (why: string) => new CandidateError('bad-output', why);
  let answer: { device: CandidateDevice; outputs: number[][] };
  try { answer = JSON.parse(text) as typeof answer; } catch { throw bad('did not print JSON'); }
  if (typeof answer?.device?.name !== 'string' || typeof answer.device.type !== 'string') throw bad('names no device');
  if (!Array.isArray(answer.outputs) || answer.outputs.length !== jobs.length) throw bad(`answered ${answer.outputs?.length ?? 0} of ${jobs.length} dispatches`);
  const words: number[][] = list.map(() => []);
  answer.outputs.forEach((o, i) => {
    const { index, job } = jobs[i];
    if (!Array.isArray(o) || o.length !== job.records * job.outputWords || !o.every(w => Number.isInteger(w) && w >= 0 && w < 2 ** 32)) throw bad(`${job.kernel}: dispatch ${i} is not ${job.records * job.outputWords} words`);
    for (const w of o) words[index].push(w);
  });
  return { device: answer.device, words, milliseconds: Math.round(performance.now() - began) };
}

const HARDWARE = ['discrete', 'integrated'];
/** Why this device's results are not GPU evidence. Empty when nothing speaks against it. */
export function deviceProblems(d: CandidateDevice): string[] {
  const kind = deviceNameKind(d.name, d.driver, d.driverInfo), need = SPEC.dispatch, l = d.limits;
  return [
    ...(d.type === 'cpu' || kind === 'software' ? ['it is a software device'] : !HARDWARE.includes(d.type) || kind === 'virtual' ? ['the hardware behind it is not known'] : []),
    ...(!d.vendorId || !d.deviceId ? ['it reports no vendor or device number'] : []),
    ...(!d.driver && !d.driverVersion ? ['it reports no driver'] : []),
    ...(!((d.subPixelPrecisionBits ?? 0) >= SPEC.device.subPixelPrecisionBits) ? [`it reports ${d.subPixelPrecisionBits ?? 'no'} bits of sub-pixel precision, and ${SPEC.device.subPixelPrecisionBits} are needed`] : []),
    ...(!l || !(['maxInvocationsPerWorkgroup', 'maxWorkgroupsPerDispatch', 'maxStorageBindingBytes'] as const).every(k => l[k] >= need[k]) ? ['its limits are missing or below what every conforming device offers'] : []),
  ];
}

const sha = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
export interface KernelReceipt {
  schema: 'scenographist.kernel-receipt/v1';
  /** `kernels-pass`: every kernel is within its limits, twice. That says nothing about the device; see `evidence`. */
  result: 'kernels-pass' | 'kernels-fail' | 'not-finished';
  /** `gpu-reported`: the driver says it is a GPU. It becomes GPU evidence only with the operator's record of the machine. */
  evidence: 'none' | 'software-or-unknown-device' | 'gpu-reported';
  problems: string[];
  device: CandidateDevice | null;
  program: { sha256: string; arguments: string[] };
  specSha256: string; inputsSha256: string; expectedSha256: string;
  budget: Budget;
  /** Of each run, start-up included. Not a speed measurement. */
  milliseconds: number[];
  identicalRuns: boolean | null;
  verdicts: Verdict[];
}
/** Two runs of everything. `identity` runs the program again only to ask for what the first interface cannot report. */
export async function qualify(program: string, args: string[], { identity, budget = BUDGET, list = cases() }: { identity?: string[]; budget?: Budget; list?: Case[] } = {}): Promise<KernelReceipt> {
  const receipt: KernelReceipt = {
    schema: 'scenographist.kernel-receipt/v1', result: 'not-finished', evidence: 'none', problems: [], device: null,
    program: { sha256: sha(await readFile(program)), arguments: args },
    specSha256: sha(await readFile(new URL('./spec.json', import.meta.url))), inputsSha256: SPEC.fixtures.inputsSha256, expectedSha256: SPEC.fixtures.expectedSha256,
    budget, milliseconds: [], identicalRuns: null, verdicts: [],
  };
  try {
    const first = await runCandidate([program, ...args], list, budget), second = await runCandidate([program, ...args], list, budget);
    let device = first.device;
    const same = (a: CandidateDevice, b: CandidateDevice) => a.name === b.name && a.type === b.type && a.vendorId === b.vendorId && a.deviceId === b.deviceId;
    if (JSON.stringify(first.device) !== JSON.stringify(second.device)) receipt.problems.push('the device changed between two runs');
    if (identity) {
      const more = (await runCandidate([program, ...identity], [], budget)).device;
      if (same(device, more)) device = { ...more, ...device }; else receipt.problems.push('the two interfaces report different devices');
    }
    receipt.device = device;
    receipt.milliseconds = [first.milliseconds, second.milliseconds];
    receipt.identicalRuns = JSON.stringify(first.words) === JSON.stringify(second.words);
    receipt.verdicts = [first, second].flatMap((run, n) => list.map((c, i) => judge(c, unpack(run.words[i], KERNEL[c.kernel].out))).filter(v => n === 0 || !v.pass));
    receipt.result = receipt.verdicts.every(v => v.pass) ? 'kernels-pass' : 'kernels-fail';
    const against = [...receipt.problems, ...deviceProblems(device)];
    receipt.evidence = against.length ? 'software-or-unknown-device' : 'gpu-reported';
    receipt.problems = against;
  } catch (e) {
    if (!(e instanceof CandidateError)) throw e;
    receipt.problems.push(`${e.code}: ${e.message}`);
  }
  return receipt;
}
