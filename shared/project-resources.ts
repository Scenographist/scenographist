import { z } from "zod";
import { evidenceUse } from "./project-evidence";
import { FILE_ORIGINS } from "./files";

export const RESOURCE_KINDS = ["file", "reference", "generated", "package", "publication"] as const;
export type ResourceKind = (typeof RESOURCE_KINDS)[number];
export const RESOURCE_ACTIONS = ["open", "download", "delete", "uses"] as const;

/** One thing a project holds, whatever stored it. Never carries a storage key or the bytes. */
export const projectResourceSchema = z.object({
  kind: z.enum(RESOURCE_KINDS),
  id: z.string(),
  name: z.string(),
  origin: z.enum([...FILE_ORIGINS, "reference", "export"]),
  contentType: z.string().nullable(),
  size: z.number().int().nullable(),
  /** SHA-256 of the bytes, when it was recorded. Null is unknown, not "unchanged". */
  digest: z.string().nullable(),
  /** What tells two versions apart: the digest of a file, or the scene revision a result was made from. */
  version: z.string().nullable(),
  status: z.enum(["ready", "withdrawn", "working", "failed"]),
  /**
   * Uses the owner approved for this exact version (#546), and still valid.
   * Empty means none: nothing here may be read as permission to publish or train.
   */
  approvedUses: z.array(evidenceUse),
  createdAt: z.string(),
  url: z.string().nullable(),
  thumbnailUrl: z.string().nullable(),
  actions: z.array(z.enum(RESOURCE_ACTIONS)),
}).strict();
export type ProjectResource = z.infer<typeof projectResourceSchema>;
export const MAX_RESOURCE_PAGE = 100;
