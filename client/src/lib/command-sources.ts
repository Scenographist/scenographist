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

/** Items whose name contains the text: names that start with it first, then the source's own order. */
export function findNamed(items: readonly NamedItem[], text: string, limit = NAMED_LIMIT) {
  const needle = text.trim().toLowerCase();
  if (!needle) return { shown: [], more: 0 };
  const starts: NamedItem[] = [], contains: NamedItem[] = [];
  for (const item of items) {
    const at = item.name.toLowerCase().indexOf(needle);
    if (at === 0) starts.push(item);
    else if (at > 0) contains.push(item);
  }
  const found = starts.concat(contains);
  return { shown: found.slice(0, limit), more: Math.max(0, found.length - limit) };
}
