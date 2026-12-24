import { afterEach, expect, it, vi } from "vitest";
import { keepBrief, keptBriefUsed, onKeptBriefUsed, readKeptBrief, type KeptBrief } from "./kept-brief";

afterEach(() => { vi.unstubAllGlobals(); localStorage.clear(); });
const draft = (brief: string): KeptBrief => ({
  brief, discipline: "film", projectId: "p1", newName: null, open: true, savedAt: "2026-01-01T10:00:00.000Z",
  references: [{ key: "users/a/2026-01-01/asset-1.png", name: "plan.png", ref: { kind: "asset", key: "users/a/2026-01-01/asset-1.png" } }],
});

it("keeps one brief per account and never reads another account's", () => {
  expect(keepBrief("a", draft("A synthetic hall"))).toBe(true);
  expect(readKeptBrief("a")).toEqual(draft("A synthetic hall"));
  expect(readKeptBrief("b")).toBeNull();
  expect(readKeptBrief(null)).toBeNull();
  expect(keepBrief(undefined, draft("No account"))).toBe(false);
});

it("drops an emptied brief, and reads a damaged one as none", () => {
  keepBrief("a", draft("A synthetic hall"));
  keepBrief("a", { ...draft("  "), references: [] });
  expect(localStorage.length).toBe(0);
  localStorage.setItem("scenographist:brief:kept:a", "{\"brief\":3}");
  expect(readKeptBrief("a")).toBeNull();
});

it("clears only the text that was used, in that account", () => {
  keepBrief("a", draft("Used"));
  keepBrief("b", draft("Used"));
  const heard: string[][] = [];
  const stop = onKeptBriefUsed("a", (used) => heard.push(used));
  keptBriefUsed("a", "Another text", undefined);
  expect(readKeptBrief("a")?.brief).toBe("Used");
  keptBriefUsed("a", undefined, "Used");
  keptBriefUsed("b", "Something else");
  stop();
  expect(readKeptBrief("a")).toBeNull();
  expect(readKeptBrief("b")?.brief).toBe("Used");
  expect(heard).toEqual([["Another text"], ["Used"]]);
});

it("says when this browser refuses to keep it", () => {
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => { throw new DOMException("full", "QuotaExceededError"); } });
  expect(keepBrief("a", draft("A synthetic hall"))).toBe(false);
});
