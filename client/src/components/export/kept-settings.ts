/**
 * What the Export sheet remembers for a scene after it closes (#140): the
 * destination, the engine, the options and the exclusion choice. Never a
 * package or a source, so an old ZIP is not offered as a new handoff and each
 * opening names its source again. Held in memory for this page only.
 */
import type { QueryClient } from "@tanstack/react-query";
import type { ENGINES, PackKind, PackOptions } from "./types";

export interface KeptSettings {
  kind: PackKind;
  target: (typeof ENGINES)[number]["value"];
  packOptions: PackOptions;
  confirmedExclusion: string | null;
}
interface Entry {
  settings?: KeptSettings;
  /** The take the next opening exports; used once. */
  nextTake: string | null;
}
const store = new WeakMap<QueryClient, Map<string, Entry>>();
function entry(client: QueryClient, sceneId: string): Entry {
  const scenes = store.get(client) ?? new Map<string, Entry>();
  store.set(client, scenes);
  const found = scenes.get(sceneId) ?? { nextTake: null };
  scenes.set(sceneId, found);
  return found;
}

export const keptSettings = (client: QueryClient, sceneId: string) => entry(client, sceneId);

/** An open sheet's settings. Its take was taken up, so a later opening starts from the live scene. */
export function keepSettings(client: QueryClient, sceneId: string, settings: KeptSettings) {
  const e = entry(client, sceneId);
  e.settings = settings;
  e.nextTake = null;
}

/** Takes › Export: the sheet opens next with this take as its source. */
export function exportTakeNext(client: QueryClient, sceneId: string, takeId: string) {
  entry(client, sceneId).nextTake = takeId;
}
