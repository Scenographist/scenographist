/**
 * #444, #446: runs the twelve kernels of native/render/kernels/spec.json on one candidate, twice, and writes a receipt.
 *
 *   node --import tsx scripts/backend-spike/conformance.ts <binary> <webgpu|vulkan> [receipt.json] [--hardware]
 *
 * Without --hardware only a software device is accepted, and the result is about
 * arithmetic, not about a GPU. With it, only a real one is. Exit code: 0 the
 * kernels pass, and with --hardware the driver also reports a GPU; 1 otherwise.
 */
import { writeFileSync } from 'node:fs';
import { qualify } from '../../native/render/kernels/qualify';

const words = process.argv.slice(2), hardware = words.includes('--hardware'), [binary, candidate, file] = words.filter(w => w !== '--hardware');
if (!binary || !['webgpu', 'vulkan'].includes(candidate)) { console.error('usage: conformance.ts <binary> <webgpu|vulkan> [receipt.json] [--hardware]'); process.exit(2); }
const kind = hardware ? ['hardware'] : [];
// WebGPU does not report sub-pixel precision; Vulkan reports it for the same device.
const receipt = await qualify(binary, [candidate, 'kernels', ...kind], { identity: ['vulkan', 'kernels', ...kind] });
if (file) writeFileSync(file, JSON.stringify(receipt, null, 2) + '\n');
console.log(JSON.stringify(receipt.device));
for (const v of receipt.verdicts) console.log(`${v.pass ? 'pass' : 'FAIL'}  ${v.kernel}: ${v.name}  ${v.scored}/${v.records} scored, ${v.failures} failures, worst ${v.worst.toFixed(3)} of the limit${v.first ? `\n      ${v.first}` : ''}`);
console.log(`${receipt.result}; evidence: ${receipt.evidence}${receipt.problems.map(p => `\n  ${p}`).join('')}`);
if (receipt.result !== 'kernels-pass' || (hardware && receipt.evidence !== 'gpu-reported')) process.exitCode = 1;
