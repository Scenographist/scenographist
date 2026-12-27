/**
 * The scene as it is now, against its saved takes (#10, #140): whether it still
 * matches the current take, and saving it as a take without saving it twice.
 */
import { useMemo } from "react";
import { useQuery, type QueryClient } from "@tanstack/react-query";
import type { Scene } from "@shared/scene";
import { takesSettings, workingSceneDiffers, type Take } from "@shared/takes";
import { apiRequest } from "@/lib/queryClient";

export type WorkingState = "same" | "changed" | "comparing" | "unknown";

/** Compares the open scene with its current take. `next` is the number a take saved now should get. */
export function useWorkingTake(scene: Scene, takes: Take[], enabled: boolean) {
  // The live scene names the current take first; a list can be older.
  const currentId = takesSettings(scene).currentTakeId ?? takes.find((t) => t.current)?.id ?? null;
  // A take's snapshot never changes, so it is read once.
  const read = useQuery<Take>({ queryKey: [`/api/takes/${currentId}`], enabled: enabled && !!currentId });
  const snapshot = read.data?.snapshot;
  const state = useMemo((): WorkingState => {
    if (!snapshot) return !currentId || read.isError ? "unknown" : "comparing";
    return workingSceneDiffers(snapshot, scene) ? "changed" : "same";
  }, [snapshot, currentId, read.isError, scene]);
  return { state, current: takes.find((t) => t.id === currentId) ?? null, next: Math.max(0, ...takes.map((t) => t.number)) + 1 };
}

const read = async <T>(url: string) => (await (await apiRequest("GET", url)).json()) as T;

/** The current or newest take, when it already holds exactly this scene. */
async function matchingTake(scene: Scene): Promise<Take | null> {
  const { takes } = await read<{ takes: Take[] }>(`/api/scenes/${scene.id}/takes`);
  const newest = takes.reduce<Take | null>((a, t) => (a && a.number > t.number ? a : t), null);
  const current = takes.find((t) => t.current);
  for (const take of newest === current ? [newest] : [newest, current]) {
    if (!take) continue;
    const { snapshot } = await read<Take>(`/api/takes/${take.id}`);
    if (snapshot && !workingSceneDiffers(snapshot, scene)) return take;
  }
  return null;
}

/**
 * The take that holds this scene, saved now unless one already does. The takes
 * are read first, so trying again after a lost reply finds the take that was
 * saved instead of saving a second one.
 */
export async function saveWorkingTake(client: QueryClient, scene: Scene): Promise<Take> {
  const found = await matchingTake(scene);
  if (found) return found;
  // A take is made from the scene on the server, which may not have the last edits yet.
  const stored = await read<Scene>(`/api/scenes/${scene.id}`);
  if (workingSceneDiffers(stored, scene))
    throw new Error("The scene on screen and the saved scene are not the same yet, so no take was saved. Wait until your changes are saved, then try again.");
  try {
    const take = await apiRequest("POST", `/api/scenes/${scene.id}/takes`, {})
      .then(async (reply) => (await reply.json()) as Take)
      .catch(async (error) => {
        // The take can exist although its reply was lost or its last step failed.
        const saved = await matchingTake(scene).catch(() => null);
        if (saved) return saved;
        throw error;
      });
    if (take.sceneRevision !== stored.revision)
      throw new Error(`The scene changed while it was being saved. Take ${take.number} holds the changed scene; check it before you use it.`);
    return take;
  } finally {
    // The new take is Current now, which the open scene and every takes list show.
    void client.invalidateQueries({ queryKey: [`/api/scenes/${scene.id}/takes`] });
    void client.invalidateQueries({ queryKey: ["/api/scenes", scene.id] });
  }
}
