/**
 * The scene as it is now, against its saved takes (#10, #140): whether it still
 * matches the current take, and saving it as a take without saving it twice.
 */
import { useMemo } from "react";
import { useQuery, type QueryClient } from "@tanstack/react-query";
import type { Scene } from "@shared/scene";
import { takesSettings, workingSceneDiffers, type Take } from "@shared/takes";
import { ApiResponseError, apiRequest } from "@/lib/queryClient";

export type WorkingState = "same" | "changed" | "comparing" | "unknown";

/** A new title counts as well: a restore leaves the title alone, but a take's package carries the take's own. */
const differs = (a: Scene, b: Scene) => a.title !== b.title || workingSceneDiffers(a, b);

/** The take the open scene is on. The scene names it first; a list can be older. */
const currentOf = (scene: Scene, takes: Take[]) => {
  const id = takesSettings(scene).currentTakeId;
  return takes.find((t) => (id ? t.id === id : t.current));
};

/**
 * Compares the open scene with its current take, or with the take named. There
 * may be no open scene. `next` is the number a take saved now should get.
 */
export function useWorkingTake(scene: Scene | undefined, takes: Take[], enabled: boolean, takeId?: string) {
  // The scene's own pointer works before the list is read.
  const currentId = takeId ?? (scene && (takesSettings(scene).currentTakeId ?? currentOf(scene, takes)?.id)) ?? null;
  // A take's snapshot never changes, so it is read once.
  const read = useQuery<Take>({ queryKey: [`/api/takes/${currentId}`], enabled: enabled && !!currentId });
  const snapshot = read.data?.snapshot;
  const state = useMemo((): WorkingState => {
    if (!snapshot || !scene) return !currentId || read.isError ? "unknown" : "comparing";
    return differs(snapshot, scene) ? "changed" : "same";
  }, [snapshot, currentId, read.isError, scene]);
  return { state, current: takes.find((t) => t.id === currentId) ?? null, next: Math.max(0, ...takes.map((t) => t.number)) + 1 };
}

const read = async <T>(url: string) => (await (await apiRequest("GET", url)).json()) as T;

/**
 * The current or newest take, when it already holds exactly this scene. The
 * current one first: it is the take the export button names.
 */
async function matchingTake(scene: Scene): Promise<Take | null> {
  const { takes } = await read<{ takes: Take[] }>(`/api/scenes/${scene.id}/takes`);
  const newest = takes.reduce<Take | null>((a, t) => (a && a.number > t.number ? a : t), null);
  const current = currentOf(scene, takes);
  for (const take of newest === current ? [current] : [current, newest]) {
    if (!take) continue;
    const { snapshot } = await read<Take>(`/api/takes/${take.id}`);
    if (snapshot && !differs(snapshot, scene)) return take;
  }
  return null;
}

/** The save got no answer, or a server failure: the take may exist all the same. */
export class TakeMaybeSavedError extends Error {
  constructor(override readonly cause: Error) {
    super(cause.message);
  }
}

/** The save in flight for each scene. It outlives the sheet that started it. */
const saving = new Map<string, { scene: Scene; take: Promise<Take> }>();

/**
 * The take that holds this scene, saved now unless one already does. A second
 * call while a save is in flight joins it; if the scene changed in between, it
 * waits and then looks again, so one scene never gets two takes.
 */
export function saveWorkingTake(client: QueryClient, scene: Scene): Promise<Take> {
  const before = saving.get(scene.id);
  if (before && !differs(before.scene, scene)) return before.take;
  const save = () => findOrSave(client, scene);
  const take = (before ? before.take.then(save, save) : save()).finally(() => {
    if (saving.get(scene.id)?.take === take) saving.delete(scene.id);
  });
  saving.set(scene.id, { scene, take });
  return take;
}

/**
 * The takes are read first, so trying again after a lost reply finds the take
 * that was saved instead of saving a second one.
 */
async function findOrSave(client: QueryClient, scene: Scene): Promise<Take> {
  const found = await matchingTake(scene);
  if (found) return found;
  // A take is made from the scene on the server, which may not have the last edits yet.
  const stored = await read<Scene>(`/api/scenes/${scene.id}`);
  if (differs(stored, scene))
    throw new Error("The scene on screen and the saved scene are not the same yet, so no take was saved. Wait until your changes are saved, then try again.");
  try {
    const take = await apiRequest("POST", `/api/scenes/${scene.id}/takes`, {})
      .then(async (reply) => (await reply.json()) as Take)
      .catch(async (error) => {
        // The take can exist although its reply was lost or its last step failed.
        const saved = await matchingTake(scene).catch(() => null);
        if (saved) return saved;
        throw error instanceof ApiResponseError && error.status < 500 ? error : new TakeMaybeSavedError(error);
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
