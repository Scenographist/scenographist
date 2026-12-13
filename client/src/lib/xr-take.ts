import type { Scene } from "@shared/scene";
import { xrWorldFromSnapshot, type XrViewpoint, type XrWorld } from "@shared/xr/navigation";

/**
 * #384: the read-only viewport adapter. It loads one frozen take and that
 * take's review viewpoints with GET requests only, and returns the frozen
 * XrWorld that VR navigates. Nothing here writes to the take or the scene.
 */
export async function loadXrWorld(takeId: string, sceneId: string, get: (url: string) => Promise<Response> = (url) => fetch(url, { credentials: "include" })): Promise<XrWorld> {
  const take = await get(`/api/takes/${encodeURIComponent(takeId)}`);
  if (!take.ok) throw new Error(`Take ${takeId} is not available (${take.status})`);
  const snapshot = ((await take.json()) as { snapshot?: Scene }).snapshot;
  if (!snapshot) throw new Error(`Take ${takeId} has no snapshot`);
  const vps = await get(`/api/scenes/${encodeURIComponent(sceneId)}/viewpoints?takeId=${encodeURIComponent(takeId)}`);
  const list = vps.ok ? ((await vps.json()) as { viewpoints?: (XrViewpoint & { takeId?: string | null })[] }).viewpoints ?? [] : [];
  // Viewpoints saved for this take, or for every take; never another take's.
  return xrWorldFromSnapshot(takeId, snapshot, list.filter((v) => (v.takeId ?? null) === null || v.takeId === takeId).map(({ id, name, position, target }) => ({ id, name, position, target })));
}
