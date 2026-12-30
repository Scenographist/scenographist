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
  /**
   * The take the package was created from, captured once at creation (#488).
   * Undefined for a package stored before the record existed: the take row is
   * read instead, as it was then.
   */
  take?: TakeSource;
  /** The day the package was asked for (YYYY-MM-DD). Its drawings show it, so a file written again after midnight stays the same. */
  day?: string;
  /** The pack, and the snapshot before its options. Set when a file is written. */
  kind?: PackKind;
  original?: Scene;
}

/** A take's identity as a package froze it: every file states this, not the live row. */
export interface TakeSource {
  id: string;
  number: number;
  name: string;
  revision: number;
}

/** Read export_packages.take_source; undefined when absent or not a record. */
export function parseTakeSource(stored: string | null | undefined): TakeSource | undefined {
  if (!stored) return undefined;
  try {
    const t = JSON.parse(stored) as Partial<TakeSource> | null;
    return t && typeof t.id === "string" && typeof t.number === "number" && typeof t.name === "string" && typeof t.revision === "number"
      ? { id: t.id, number: t.number, name: t.name, revision: t.revision }
      : undefined;
  } catch {
    return undefined;
  }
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
