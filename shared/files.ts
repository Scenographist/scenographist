/** A file a user uploaded to one of their projects (#152). */
export interface ProjectFile {
  /** SHA-256 of the bytes, hex: the same file in the same project is one file. */
  id: string;
  projectId: string;
  name: string;
  contentType: string;
  size: number;
  createdAt: string;
  url: string;
}

export const MAX_PROJECT_FILE_BYTES = 25 * 1024 * 1024;
