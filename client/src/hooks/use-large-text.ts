import { useSyncExternalStore } from "react";

/**
 * Whether the reader's text is 1.5 times the usual size or more: a larger
 * default size, or a browser that enlarges text alone. Measured on real text,
 * because no media query says it. Page zoom is not this: there the screen gets
 * narrower and the phone layout already answers.
 *
 * `:root[data-large-text]` says the same to the `large-text:` classes.
 */
const LARGE = 24;
let large = false, probe: HTMLElement | null = null;
const listeners = new Set<() => void>();

/** Starts measuring; once is enough for the page. */
export function watchTextSize() {
  if (probe || typeof ResizeObserver !== "function") return;
  probe = document.createElement("span");
  probe.textContent = "0";
  probe.ariaHidden = "true";
  probe.style.cssText = "position:absolute;top:0;left:0;visibility:hidden;pointer-events:none;font-size:1rem;line-height:1";
  document.body.append(probe);
  const look = () => {
    const now = probe!.getBoundingClientRect().height >= LARGE;
    if (now === large) return;
    large = now;
    document.documentElement.toggleAttribute("data-large-text", now);
    listeners.forEach((changed) => changed());
  };
  look();
  new ResizeObserver(look).observe(probe);
}
const subscribe = (changed: () => void) => { listeners.add(changed); return () => { listeners.delete(changed); }; };
export function useLargeText() {
  return useSyncExternalStore(subscribe, () => large, () => false);
}
