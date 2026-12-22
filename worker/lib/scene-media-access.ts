// Private application records have dedicated authorization routes. A caller's
// ownership of the R2 namespace does not make these records scene attachments.
// CAD display meshes are scene attachments stored under the project prefix.
const privateNamespaces = new Set(["projects", "exports", "publications", "quarantine"]);
const cadDisplayMesh = /^projects\/[^/]+\/cad\/[0-9a-f]{64}\.glb$/;

// The one exception: the display mesh of a saved CAD part (services/cad-design.ts).
// It lives under its project so project deletion clears it, but a scene object
// references it like any other mesh. Only that exact content-addressed name counts.
const cadDisplayMesh = /^projects\/[^/]+\/cad\/[0-9a-f]{64}\.glb$/;

export function isOwnerSceneMedia(userId: string, key: string | null | undefined): key is string {
  const prefix = `users/${userId}/`;
  if (!key?.startsWith(prefix) || key.includes("..")) return false;
  const localPath = key.slice(prefix.length);
  if (cadDisplayMesh.test(localPath)) return true;
  const namespace = localPath.split("/", 1)[0];
  if (!namespace) return false;
  if (cadDisplayMesh.test(localPath)) return true;
  return !privateNamespaces.has(namespace);
}
