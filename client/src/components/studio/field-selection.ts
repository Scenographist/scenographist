/**
 * The object chosen in Field mode, kept for a reload of this tab (#543). It is
 * stored with the account and scene it belongs to and restored only for both,
 * and only for objects that still exist.
 */
import { useEffect, useRef } from "react";
import type { Scene } from "@shared/scene";

export const FIELD_SELECTION_KEY = "scenographist.field-selection";

function store(): Storage | undefined {
  try { return window.sessionStorage; } catch { return undefined; }
}

export function readFieldSelection(account: string, scene: Pick<Scene, "id" | "objects">, storage: Pick<Storage, "getItem"> | undefined = store()): string[] {
  try {
    const kept = JSON.parse(storage?.getItem(FIELD_SELECTION_KEY) ?? "null") as { account?: unknown; scene?: unknown; ids?: unknown } | null;
    if (kept?.account !== account || kept.scene !== scene.id || !Array.isArray(kept.ids)) return [];
    const ids = kept.ids;
    return scene.objects.filter((o) => ids.includes(o.id)).map((o) => o.id);
  } catch {
    return [];
  }
}

export function storeFieldSelection(account: string, scene: string, ids: string[], storage: Pick<Storage, "setItem" | "removeItem"> | undefined = store()) {
  try {
    if (ids.length) storage?.setItem(FIELD_SELECTION_KEY, JSON.stringify({ account, scene, ids }));
    else storage?.removeItem(FIELD_SELECTION_KEY);
  } catch {
    // Blocked storage: the selection lasts for this visit only.
  }
}

/** Call after the effect that clears the selection for a new scene. */
export function useFieldSelection(account: string | undefined, scene: Scene | undefined, field: boolean, selected: string[], setSelected: (ids: string[]) => void) {
  const opened = useRef<string>();
  useEffect(() => {
    if (!account || !scene) return;
    // Once, as the scene opens; from then on the person's choices are stored.
    const visit = `${account}:${scene.id}`;
    if (opened.current !== visit) {
      opened.current = visit;
      const kept = field && !selected.length ? readFieldSelection(account, scene) : [];
      if (kept.length) { setSelected(kept); return; }
    }
    storeFieldSelection(account, scene.id, field ? selected : []);
  }, [account, scene?.id, field, selected, setSelected]);
}
