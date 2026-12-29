/** Renderer identity (#391): name, version and a digest of the renderer's own source as installed. */
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const RENDERER = { name: 'scenographist-native-cpu-reference', version: '0.1.0' } as const;
export const RENDER_ROOT = path.dirname(fileURLToPath(import.meta.url));

/** Shared source that decides pixels: lens, beam and light-output formulas, turning a pose, boxes, the holes in walls, the place and parts of an uploaded model, and what a score's cues do. */
const SHARED = ['export/box-glb.ts', 'glb-envelope.ts', 'glb-parts.ts', 'lens/film/optics.ts', 'lens/film/schema.ts', 'lens/games/doorways.ts', 'lens/geometry.ts', 'lens/stage/light.ts', 'part-tree.ts',
  'playback/engine.ts', 'playback/scene-state.ts', 'playback/score.ts', 'playback/score48.ts', 'playback/ticks.ts'].map(f => path.join(RENDER_ROOT, '../../shared', f));

/** SHA-256 over sorted "path\0sha256\n" for every renderer source file (tests and fixtures excluded), then the shared files. */
export async function engineDigest(root = RENDER_ROOT): Promise<string> {
  const files = (await readdir(root)).filter(f => f.endsWith('.ts') && !f.endsWith('.test.ts')).sort();
  const h = createHash('sha256');
  for (const f of files) h.update(`${f}\0${createHash('sha256').update(await readFile(path.join(root, f))).digest('hex')}\n`);
  for (const f of SHARED) h.update(`shared/${path.basename(path.dirname(f))}/${path.basename(f)}\0${createHash('sha256').update(await readFile(f)).digest('hex')}\n`);
  return h.digest('hex');
}
