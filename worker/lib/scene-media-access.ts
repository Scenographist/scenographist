// Private application records have dedicated authorization routes. A caller's
// ownership of the R2 namespace does not make these records scene attachments.
const privateNamespaces = new Set(["projects", "exports", "publications", "quarantine"]);

export function isOwnerSceneMedia(userId: string, key: string | null | undefined): key is string {
  const prefix = `users/${userId}/`;
  if (!key?.startsWith(prefix) || key.includes("..")) return false;
  const localPath = key.slice(prefix.length);
  const namespace = localPath.split("/", 1)[0];
  return !!namespace && !privateNamespaces.has(namespace);
}
