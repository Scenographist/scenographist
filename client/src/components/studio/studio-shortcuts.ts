/**
 * Studio selection and part view shortcuts, registered through the shared
 * registry so they appear in the command palette and the shortcuts overlay.
 * Each one is disabled where its key belongs to something else: fields keep
 * ⌘A, focused controls keep Enter, and Escape is only taken in a part view
 * (the Blockout workspace, which also uses it, is not mounted there).
 */
import { useEffect, useRef } from "react";
import type { Scene } from "@shared/scene";
import { registerShortcut } from "@/lib/shortcuts";
import type { StudioMode } from "./mode-panels";

/** Focus in a field or on a control: plain keys belong to it, not to Studio. */
export function focusOwnsKeys(element: Element | null) {
  return !!element?.closest?.(
    "input,textarea,select,button,summary,a[href],[contenteditable]:not([contenteditable=false]),[role=combobox],[role=button],[role=slider],[role=treeitem],[role=menuitem],[role=option],[role=tab]",
  );
}
export function typingIn(element: Element | null) {
  return !!element?.closest?.(
    "input,textarea,select,[contenteditable]:not([contenteditable=false]),[role=combobox]",
  );
}

/** I in Advanced ("Studio panel: Inspector") takes focus to that panel. Not
 * into its Name field: the single-key shortcuts would be typed there. */
export function focusInspector() {
  const panel = document.querySelector<HTMLElement>(
    'aside:has(input[aria-label="Name"]), aside[aria-label="Scene summary"], aside[aria-label="Selection"], aside[aria-label="Inspector"]',
  );
  if (!panel) return;
  if (panel.tabIndex < 0) panel.tabIndex = -1;
  panel.style.outlineOffset = "-2px";
  panel.focus();
}

export function useStudioShortcuts(state: {
  scene: Scene | undefined;
  selected: string[];
  isolated: string | null;
  mode: StudioMode;
  setSelected: (ids: string[]) => void;
  setIsolated: (id: string | null) => void;
  setExplode: (update: (value: number) => number) => void;
  openDressAll: () => void;
  /** The simple Studio has no modes: there the key works while Finish is open in Precision. */
  finishOpen?: { current: boolean };
}) {
  // Live values for shortcuts that register once.
  const live = useRef(state);
  live.current = state;
  useEffect(() => {
    const single = () => {
      const { scene, selected, isolated } = live.current;
      const object =
        selected.length === 1 ? scene?.objects.find((o) => o.id === selected[0]) : undefined;
      return !isolated && object && object.kind !== "part" ? object : undefined;
    };
    const stepExplode = (delta: number) =>
      live.current.setExplode(
        (v) => Math.round(Math.min(1, Math.max(0, v + delta)) * 10) / 10,
      );
    const unregister = [
      registerShortcut({
        id: "studio-dress-all",
        label: "Dress: open Dress all",
        key: "shift+d",
        run: () => live.current.openDressAll(),
        enabled: () => (live.current.mode === "Dress" || !!live.current.finishOpen?.current) && !!live.current.scene,
      }),
      registerShortcut({
        id: "studio-select-all",
        label: "Studio: select all visible, unlocked objects",
        key: "mod+a",
        run: () => {
          const { scene, isolated } = live.current;
          if (!scene) return;
          live.current.setSelected(
            scene.objects
              .filter((o) =>
                isolated
                  ? o.kind === "part" && o.parentId === isolated
                  : o.kind !== "part" && o.visible && !o.locked,
              )
              .map((o) => o.id),
          );
        },
        // mod+ keys reach fields; leave select-all text to them.
        enabled: () => !!live.current.scene && !typingIn(document.activeElement),
      }),
      registerShortcut({
        id: "studio-isolate",
        label: "Studio: isolate the selected object's parts",
        key: "enter",
        run: () => {
          const object = single();
          if (object) live.current.setIsolated(object.id);
        },
        // Enter on a focused control activates that control instead.
        enabled: () => !!single() && !focusOwnsKeys(document.activeElement),
      }),
      registerShortcut({
        id: "studio-explode-less",
        label: "Part view: exploded view −0.1",
        // Not [ and ]: the Film lens and World exposure panels own those and
        // stay mounted in part view; the shared registry rejects duplicates.
        key: "-",
        run: () => stepExplode(-0.1),
        enabled: () => !!live.current.isolated,
      }),
      registerShortcut({
        id: "studio-explode-more",
        label: "Part view: exploded view +0.1",
        key: "=",
        run: () => stepExplode(0.1),
        enabled: () => !!live.current.isolated,
      }),
    ];
    return () => unregister.forEach((fn) => fn());
  }, []);
  const isolatedNow = !!state.isolated;
  useEffect(
    () =>
      isolatedNow
        ? registerShortcut({
            id: "studio-exit-isolation",
            label: "Part view: exit",
            key: "escape",
            run: () => live.current.setIsolated(null),
          })
        : undefined,
    [isolatedNow],
  );
}
