/** Test only: a candidate program that answers from the CPU reference, or misbehaves in one named way. No device of any kind. */
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { KERNEL, type KernelId } from '../kernels/conformance';
import { pack, unpack } from '../kernels/qualify';

const [mode, file] = process.argv.slice(2);
if (mode === 'crash') { console.error('panicked: device lost'); process.exit(101); }
if (mode === 'hang') { const child = spawn('sleep', ['600']); writeFileSync(file, `${process.pid} ${child.pid}`); process.on('SIGTERM', () => {}); setInterval(() => {}, 1000); }
else {
  const jobs = JSON.parse(readFileSync(0, 'utf8')) as { kernel: KernelId; records: number; outputWords: number; params: number[]; input: number[] }[];
  const outputs = jobs.map(j => {
    const k = KERNEL[j.kernel], params = unpack(j.params, 'f').flat();
    return pack(unpack(j.input, k.in).flatMap(r => k.reference(r, params)), k.out);
  });
  if (mode === 'wrong') outputs[0][0] ^= 1 << 20;
  if (mode === 'short') outputs[3].pop();
  if (mode === 'missing') outputs.pop();
  if (mode === 'flood') console.log('x'.repeat(20_000_000));
  const claimed = { name: 'Synthetic GPU 9', type: 'discrete', driver: 'synthetic', driverInfo: '1.0', vendorId: 1, deviceId: mode === 'swap' ? process.pid : 2, subPixelPrecisionBits: 8,
    limits: { maxInvocationsPerWorkgroup: 256, maxWorkgroupsPerDispatch: 65535, maxStorageBindingBytes: 2 ** 27 } };
  console.log(mode === 'text' ? 'hello' : JSON.stringify({ device: mode === 'software' ? { ...claimed, name: 'llvmpipe (LLVM 19)' } : claimed, outputs }));
}
