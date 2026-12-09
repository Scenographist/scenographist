import type { Env } from "../env";

/** R2 prefix of a project's uploaded files (#152). */
export const projectFilePrefix = (userId: string, projectId: string) =>
  `users/${userId}/projects/${projectId}/files/`;

/** R2 key of a project's brief draft (#134), outside the Files listing. */
export const briefDraftKey = (userId: string, projectId: string) =>
  `users/${userId}/projects/${projectId}/brief-draft.json`;

/** Remove every uploaded file of a project, page by page. */
export async function deleteProjectFiles(env: Env, userId: string, projectId: string): Promise<void> {
  let cursor: string | undefined;
  do {
    const page = await env.BUCKET.list({ prefix: projectFilePrefix(userId, projectId), cursor });
    if (page.objects.length) await env.BUCKET.delete(page.objects.map((o) => o.key));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
}
