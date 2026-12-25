import { useCallback, useEffect, useRef, useState, type SetStateAction } from "react";

export const STUDIO_DOCK_KEY = "scenographist-studio-dock";

/** The person's last choice in this browser; collapsed until they make one. */
export function readDockOpen() {
  try {
    return window.localStorage.getItem(STUDIO_DOCK_KEY) === "open";
  } catch {
    return false;
  }
}

function storeDockOpen(open: boolean) {
  try {
    window.localStorage.setItem(STUDIO_DOCK_KEY, open ? "open" : "collapsed");
  } catch {
    // Private windows and blocked storage keep the choice for this visit only.
  }
}

/** Whether the Studio dock is open. `setOpen` is the person's own choice and is
 * remembered for later scenes and visits. `show` is the app opening the dock to
 * answer a request; it lasts for this scene and is never stored. */
export function useStudioDock(sceneId: string | undefined) {
  const [choice, setChoice] = useState(readDockOpen);
  const [shown, setShown] = useState(false);
  const open = choice || shown;
  const current = useRef(open);
  current.current = open;
  useEffect(() => setShown(false), [sceneId]);
  // Stable dispatch preserves the existing registered dock shortcut closures.
  const setOpen = useCallback((value: SetStateAction<boolean>) => {
    const next = typeof value === "function" ? value(current.current) : value;
    // Changing tabs in a dock the app opened is not a choice to keep it open.
    if (next === current.current) return;
    current.current = next;
    setChoice(next);
    setShown(false);
    storeDockOpen(next);
  }, []);
  const show = useCallback(() => {
    current.current = true;
    setShown(true);
  }, []);
  return [open, setOpen, show] as const;
}
