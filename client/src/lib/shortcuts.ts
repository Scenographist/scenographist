import { useEffect, useSyncExternalStore } from "react";
export interface Shortcut {
  id: string;
  label: string;
  key: string;
  run: () => void;
  enabled?: () => boolean;
  /** Screen heading in the ? overlay; derived from the id prefix when omitted. */
  group?: string;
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
    [command.id, command.key, command.label, command.run, command.enabled, command.group],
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

/** Screen names for id prefixes, in the order the ? overlay lists them. */
const GROUPS: [prefix: string, name: string][] = [
  ["sidebar", "Shell"],
  ["studio", "Studio"],
  ["breakdown", "New scene"],
  ["blockout", "Blockout"],
  ["dress", "Dress"],
  ["takes", "Takes"],
  ["command", "Command rail"],
  ["review", "Review"],
  ["gallery", "Gallery"],
];

/** The overlay heading a shortcut belongs to. */
export function shortcutGroup(command: Pick<Shortcut, "id" | "group">) {
  if (command.group?.trim()) return command.group.trim();
  const prefix = command.id.split(/[-.:]/)[0].toLowerCase();
  const known = GROUPS.find(([p]) => p === prefix);
  return known ? known[1] : prefix ? prefix[0].toUpperCase() + prefix.slice(1) : "Other";
}

/**
 * Keyed shortcuts grouped by screen for the ? overlay. Palette-only commands
 * (empty key) are left out: they have no key to learn.
 */
export function groupShortcuts(commands: readonly Shortcut[]) {
  const groups = new Map<string, Shortcut[]>();
  for (const c of commands) {
    if (!c.key) continue;
    const name = shortcutGroup(c);
    groups.set(name, [...(groups.get(name) ?? []), c]);
  }
  const rank = (name: string) => {
    const i = GROUPS.findIndex(([, n]) => n === name);
    return i < 0 ? GROUPS.length : i;
  };
  return Array.from(groups, ([name, items]) => ({ name, items })).sort(
    (a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name),
  );
}
