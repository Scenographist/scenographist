// Private application records have dedicated authorization routes. A caller's
// ownership of the R2 namespace does not make these records scene attachments.
const privateNamespaces = new Set(["projects", "exports", "publications", "quarantine"]);
const cadDisplayMesh = /^projects\/([\w-]+)\/cad\/[a-f0-9]{64}\.glb$/;

export function isOwnerSceneMedia(userId: string, key: string | null | undefined, sceneProjectId?: string): key is string {
  const prefix = `users/${userId}/`;
  if (!key?.startsWith(prefix) || key.includes("..")) return false;
  const localPath = key.slice(prefix.length);
  // CAD Apply has its own generated scene-media folder so project deletion
  // can collect all mesh versions. Project files remain private records.
  const mesh = cadDisplayMesh.exec(localPath);
  if (mesh && mesh[0] === localPath) return sceneProjectId === undefined || mesh[1] === sceneProjectId;
  const namespace = localPath.split("/", 1)[0];
  return !!namespace && !privateNamespaces.has(namespace);
}
