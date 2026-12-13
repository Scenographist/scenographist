/** Renderer identity (#391): name, version and a digest of the renderer's own source as installed. */
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const RENDERER = { name: 'scenographist-native-cpu-reference', version: '0.1.0' } as const;
export const RENDER_ROOT = path.dirname(fileURLToPath(import.meta.url));

/** SHA-256 over sorted "path\0sha256\n" for every renderer source file (tests and fixtures excluded). */
export async function engineDigest(root = RENDER_ROOT): Promise<string> {
  const files = (await readdir(root)).filter(f => f.endsWith('.ts') && !f.endsWith('.test.ts')).sort();
  const h = createHash('sha256');
  for (const f of files) h.update(`${f}\0${createHash('sha256').update(await readFile(path.join(root, f))).digest('hex')}\n`);
  return h.digest('hex');
}
