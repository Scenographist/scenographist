/**
 * #444: runs the twelve kernels of native/render/kernels/spec.json on one candidate.
 *
 *   node --import tsx scripts/backend-spike/conformance.ts <binary> <webgpu|vulkan> [report.json]
 *
 * The device is software: the result is about arithmetic, not speed and not a GPU.
 */
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { cases, checkCase, judge, KERNEL, type Case } from '../../native/render/kernels/conformance';

/** Numbers as 32-bit words, by the letters in `types`, repeated. */
function pack(values: number[], types: string): number[] {
  const f = new Float32Array(1), bits = new Uint32Array(f.buffer);
  return values.map((x, i) => { if (types[i % types.length] === 'i') return x >>> 0; f[0] = x; return bits[0]; });
}
function unpack(words: number[], types: string): number[][] {
  const bits = Uint32Array.from(words), f = new Float32Array(bits.buffer), n = types.length;
  return Array.from({ length: words.length / n }, (_, r) => Array.from({ length: n }, (_, k) => (types[k] === 'i' ? bits[r * n + k] | 0 : f[r * n + k])));
}

export function conform(binary: string, candidate: string, list: Case[] = cases()) {
  list.forEach(checkCase);
  const jobs = list.map(c => ({ kernel: c.kernel, records: c.records.length, outputWords: KERNEL[c.kernel].out.length, params: pack(c.params.length ? c.params : [0], 'f'), input: pack(c.records.flat(), KERNEL[c.kernel].in) }));
  const { device, outputs } = JSON.parse(execFileSync(binary, [candidate, 'kernels'], { input: JSON.stringify(jobs), maxBuffer: 256 * 1024 * 1024 }).toString()) as { device: { type: string }; outputs: number[][] };
  if (device.type !== 'cpu') throw new Error('Expected a software device');
  return { schema: 'scenographist.backend-kernels/v1', candidate, evidence: 'software-device' as const, device, verdicts: list.map((c, i) => judge(c, unpack(outputs[i], KERNEL[c.kernel].out))) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [binary, candidate, file] = process.argv.slice(2), report = conform(binary, candidate);
  if (file) writeFileSync(file, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report.device));
  for (const v of report.verdicts) console.log(`${v.pass ? 'pass' : 'FAIL'}  ${v.kernel}: ${v.name}  ${v.scored}/${v.records} scored, ${v.failures} failures, worst ${v.worst.toFixed(3)} of the limit${v.first ? `\n      ${v.first}` : ''}`);
  if (!report.verdicts.every(v => v.pass)) process.exitCode = 1;
}
