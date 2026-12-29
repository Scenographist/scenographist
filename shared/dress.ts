/**
 * Dress mode shared types (#9). A generation job tied to one scene object.
 */
import { z } from "zod";
import { TYPED_EQUIPMENT } from "./equipment/kinds";
import type { Scene, SceneObject } from "./scene";

/** Kinds left as they are when a blockout is dressed: scale proxies, voids, and equipment, whose shape comes from its settings. */
export const UNDRESSED_KINDS: ReadonlySet<string> = new Set(["figure", "opening", "world", ...TYPED_EQUIPMENT]);

/** Objects "Dress this blockout" would generate: undressed, visible, dressable kinds. */
export function objectsToDress(scene: Pick<Scene, "objects">): SceneObject[] {
  return scene.objects.filter(
    (o) => o.status === "blockout" && o.visible && !UNDRESSED_KINDS.has(o.kind),
  );
}
export function dressableObjects(scene: Pick<Scene, "objects">): SceneObject[] {
  return scene.objects.filter((o) => !UNDRESSED_KINDS.has(o.kind));
}

export const qualitySchema = z.enum(["draft", "final"]);
export type Quality = z.infer<typeof qualitySchema>;
export const jobKindSchema = z.string().min(1).max(40);
/**
 * blocked, interrupted and cancelled (#159) end a job with a reason
 * (status_reason). Only an interrupted job can be retried.
 */
export type JobStatus = "queued" | "running" | "succeeded" | "failed" | "blocked" | "interrupted" | "cancelled";
export const JOB_STATUSES = ["queued", "running", "succeeded", "failed", "blocked", "interrupted", "cancelled"] as const;
export const RECONCILIATION_REQUIRED =
  "The provider outcome is unknown. Reconcile the existing job and its charge before requesting new work.";

export interface GenerationJob {
  id: string;
  kind: string;
  mode: string | null;
  status: JobStatus;
  projectId: string | null;
  sceneId: string | null;
  objectId: string | null;
  quality: Quality | null;
  provider: string | null;
  costCredits: number | null;
  supersededBy: string | null;
  candidateIndex: number | null;
  batchId: string | null;
  progress: number;
  prompt: string | null;
  thumbnailUrl: string | null;
  url: string | null;
  outputKeys: string[];
  assetKey: string | null;
  triangleCount: number | null;
  bbox: { width: number; depth: number; height: number } | null;
  error: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
  updatedAt: string;
  /** #159: why a blocked, interrupted or cancelled job stopped; absent otherwise. */
  reason?: string | null;
  reconciliationRequired?: true;
  /** Made from a picture, which has its own price. */
  fromReference?: true;
}

export interface Estimate {
  objects: {
    objectId: string;
    provider: string;
    quality: Quality;
    credits: number;
    minutes: number;
    /** Dress all does not make this again: an equal request is being made, has a result, or its outcome is unknown. */
    already?: true;
  }[];
  totalCredits: number;
  totalMinutes: number;
}

/** "fills 94% of 3.2 × 0.9 × 1.1 m": the smallest-axis fill, after uniform scaling. */
export function fitRatio(
  mesh: { width: number; depth: number; height: number },
  box: { width: number; depth: number; height: number },
) {
  const scale = Math.min(
    box.width / mesh.width,
    box.depth / mesh.depth,
    box.height / mesh.height,
  );
  const filled =
    (mesh.width * scale * mesh.depth * scale * mesh.height * scale) /
    (box.width * box.depth * box.height);
  return { scale, percent: Math.round(filled * 100) };
}

/** scene.settings.dress: the triangle budget and the scene style for prompts. */
export const dressSettingsSchema = z
  .object({
    triangleTarget: z.number().int().positive().max(100_000_000),
    style: z.string().max(200).optional(),
  })
  .strict();
export type DressSettings = z.infer<typeof dressSettingsSchema>;
export const DEFAULT_TRIANGLE_TARGET = 500_000;
export function dressSettings(scene: { settings: Record<string, unknown> }): DressSettings {
  const parsed = dressSettingsSchema.safeParse(scene.settings.dress);
  return parsed.success ? parsed.data : { triangleTarget: DEFAULT_TRIANGLE_TARGET };
}
