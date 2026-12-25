import { useCallback, useSyncExternalStore } from "react";

/** Whether a CSS media query matches now; false where there is no matchMedia. */
export function useMedia(query: string) {
  const subscribe = useCallback((changed: () => void) => {
    const list = typeof window.matchMedia === "function" ? window.matchMedia(query) : null;
    list?.addEventListener("change", changed);
    return () => list?.removeEventListener("change", changed);
  }, [query]);
  return useSyncExternalStore(subscribe, () => typeof window.matchMedia === "function" && window.matchMedia(query).matches === true, () => false);
}
