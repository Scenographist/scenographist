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

const image = "users/a/2026-01-01/asset-1.png";
it("clears only the text that was used, in that account", () => {
  keepBrief("a", { ...draft("Used"), references: [] });
  keepBrief("b", draft("Used"));
  const heard: boolean[] = [];
  const stop = onKeptBriefUsed("a", (text) => { heard.push(text === "Used"); });
  keptBriefUsed("a", "Another text");
  keptBriefUsed("a", undefined);
  expect(readKeptBrief("a")?.brief).toBe("Used");
  keptBriefUsed("a", "Used");
  keptBriefUsed("b", "Something else");
  stop();
  expect(readKeptBrief("a")).toBeNull();
  expect(readKeptBrief("b")?.brief).toBe("Used");
  expect(heard).toEqual([false, true]);
});

it("keeps a reference the scene did not receive, and drops one it did", () => {
  keepBrief("a", draft("Used"));
  keptBriefUsed("a", "Used");
  expect(readKeptBrief("a")).toEqual(draft(""));
  keepBrief("a", draft("Used"));
  keptBriefUsed("a", "Used", [image]);
  expect(readKeptBrief("a")).toBeNull();
});

it("keeps the details and the saved draft with an edited text, and drops them with a used one", () => {
  const kept = { ...draft("Used"), fields: { audience: "Families" }, dimensions: { projectId: "p1", dimensions: { width: 12, depth: 8, height: 4 } }, base: { projectId: "p1", version: 4, parts: ["as saved"] } };
  keepBrief("a", kept);
  keepBrief("a", { ...kept, brief: "Edited" });
  expect(readKeptBrief("a")).toEqual({ ...kept, brief: "Edited" });
  // The image stays for another try; what was said about the used text does not.
  keptBriefUsed("a", "Edited");
  expect(readKeptBrief("a")).toEqual(draft(""));
});

it("opens a draft of an earlier version, and one whose size cannot be read without losing its words", () => {
  const { size: _, ...older } = { ...draft("An older hall"), size: undefined };
  localStorage.setItem("scenographist:brief:kept:a", JSON.stringify(older));
  expect(readKeptBrief("a")).toEqual(draft("An older hall"));
  localStorage.setItem("scenographist:brief:kept:a", JSON.stringify({ ...older, size: { width: -3 } }));
  expect(readKeptBrief("a")?.brief).toBe("An older hall");
  keepBrief("a", { ...draft("A hall"), size: { width: 12 } });
  expect(readKeptBrief("a")?.size).toEqual({ width: 12 });
});

it("says when this browser refuses to keep it", () => {
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => { throw new DOMException("full", "QuotaExceededError"); } });
  expect(keepBrief("a", draft("A synthetic hall"))).toBe(false);
});
