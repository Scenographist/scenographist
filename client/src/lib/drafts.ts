/** What is typed and not saved, held by the page while its layouts come and go. In memory only: a reload loses it. */
import { createContext, useContext, useState, useSyncExternalStore } from "react";

export class Drafts {
  private values = new Map<string, unknown>();
  private listeners = new Set<() => void>();
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  get = (key: string) => this.values.get(key) ?? null;
  set(key: string, value: unknown) {
    if (value === null) this.values.delete(key); else this.values.set(key, value);
    this.listeners.forEach((listener) => listener());
  }
}
export const DraftsContext = createContext<Drafts | null>(null);

/** One draft, null while there is none. The key names the scene and what in it the draft is for. Without a page's
 * Drafts around it, it lasts as long as the component. An answer that comes after the component is gone still counts. */
export function useDraft<T>(key: string) {
  const [own] = useState(() => new Drafts()), drafts = useContext(DraftsContext) ?? own;
  const value = useSyncExternalStore(drafts.subscribe, () => drafts.get(key)) as T | null;
  return [value, (next: T | null) => drafts.set(key, next)] as const;
}
