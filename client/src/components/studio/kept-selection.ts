/**
 * What was selected in a scene, kept for when it is opened again (#149, #543):
 * by this tab for a reload, and on this device for the last scenes, as the last
 * workspace is. Stored with the account and scene it belongs to and restored
 * only for both, and only for objects that still exist.
 */
import { useEffect, useRef, type MutableRefObject } from "react";
import type { Scene } from "@shared/scene";

export const TAB_SELECTION_KEY = "scenographist.field-selection";
export const SCENE_SELECTIONS_KEY = "scenographist.scene-selections";
/** Enough for the scenes somebody goes between, and for a selection worth keeping. */
const SCENES = 20, OBJECTS = 200;
type Kept = { scene: string; ids: string[] };

function store(kind: "sessionStorage" | "localStorage"): Storage | undefined {
  try { return window[kind]; } catch { return undefined; }
}
function parse(storage: Storage | undefined, key: string): Record<string, unknown> | null {
  try { return JSON.parse(storage?.getItem(key) ?? "null") as Record<string, unknown> | null; } catch { return null; }
}
const recent = (account: string): Kept[] => {
  const kept = parse(store("localStorage"), SCENE_SELECTIONS_KEY);
  return kept?.account === account && Array.isArray(kept.scenes) ? (kept.scenes as Kept[]).filter((s) => typeof s?.scene === "string" && Array.isArray(s.ids)) : [];
};

export function readSelection(account: string, scene: Pick<Scene, "id" | "objects">): string[] {
  const tab = parse(store("sessionStorage"), TAB_SELECTION_KEY);
  // This tab's own answer comes first, also when it is that nothing was selected.
  const ids = tab?.account === account && tab.scene === scene.id && Array.isArray(tab.ids) ? tab.ids : recent(account).find((s) => s.scene === scene.id)?.ids ?? [];
  return scene.objects.filter((o) => ids.includes(o.id)).map((o) => o.id);
}

export function storeSelection(account: string, scene: string, ids: string[]) {
  try {
    store("sessionStorage")?.setItem(TAB_SELECTION_KEY, JSON.stringify({ account, scene, ids }));
  } catch { /* Blocked storage: the selection lasts for this visit only. */ }
  try {
    const others = recent(account).filter((s) => s.scene !== scene), keep = ids.length > 0 && ids.length <= OBJECTS;
    store("localStorage")?.setItem(SCENE_SELECTIONS_KEY, JSON.stringify({ account, scenes: [...(keep ? [{ scene, ids }] : []), ...others].slice(0, SCENES) }));
  } catch { /* The same. */ }
}

/**
 * Call after the effect that clears the selection for a new scene. `restored` is
 * set to an object that was selected again rather than chosen: its panel stays shut.
 */
export function useKeptSelection(account: string | undefined, scene: Scene | undefined, selected: string[], setSelected: (ids: string[]) => void, restored?: MutableRefObject<string | null>) {
  const opened = useRef<string>();
  useEffect(() => {
    if (!scene) opened.current = undefined;
    if (!account || !scene) return;
    // Once, as the scene opens; from then on the person's choices are stored.
    const visit = `${account}:${scene.id}`;
    if (opened.current !== visit) {
      // Straight from another scene, what is selected is still that one's: it is being cleared.
      const moved = !!opened.current;
      opened.current = visit;
      const kept = selected.length && !moved ? [] : readSelection(account, scene);
      if (kept.length) {
        if (restored) restored.current = kept.length === 1 ? kept[0] : null;
        setSelected(kept);
        return;
      }
      if (moved) return;
    }
    storeSelection(account, scene.id, selected);
  }, [account, scene?.id, selected, setSelected]);
}
