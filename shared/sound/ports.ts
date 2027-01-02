/**
 * Spatial sound (#387): the narrow views this module consumes from other
 * owners' contracts. Nothing here defines those contracts. Each port is the
 * smallest shape S10 reads, so a real implementation from its owner can be
 * passed in unchanged once it exists; until then tests pass local adapters.
 *
 * - Released asset references and authorisation: S05 (#374 takes, #363
 *   release). S10 never decides who may read an asset; it asks.
 * - Timing: S09 (#380). Integer ticks and a rational frame rate.
 * - Take identity: S05 (#374). A frozen take is named by a content digest.
 *
 * The requirements S10 has of these owners are listed in docs/spatial-sound.md.
 */
import { z } from "zod";

const sha256 = z
  .string()
  .regex(/^[0-9a-f]{64}$/, "SHA-256 as 64 lowercase hex");
const key = z
  .string()
  .min(1)
  .max(200)
  .refine(
    (v) => v.trim() === v && v.length > 0,
    "IDs must not have surrounding spaces",
  );

/** S05's released asset, as S10 reads it. A reference names one immutable version. */
export const releasedAssetReferenceSchema = z
  .object({
    assetId: key,
    projectId: key,
    version: z.number().int().min(1),
    sha256,
    mediaType: z.string().min(1).max(100),
    byteLength: z.number().int().nonnegative(),
  })
  .strict();
export type ReleasedAssetReference = z.infer<
  typeof releasedAssetReferenceSchema
>;

/** What a sound layout stores: enough to find the asset and prove its bytes. */
export const stemReferenceSchema = z
  .object({ assetId: key, version: z.number().int().min(1), sha256 })
  .strict();
export type StemReference = z.infer<typeof stemReferenceSchema>;

export type AuthorityDecision =
  | { allowed: true }
  | {
      allowed: false;
      reason: "not_project_member" | "version_not_released" | "asset_not_found";
    };

/** S05's decision on one read. S10 asks before reading or decoding any bytes. */
export interface AssetAuthority {
  decide(request: {
    actorId: string;
    projectId: string;
    assetId: string;
    version: number;
  }): Promise<AuthorityDecision>;
}

/** S05's byte store for released assets. Null means the bytes are not there. */
export interface AssetBytes {
  read(assetId: string, version: number): Promise<Uint8Array | null>;
  /**
   * The small copy for playing (#1209) and the digest of the sound it was made
   * from. Null when there is none to have, and then `read` decides. A store
   * that serves an export leaves this out.
   */
  preview?(assetId: string, version: number): Promise<{ sha256: string; bytes: Uint8Array } | null>;
}

/** S09's time basis: integer ticks, an integer tick rate and a rational frame rate. */
export const timeBaseSchema = z
  .object({
    ticksPerSecond: z.number().int().min(1).max(1_000_000_000),
    frameRate: z
      .object({
        numerator: z.number().int().min(1),
        denominator: z.number().int().min(1),
      })
      .strict(),
  })
  .strict();
export type TimeBase = z.infer<typeof timeBaseSchema>;

/** S09's loop policy for a playback range: half-open [startTick, endTick). */
export const loopPolicySchema = z
  .object({
    startTick: z.number().int().min(0),
    endTick: z.number().int().min(1),
  })
  .strict()
  .refine((l) => l.endTick > l.startTick, "A loop must end after it starts");
export type LoopPolicy = z.infer<typeof loopPolicySchema>;

/** S05's frozen take identity. */
export interface TakeIdentity {
  takeId: string;
  /** Content digest of the frozen snapshot (SHA-256 hex). */
  digest: string;
  sceneRevision: number;
}

export const portSchemas = { sha256, key };
