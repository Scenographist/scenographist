import { afterAll, beforeEach, vi } from "vitest";

// A closing dialog gives focus back in a zero-delay timer. After the last test
// of a file that timer can fire once jsdom is gone, and fail the whole run with
// "parameter 1 is not of type 'Event'". Timers fire in order, so wait for one more.
const realSetTimeout = setTimeout;
afterAll(() => new Promise<void>((done) => { realSetTimeout(done, 0); }));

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
