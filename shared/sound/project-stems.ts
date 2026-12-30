/**
 * Sounds kept in a project (#1113). A stem is an uploaded WAV with versions.
 * One version is one set of bytes: a draft until its rights are recorded, then
 * released, and withdrawn when it may no longer be used. Only a released
 * version can be placed in a scene or played by a reviewer.
 */
import { z } from "zod";
import { releasedAssetReferenceSchema, type ReleasedAssetReference } from "./ports";

export const STEM_MEDIA_TYPE = "audio/wav";
/** What browsers call a WAV file. */
export const WAV_TYPES: readonly string[] = [STEM_MEDIA_TYPE, "audio/x-wav", "audio/wave", "audio/vnd.wave"];
export const MAX_PROJECT_STEMS = 500;

export const RIGHTS_BASES = ["own", "licensed", "public_domain"] as const;
/** What the owner states about the right to use a sound. It is a statement, not a check. */
export const stemRightsSchema = z
  .object({
    basis: z.enum(RIGHTS_BASES),
    /** Who made the sound or holds the rights in it. */
    holder: z.string().trim().min(1, "Name who made the sound or holds its rights.").max(200),
    /** The licence and where it is written down. */
    licence: z.string().trim().max(500).default(""),
  })
  .strict()
  .refine((r) => r.basis !== "licensed" || r.licence !== "", { message: "Name the licence.", path: ["licence"] });
export type StemRights = z.infer<typeof stemRightsSchema>;

export const projectStemSchema = z.object({
  assetId: z.string().min(1).max(200),
  projectId: z.string().min(1),
  version: z.number().int().min(1),
  name: z.string().min(1).max(200),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  mediaType: z.literal(STEM_MEDIA_TYPE),
  byteLength: z.number().int().positive(),
  sampleRate: z.number().int().positive(),
  channels: z.number().int().min(1).max(2),
  /** Exact length: frames at sampleRate. */
  frames: z.number().int().positive(),
  bitsPerSample: z.number().int().positive(),
  state: z.enum(["draft", "released", "withdrawn"]),
  /** False when its file was deleted from the project, or failed a later safety check. */
  available: z.boolean(),
  rights: stemRightsSchema.nullable(),
  createdAt: z.string(),
  releasedAt: z.string().nullable(),
  withdrawnAt: z.string().nullable(),
  url: z.string().min(1),
});
export type ProjectStem = z.infer<typeof projectStemSchema>;

/** A sound a review link may play now. It says nothing about the project or the other sounds in it. */
export const reviewStemSchema = releasedAssetReferenceSchema.omit({ projectId: true });
export type ReviewStem = z.infer<typeof reviewStemSchema>;

/** The stem as the sound module names a released asset. */
export const stemReference = (s: ProjectStem): ReleasedAssetReference => ({
  assetId: s.assetId, projectId: s.projectId, version: s.version, sha256: s.sha256, mediaType: s.mediaType, byteLength: s.byteLength,
});
