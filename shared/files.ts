import { z } from "zod";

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
});
export type ProjectFile = z.infer<typeof projectFileSchema>;

export const MAX_PROJECT_FILE_BYTES = 25 * 1024 * 1024;
