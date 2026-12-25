/**
 * Allowlisted recipes (#388). A recipe id and version map to one fixed
 * executable entry point inside the agent install; assignments can never name
 * a path, command or interpreter. Unregistered versions are refused before any
 * input is fetched.
 */
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import type { FleetDeviceClass } from '../../shared/fleet';

export const AGENT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export interface RecipeEntry {
  id: string;
  version: string;
  /** Path relative to AGENT_ROOT. Fixed at build time. */
  entry: string;
  runtime: 'node';
  /** What the entry point computes on. A CPU reference stays 'cpu' on a machine that has a GPU. */
  device: FleetDeviceClass;
  /** Runs only where the kernel enforces its limits (limits.ts). Always so for a GPU recipe and on a rented machine. */
  enforcedLimits?: true;
  /** Inputs the recipe requires, by contract name. */
  inputs: string[];
  /** Outputs the recipe may write, by contract name. */
  outputs: string[];
}

export const RECIPES: readonly RecipeEntry[] = Object.freeze([
  // Synthetic fixture: copies its input, writes checkpoints, sleeps between them.
  // Used for bounded-execution, restart and cancellation tests only.
  { id: 'fixture.copy', version: '1', entry: 'agent/fixtures/copy-recipe.ts', runtime: 'node', device: 'cpu', inputs: ['source'], outputs: ['copy'] },
  // #391 F5: reference still from a frozen take (CPU reference renderer; GPU backend pending).
  { id: 'render.still', version: '1', entry: 'render/still-recipe.ts', runtime: 'node', device: 'cpu', inputs: ['take'], outputs: ['still', 'still-meta'] },
  // #392 H2: one frame of a shot; the parent shot assembles, publishes and settles once.
  { id: 'render.frame', version: '1', entry: 'render/frame-recipe.ts', runtime: 'node', device: 'cpu', inputs: ['take', 'plan'], outputs: ['frame', 'frame-meta'] },
  // #372 geometry: size, area and volume of each object in a take.
  { id: 'geometry.measure', version: '1', entry: 'compute/recipe.ts', runtime: 'node', device: 'cpu', inputs: ['take'], outputs: ['measure'] },
  // #372 simulation: direct light at chosen points, with shadows.
  { id: 'light.direct', version: '1', entry: 'compute/recipe.ts', runtime: 'node', device: 'cpu', inputs: ['take'], outputs: ['light'] },
  // #393 audio: a seamless ambience computed from sine waves. No model.
  { id: 'audio.ambience', version: '1', entry: 'compute/recipe.ts', runtime: 'node', device: 'cpu', inputs: [], outputs: ['stem', 'stem-meta'] },
  // #31 reconstruction: boxes from calibrated masks, by geometry. No model.
  { id: 'native-calibrated-box-fit', version: '1', entry: 'compute/recipe.ts', runtime: 'node', device: 'cpu', inputs: ['masks'], outputs: ['fit'] },
]);

export function resolveRecipe(id: string, version: string, registry: readonly RecipeEntry[] = RECIPES): RecipeEntry {
  const recipe = registry.find(r => r.id === id && r.version === version);
  if (!recipe) throw new Error(`Unregistered recipe ${id}@${version}`);
  return recipe;
}
