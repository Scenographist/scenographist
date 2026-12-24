import { useSyncExternalStore } from "react";

/** Something Commands can find by its own name: a scene object, a scene. */
export interface NamedItem {
  id: string;
  name: string;
  detail?: string;
  run: () => void;
}
/**
 * Named things a page offers to Commands (#149). They are not registered
 * commands: a scene can hold thousands, so Commands reads them only once a
 * name is typed, and lists a few (see findNamed).
 */
export interface CommandSource {
  id: string;
  heading: string;
  items: () => readonly NamedItem[];
  /** Fetches the names when they are not at hand; called once two letters are typed. */
  load?: () => Promise<unknown>;
}

const sources = new Map<string, CommandSource>();
const listeners = new Set<() => void>();
let snapshot: CommandSource[] = [];
function publish() {
  // What the open page holds comes before names fetched from elsewhere: in
  // Studio, this scene's objects before other scenes.
  const all = Array.from(sources.values());
  snapshot = [...all.filter((s) => !s.load), ...all.filter((s) => s.load)];
  for (const fn of Array.from(listeners)) fn();
}
export function registerCommandSource(source: CommandSource) {
  if (sources.has(source.id)) throw new Error(`Duplicate command source: ${source.id}`);
  sources.set(source.id, source);
  publish();
  return () => {
    sources.delete(source.id);
    publish();
  };
}
export function useCommandSources() {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => snapshot,
  );
}

/** How many names one source may add to the palette. */
export const NAMED_LIMIT = 8;

const fold = (text: string) => text.trim().toLowerCase();
/** Whether the text is the item's whole name. */
export const sameName = (item: NamedItem, text: string) => fold(item.name) === fold(text);

const NOT_WORD = new RegExp("[^\\p{L}\\p{M}\\p{N}]+", "u");
const words = (text: string) => fold(text).split(NOT_WORD).filter(Boolean);
/** Whether every typed word starts a word of the label: "exp hand" for "Export handoff package". */
export function startsWords(label: string, text: string) {
  const typed = words(text), all = words(label);
  return typed.length > 0 && typed.every((word) => all.some((w) => w.startsWith(word)));
}

/** Items whose name contains the text: the name itself first, then names that start with it, then the source's own order. */
export function findNamed(items: readonly NamedItem[], text: string, limit = NAMED_LIMIT) {
  const needle = fold(text);
  if (!needle) return { shown: [], more: 0 };
  const equal: NamedItem[] = [], starts: NamedItem[] = [], contains: NamedItem[] = [];
  for (const item of items) {
    const at = item.name.toLowerCase().indexOf(needle);
    if (sameName(item, text)) equal.push(item);
    else if (at === 0) starts.push(item);
    else if (at > 0) contains.push(item);
  }
  const found = equal.concat(starts, contains);
  return { shown: found.slice(0, limit), more: Math.max(0, found.length - limit) };
}
