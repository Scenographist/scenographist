import { z } from "zod";

/** How a file came into the project. Files stored before this was recorded read as `upload`. */
export const FILE_ORIGINS = ["upload", "markup", "sketch", "chat-attachment", "generated", "import"] as const;
export type FileOrigin = (typeof FILE_ORIGINS)[number];

/** A file a user uploaded to one of their projects (#152). */
export const projectFileSchema = z.object({
  /** SHA-256 of the bytes, scoped to this owner and project. */
  id: z.string().regex(/^[0-9a-f]{64}$/),
  projectId: z.string().min(1),
  name: z.string().min(1).max(200),
  contentType: z.string().min(1).max(200),
  size: z.number().int().positive(),
  createdAt: z.string().datetime(),
  url: z.string().min(1),
  origin: z.enum(FILE_ORIGINS).optional(),
  /** The project file this one was made from, such as the photo under a markup. */
  sourceFileId: z.string().optional(),
  /** `withdrawn`: its safety check was withdrawn, so it can only be deleted. */
  status: z.enum(["ready", "withdrawn"]).optional(),
  /** A small picture of the file, when one was saved. Never the original. */
  thumbnailUrl: z.string().optional(),
});
export type ProjectFile = z.infer<typeof projectFileSchema>;

export const MAX_PROJECT_FILE_BYTES = 25 * 1024 * 1024;
/** The small picture a browser makes at upload. */
export const MAX_THUMBNAIL_BYTES = 64 * 1024;
export const THUMBNAIL_EDGE = 256;
export const MAX_FILE_PAGE = 200;

/** Something that still uses a file. Names are the owner's own. */
export const fileReferenceSchema = z.object({
  kind: z.enum(["scene", "take", "publication", "package", "breakdown", "message", "draft", "file", "job", "plan", "sound", "source", "other"]),
  id: z.string(),
  name: z.string().nullable(),
  /** In Recently deleted, so it can still be restored. */
  deleted: z.boolean(),
});
export type FileReference = z.infer<typeof fileReferenceSchema>;
