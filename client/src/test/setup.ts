import { beforeEach, vi } from "vitest";

// Node 26 exposes an unconfigured localStorage global that shadows jsdom's.
// Give each DOM test its own browser Storage contract, with no host file.
beforeEach(() => {
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    get length() { return values.size; },
    clear: () => values.clear(),
    getItem: (key: string) => values.get(String(key)) ?? null,
    key: (index: number) => Array.from(values.keys())[index] ?? null,
    removeItem: (key: string) => { values.delete(String(key)); },
    setItem: (key: string, value: string) => { values.set(String(key), String(value)); },
  } satisfies Storage);
});
