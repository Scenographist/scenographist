/**
 * Registration point for the files a handoff package contains (#20).
 *
 * Each contributor names the packs it belongs to, plans its files as a pure
 * function of the scene (plus any extra data it loads), and writes one file at
 * a time. Built-in writers register in ./contributors.ts; other issues (the
 * build sheet's cut list, #24) register theirs the same way.
 */
import type { Env } from "../../env";
import type { Scene } from "../../../shared/scene";

export type PackKind = "previs" | "stage" | "engine" | "bim";
export const PACK_KINDS: PackKind[] = ["previs", "stage", "engine", "bim"];
export type Fidelity = "exact" | "visual_only";

export interface PlannedFile {
  path: string;
  writer: string;
  estimatedBytes: number;
  fidelity: Fidelity;
}

export interface ExportContext {
  env: Env;
  userId: string;
  sceneId: string;
  /** Options the package was created with (for example the engine target). */
  options?: Record<string, unknown>;
  /** The scene document being exported (the package snapshot). */
  scene?: Scene;
}

export interface FileContributor {
  /** Writer id, unique; stored on each export_files row. */
  id: string;
  packs: PackKind[];
  /** Extra data needed at plan and write time (for example stored file sizes). */
  load?(ctx: ExportContext): Promise<unknown>;
  /** Pure: the files this contributor will write for the scene. */
  plan(scene: Scene, extra: unknown): PlannedFile[];
  /** Write one planned file. Never loads more than one mesh at a time. */
  write(
    path: string,
    scene: Scene,
    extra: unknown,
    ctx: ExportContext,
  ): Promise<Uint8Array | string>;
}

const contributors = new Map<string, FileContributor>();

export function registerFileContributor(c: FileContributor): void {
  if (contributors.has(c.id))
    throw new Error(`Export contributor already registered: ${c.id}`);
  contributors.set(c.id, c);
}

export function contributorsFor(pack: PackKind): FileContributor[] {
  return [...contributors.values()].filter((c) => c.packs.includes(pack));
}

export function contributor(id: string): FileContributor | undefined {
  return contributors.get(id);
}
