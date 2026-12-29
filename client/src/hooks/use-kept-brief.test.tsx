import { act, cleanup, renderHook } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { useKeptBrief } from "./use-kept-brief";
import { keepBrief, keptBriefUsed, readKeptBrief, type BriefContent, type KeptBrief } from "@/lib/kept-brief";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear(); });
const KEY = "scenographist:brief:kept:a";
const blank: BriefContent = { brief: "", discipline: "stage", references: [], projectId: "", newName: null };
const draft = (brief: string, over: Partial<KeptBrief> = {}): KeptBrief => ({ ...blank, brief, open: true, savedAt: "2026-01-01T10:00:00.000Z", ...over });

/** One form that writes the draft: Scenes has `open` and follows, New scene has neither. */
const form = (options: { account?: string; open?: boolean; follow?: boolean; apart?: boolean; start?: string } = {}) => renderHook(() => {
  const account = options.account ?? "a";
  const [opened] = useState(() => options.apart ? null : readKeptBrief(account));
  const [content, setContent] = useState<BriefContent>(() => { const { open: _, savedAt: __, ...rest } = opened ?? draft(options.start ?? ""); return rest; });
  const kept = useKeptBrief(account, opened, { content, open: options.open, follow: options.follow, apart: options.apart, take: setContent });
  return { ...kept, content, type: (brief: string) => setContent((now) => ({ ...now, brief })) };
}).result;
/** Another tab of this account changed the one place. */
const elsewhere = (kept: KeptBrief | null) => act(() => {
  if (kept) localStorage.setItem(KEY, JSON.stringify(kept)); else localStorage.removeItem(KEY);
  window.dispatchEvent(new StorageEvent("storage", { key: KEY }));
});

it("keeps each change at once, with what the form does not show", () => {
  const there = draft("A hall", { fields: { audience: "Families" }, base: { projectId: "p", version: 3, parts: ["x"] }, open: false });
  keepBrief("a", there);
  const sheet = form();
  act(() => sheet.current.type("A hall, edited"));
  expect(readKeptBrief("a")).toEqual({ ...there, brief: "A hall, edited", savedAt: expect.not.stringMatching(there.savedAt) });
  expect(sheet.current.status).toMatch(/^Draft kept .+ · this device$/);
});

it("Scenes follows New scene, letter by letter, and writes nothing but whether it shows the brief", () => {
  const page = form({ open: false, follow: true }), sheet = form();
  act(() => sheet.current.type("T"));
  act(() => sheet.current.type("Two doors"));
  expect(page.current.content.brief).toBe("Two doors");
  expect(readKeptBrief("a")).toMatchObject({ brief: "Two doors", open: false });
  act(() => sheet.current.clear());
  expect(page.current.content.brief).toBe("");
  expect(readKeptBrief("a")).toBeNull();
  act(() => sheet.current.undoClear());
  expect([page.current.content.brief, readKeptBrief("a")?.brief]).toEqual(["Two doors", "Two doors"]);
});

it("a form opened with something else never writes over the draft, and says that one is there", () => {
  const there = draft("A hall");
  keepBrief("a", there);
  const message = form({ apart: true, start: "A message" });
  expect(message.current.status).toBe("Another draft is kept on this device · this one is not");
  act(() => message.current.type("A message, edited"));
  expect(readKeptBrief("a")).toEqual(there);
  // With the same words it is that draft.
  act(() => { message.current.type("A hall"); });
  act(() => { message.current.refilled("A hall"); });
  act(() => message.current.type("A hall and a door"));
  expect(readKeptBrief("a")?.brief).toBe("A hall and a door");
});

it("a form opened with something else keeps nothing by itself where there is no draft", () => {
  const message = form({ apart: true, start: "A message" });
  act(() => message.current.type("A message, edited"));
  expect([readKeptBrief("a"), message.current.status]).toEqual([null, null]);
  act(() => { expect(message.current.keep()).toBe(true); });
  expect(readKeptBrief("a")?.brief).toBe("A message, edited");
});

it("two tabs: the text that lost its place is said and stays on screen; only an edit takes the place back, never a clear", () => {
  keepBrief("a", draft("A hall"));
  const here = form();
  elsewhere(draft("Newer there"));
  expect([here.current.content.brief, here.current.status]).toEqual(["A hall", "Draft not kept · changed in another tab"]);
  act(() => here.current.clear());
  expect(readKeptBrief("a")?.brief).toBe("Newer there");
  // Brought back, or written anew, it is another text than the one kept there.
  act(() => here.current.undoClear());
  expect([here.current.content.brief, readKeptBrief("a")?.brief]).toEqual(["A hall", "Newer there"]);
  expect(here.current.status).toBe("Another draft is kept on this device · this one is not");
});

it("an empty form does not write over a draft that another tab began; an empty Scenes shows it", () => {
  const sheet = form(), page = form({ follow: true, open: true });
  elsewhere(draft("Begun there"));
  elsewhere(draft("Begun there, and more"));
  expect([page.current.content.brief, page.current.unkept]).toEqual(["Begun there, and more", false]);
  act(() => sheet.current.type("Begun here"));
  expect(readKeptBrief("a")?.brief).toBe("Begun there, and more");
  expect(sheet.current.status).toBe("Another draft is kept on this device · this one is not");
  // The place is free again.
  elsewhere(null);
  expect(page.current.content.brief).toBe("Begun here");
  expect(readKeptBrief("a")?.brief).toBe("Begun here");
  expect(sheet.current.status).toMatch(/^Draft kept/);
});

it("a draft cleared in another tab stays on screen here, unkept, until it is edited", () => {
  keepBrief("a", draft("A hall"));
  const here = form();
  elsewhere(null);
  expect([here.current.content.brief, here.current.unkept, readKeptBrief("a")]).toEqual(["A hall", true, null]);
  act(() => here.current.type("A hall with a door"));
  expect(readKeptBrief("a")?.brief).toBe("A hall with a door");
});

it("writes under its own account only", () => {
  keepBrief("b", draft("Theirs"));
  const mine = form();
  act(() => mine.current.type("Mine"));
  expect([readKeptBrief("a")?.brief, readKeptBrief("b")?.brief]).toEqual(["Mine", "Theirs"]);
});

it("says so while the browser takes nothing, and keeps the words with the next change that it takes", () => {
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => { throw new DOMException("full", "QuotaExceededError"); }, removeItem: () => {} });
  const page = form({ follow: true, open: true }), sheet = form();
  act(() => sheet.current.type("A hall"));
  expect(sheet.current.status).toBe("Draft not kept · this browser blocks storage or has no room for it");
  expect(page.current.content.brief).toBe("A hall");
  vi.unstubAllGlobals();
  act(() => sheet.current.type("A hall."));
  expect(readKeptBrief("a")?.brief).toBe("A hall.");
});

it("keeps a picture that no scene received, at the time it was kept", () => {
  const picture = (key: string) => ({ key, name: key, ref: { kind: "asset" as const, key } });
  keepBrief("a", draft("A hall", { references: [picture("one"), picture("two")], projectId: "p" }));
  const here = form();
  act(() => keptBriefUsed("a", "A hall", ["one"]));
  expect(here.current.content).toMatchObject({ brief: "", references: [picture("two")], projectId: "p" });
  expect(readKeptBrief("a")).toMatchObject({ brief: "", references: [picture("two")], savedAt: "2026-01-01T10:00:00.000Z" });
});
