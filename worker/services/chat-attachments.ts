import type { Env } from "../env";
import { ApiError, badRequest, forbidden } from "../lib/errors";
import { usableProjectFile } from "./projectFiles";

export interface ChatAttachment { id: string; name: string; type: "image" | "cad" | "pdf" | "other"; size: number; url: string }

const FILE_URL = /^\/api\/projects\/([^/?#]+)\/files\/([0-9a-f]{64})$/;
const CAD_NAME = /\.(dxf|dwg|obj|step|stp|stl|glb)$/i;

/**
 * Attachments of a chat message are files of the chat's own project (#1083).
 * Name, size and type come from the stored file, never from the request. The
 * caller has checked that the user owns the project.
 */
export async function checkedAttachments(
  env: Env, userId: string, projectId: string, attachments: readonly { url: string }[] | undefined,
): Promise<ChatAttachment[] | null> {
  if (!attachments?.length) return null;
  const ids = attachments.map(({ url }) => {
    const match = FILE_URL.exec(url);
    if (!match) {
      if (/^(users\/|\/api\/(projects|assets)\/)/.test(url)) throw forbidden("Attach files from this project only");
      throw badRequest("Attachments must be uploaded to the project first");
    }
    if (match[1] !== projectId) throw forbidden("Attach files from this project only");
    return match[2];
  });
  if (new Set(ids).size !== ids.length) throw badRequest("Attach each file only once");
  return Promise.all(ids.map(async (id) => {
    const file = await usableProjectFile(env, userId, projectId, id);
    if (!file) throw new ApiError(400, "An attached file is no longer in this project. Remove it, or upload it again.", { fileId: id });
    const name = file.customMetadata?.filename ?? id, type = file.httpMetadata?.contentType ?? "";
    return {
      id, name, size: file.size, url: `/api/projects/${projectId}/files/${id}`,
      type: type.startsWith("image/") ? "image" as const : type === "application/pdf" ? "pdf" as const
        : type.startsWith("model/") || CAD_NAME.test(name) ? "cad" as const : "other" as const,
    };
  }));
}
