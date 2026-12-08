import { useEffect, useSyncExternalStore } from "react";
export interface Shortcut {
  id: string;
  label: string;
  key: string;
  run: () => void;
  enabled?: () => boolean;
}
const registry = new Map<string, Shortcut>();
const listeners = new Set<() => void>();
let snapshot: Shortcut[] = [];
function publish() {
  snapshot = Array.from(registry.values());
  for (const fn of Array.from(listeners)) fn();
}
export function registerShortcut(command: Shortcut) {
  const key = command.key.trim().toLowerCase();
  // An empty key is a palette-only command.
  if (
    registry.has(command.id) ||
    (key && snapshot.some((c) => c.key === key))
  )
    throw new Error(`Duplicate shortcut: ${command.key}`);
  registry.set(command.id, { ...command, key });
  publish();
  return () => {
    registry.delete(command.id);
    publish();
  };
}
export function useShortcuts() {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => snapshot,
  );
}
export function useShortcut(command: Shortcut) {
  useEffect(
    () => registerShortcut(command),
    [command.id, command.key, command.label, command.run, command.enabled],
  );
}
export function handleShortcut(e: KeyboardEvent) {
  if (e.defaultPrevented || e.isComposing || e.repeat) return;
  // A key event can target window or document, which have no closest().
  const target = e.target as Partial<HTMLElement> | null;
  const typing = target?.closest?.(
    "input,textarea,select,[contenteditable]:not([contenteditable=false]),[role=combobox]",
  );
  // Arrow keys belong to a focused widget that moves with them (a slider,
  // radio group, tab list, listbox, menu, grid or a sortable drag handle).
  const arrowWidget =
    e.key.startsWith("Arrow") &&
    target?.closest?.(
      "[role=slider],[role=radio],[role=radiogroup],[role=tab],[role=tablist],[role=option],[role=listbox],[role=menuitem],[role=menu],[role=gridcell],[role=grid],[role=treeitem],[role=spinbutton],[aria-roledescription=sortable]",
    );
  const key = [
    ...(e.metaKey || e.ctrlKey ? ["mod"] : []),
    ...(e.shiftKey ? ["shift"] : []),
    e.key.toLowerCase(),
  ].join("+");
  const match = snapshot.find(
    (c) =>
      !!c.key &&
      c.key === key &&
      (!typing || key.startsWith("mod+")) &&
      !arrowWidget &&
      c.enabled?.() !== false,
  );
  if (match) {
    e.preventDefault();
    match.run();
  }
}

/** How a key is shown in the palette, the overlay and the gallery. */
export function formatKey(key: string) {
  return key ? key.replace("mod", "⌘ / Ctrl") : "";
}
