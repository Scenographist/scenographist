import { useCallback, useRef, useState, type SetStateAction } from 'react';

/** Presentation only: presets start with the secondary dock collapsed. Once
 * the user chooses a dock state, retain that choice across scene updates. */
export function usePlanFirstDock(preferPlan: boolean) {
  const [choice, setChoice] = useState<boolean | null>(null);
  const open = choice ?? !preferPlan;
  const current = useRef(open);
  current.current = open;
  // Stable dispatch preserves the existing registered dock shortcut closures.
  const setOpen = useCallback((value: SetStateAction<boolean>) => {
    const next = typeof value === 'function' ? value(current.current) : value;
    current.current = next;
    setChoice(next);
  }, []);
  return [open, setOpen] as const;
}
