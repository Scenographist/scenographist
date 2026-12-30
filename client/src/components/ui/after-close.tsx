import { useEffect, useRef } from "react";

/**
 * Runs once the sheet or dialog it sits in has left the page. Radix returns
 * focus in a timeout set while it unmounts, so this waits one more: a dialog
 * opened here then remembers the control that opened the first one, not one
 * that has gone.
 */
export function AfterClose({ run }: { run: () => void }) {
  const latest = useRef(run);
  latest.current = run;
  useEffect(() => () => void setTimeout(() => setTimeout(() => latest.current())), []);
  return null;
}
