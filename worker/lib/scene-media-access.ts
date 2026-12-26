import { userRoot } from "./storage-keys";
// Private application records have dedicated authorization routes. A caller's
// ownership of the R2 namespace does not make these records scene attachments.
// CAD display meshes are scene attachments stored under the project prefix.
const privateNamespaces = new Set(["projects", "exports", "publications", "quarantine"]);

// The one exception: the display mesh of a saved CAD part (services/cad-design.ts).
// It lives under its project so project deletion clears it, but a scene object
// references it like any other mesh. Only that exact content-addressed name counts.
const cadDisplayMesh = /^projects\/([^/]+)\/cad\/[0-9a-f]{64}\.glb$/;

export function isOwnerSceneMedia(userId: string, key: string | null | undefined, sceneProjectId?: string): key is string {
  const prefix = userRoot(userId);
  if (!key?.startsWith(prefix) || key.includes("..")) return false;
  const localPath = key.slice(prefix.length);
  // CAD Apply has its own generated scene-media folder so project deletion
  // can collect all mesh versions. Project files remain private records.
  const mesh = cadDisplayMesh.exec(localPath);
  if (mesh && mesh[0] === localPath) return sceneProjectId === undefined || mesh[1] === sceneProjectId;
  const namespace = localPath.split("/", 1)[0];
  if (!namespace) return false;
  return !privateNamespaces.has(namespace);
}
