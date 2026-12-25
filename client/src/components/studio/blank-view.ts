import { useEffect, useRef, useState } from "react";
import type { Scene } from "@shared/scene";
import { hasNativeGeometry } from "./native-starters";
import type { GuidedView } from "./guided-studio";

/**
 * #353: a scene with nothing in it opens in Plan, where its first rooms are
 * placed. Decided once as each scene opens, before anything is drawn: adding
 * the first object, or the person's own Plan / 3D choice, is never undone here.
 */
export function useBlankOpensInPlan(scene: Scene | undefined, view: GuidedView, setView: (view: GuidedView) => void) {
  const [opened, setOpened] = useState<string>();
  // Whether this hook, not the person, is why Plan shows.
  const automatic = useRef(false);
  useEffect(() => { if (view !== "plan") automatic.current = false; }, [view]);
  if (!scene || opened === scene.id) return;
  setOpened(scene.id);
  if (!scene.objects.length && !hasNativeGeometry(scene)) {
    if (view !== "plan") { automatic.current = true; setView("plan"); }
  } else if (automatic.current) {
    automatic.current = false;
    setView("perspective");
  }
}
