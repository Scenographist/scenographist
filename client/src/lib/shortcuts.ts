import { useEffect, useSyncExternalStore } from "react";
export interface Shortcut {
  id: string;
  label: string;
  key: string;
  run: () => void;
  enabled?: () => boolean;
  /**
   * The browser has its own action for this key that must not run while the
   * shortcut is off: ⌘Z on the page undoes typing in some earlier field.
   * Text fields still keep the key.
   */
  reserved?: boolean;
  /** Screen heading in the ? overlay; derived from the id prefix when omitted. */
  group?: string;
}
/** Studio registers it while the open scene has a brief; below 900 px More lists it (#362). */
export const SCENE_BRIEF_COMMAND = "studio-scene-brief";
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
  // A key with a space is a sequence ("g f": G, then F). Its first key cannot
  // also be a shortcut of its own, or one of the two could never run.
  const first = key.split(" ")[0];
  if (
    registry.has(command.id) ||
    (key &&
      snapshot.some(
        (c) =>
          c.key === key ||
          (key.includes(" ") && c.key === first) ||
          (!key.includes(" ") && c.key.split(" ")[0] === key && c.key.includes(" ")),
      ))
  )
    throw new Error(`Duplicate shortcut: ${command.key}`);
  // Punctuation and digits match as typed, without Shift (see shortcutKey),
  // so a Shift-modified character key could never run.
  const last = key.split("+").pop() ?? "";
  if (key.split("+").includes("shift") && last.length === 1 && last.toLowerCase() === last.toUpperCase())
    throw new Error(`Unreachable shortcut: ${command.key}`);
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
    [command.id, command.key, command.label, command.run, command.enabled, command.group, command.reserved],
  );
}
/**
 * The registry key for a key event: [mod+][shift+]key.
 *
 * A single character that is not a letter (punctuation, digits) is matched as
 * the character the layout produced. Shift, and AltGr (which Windows reports as
 * Ctrl+Alt), are how many layouts type it: = is Shift+0 on German keyboards,
 * . is Shift+; on French AZERTY, digits need Shift on AZERTY and [ ] need AltGr
 * on German keyboards. Letters keep their modifiers, so Shift+A and ⌘A stay
 * distinct from A.
 */
export function shortcutKey(
  e: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey"> & {
    getModifierState?: (key: string) => boolean;
  },
) {
  // A letter has an upper and a lower case; punctuation and digits do not.
  const character = e.key.length === 1 && e.key.toLowerCase() === e.key.toUpperCase();
  // Browsers report AltGr through getModifierState; Ctrl+Alt stands in for it
  // only where that is unavailable, so a real Ctrl+Alt+1 stays mod+1.
  const altGraph = e.getModifierState
    ? e.getModifierState("AltGraph")
    : e.ctrlKey && e.altKey && !e.metaKey;
  return [
    ...((e.metaKey || e.ctrlKey) && !(character && altGraph) ? ["mod"] : []),
    ...(e.shiftKey && !character ? ["shift"] : []),
    e.key.toLowerCase(),
  ].join("+");
}
/** How long the second key of a sequence ("g f") may follow the first. */
export const SEQUENCE_MS = 1500;
let pendingSequence: { prefix: string; at: number } | null = null;

/** A field with text of its own to undo; a checkbox or slider has none. */
const TEXT_FIELD =
  "textarea,[contenteditable]:not([contenteditable=false]),input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=button]):not([type=submit]):not([type=reset]):not([type=file]):not([type=color])";

/** Keeps a reserved key that ran nothing from the browser, outside text fields. */
function holdReserved(e: KeyboardEvent, key: string) {
  if ((e.target as Partial<HTMLElement> | null)?.closest?.(TEXT_FIELD)) return;
  if (snapshot.some((c) => c.reserved && c.key === key)) e.preventDefault();
}

/** On a dialog's content: while it is open, no shortcut or command reaches the page behind it. */
export const OWN_KEYS = { "data-own-keys": "" };
export const keysHeld = () => !!document.querySelector('[data-own-keys][data-state="open"]');

export function handleShortcut(e: KeyboardEvent) {
  if (e.defaultPrevented || e.isComposing) return;
  if (keysHeld()) {
    pendingSequence = null;
    return holdReserved(e, shortcutKey(e));
  }
  // A held key runs nothing again, but the browser would act on each repeat.
  if (e.repeat) return holdReserved(e, shortcutKey(e));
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
  const key = shortcutKey(e);
  // A lone modifier press between the two keys of a sequence is ignored.
  if (["shift", "control", "alt", "meta"].includes(e.key.toLowerCase())) return;
  const pending = pendingSequence;
  pendingSequence = null;
  if (!typing && !arrowWidget) {
    if (pending && Date.now() - pending.at <= SEQUENCE_MS) {
      const sequence = snapshot.find((c) => c.key === `${pending.prefix} ${key}`);
      if (sequence) {
        // A sequence that is turned off still owns its second key: falling
        // through would run that key's own shortcut (G then R must never
        // retry a job because Review is unavailable).
        e.preventDefault();
        if (sequence.enabled?.() !== false) sequence.run();
        return;
      }
    }
    if (snapshot.some((c) => c.key.startsWith(`${key} `))) {
      e.preventDefault();
      pendingSequence = { prefix: key, at: Date.now() };
      return;
    }
  }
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
  } else holdReserved(e, key);
}

/** How a key is shown in the palette, the overlay and the gallery. */
export function formatKey(key: string) {
  return key ? key.split(" ").map((k) => k.replace("mod", "⌘ / Ctrl")).join(" then ") : "";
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
