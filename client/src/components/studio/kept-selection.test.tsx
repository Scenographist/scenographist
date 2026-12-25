import { act, renderHook } from "@testing-library/react";
import { useEffect, useState } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import type { Scene } from "@shared/scene";
import { SCENE_SELECTIONS_KEY, TAB_SELECTION_KEY, readSelection, storeSelection, useKeptSelection } from "./kept-selection";

const scene = (id: string, ...objects: string[]) => ({ id, objects: objects.map((o) => ({ id: o })) }) as unknown as Scene;
beforeEach(() => { sessionStorage.clear(); localStorage.clear(); });

it("restores only for the same account, scene and objects that still exist", () => {
  storeSelection("user-a", "scene-1", ["bench", "gone"]);
  expect(readSelection("user-a", scene("scene-1", "bench", "stool"))).toEqual(["bench"]);
  expect(readSelection("user-b", scene("scene-1", "bench"))).toEqual([]);
  expect(readSelection("user-a", scene("scene-2", "bench"))).toEqual([]);
  expect(readSelection("user-a", scene("scene-1", "stool"))).toEqual([]);
  for (const storage of [sessionStorage, localStorage]) for (const key of [TAB_SELECTION_KEY, SCENE_SELECTIONS_KEY]) storage.setItem(key, "{broken");
  expect(readSelection("user-a", scene("scene-1", "bench"))).toEqual([]);
});

it("keeps the last scenes on this device, the tab's own answer first, and nothing of another account", () => {
  for (let n = 0; n < 25; n++) storeSelection("user-a", `scene-${n}`, ["bench"]);
  sessionStorage.clear();
  expect(readSelection("user-a", scene("scene-24", "bench"))).toEqual(["bench"]);
  expect(readSelection("user-a", scene("scene-5", "bench"))).toEqual(["bench"]);
  expect(readSelection("user-a", scene("scene-4", "bench"))).toEqual([]);
  // Another tab chose something since: this one still reopens with its own.
  storeSelection("user-a", "scene-24", ["stool"]);
  const tab = sessionStorage.getItem(TAB_SELECTION_KEY)!;
  storeSelection("user-a", "scene-24", ["bench"]);
  sessionStorage.setItem(TAB_SELECTION_KEY, tab);
  expect(readSelection("user-a", scene("scene-24", "bench", "stool"))).toEqual(["stool"]);
  storeSelection("user-b", "scene-9", ["bench"]);
  expect(localStorage.getItem(SCENE_SELECTIONS_KEY)).not.toContain("scene-24");
});

it("restores once as the scene opens, says so, follows later choices, and remembers that nothing is selected", () => {
  storeSelection("user-a", "scene-1", ["bench"]);
  const set = vi.fn(), restored = { current: null as string | null };
  const none: string[] = [], stool = ["stool"];
  const { rerender } = renderHook(({ s, selected }: { s?: Scene; selected: string[] }) => useKeptSelection("user-a", s, selected, set, restored), { initialProps: { s: undefined, selected: none } as { s?: Scene; selected: string[] } });
  expect(set).not.toHaveBeenCalled();
  const open = scene("scene-1", "bench", "stool");
  rerender({ s: open, selected: none });
  expect(set).toHaveBeenCalledExactlyOnceWith(["bench"]);
  expect(restored.current).toBe("bench");
  rerender({ s: open, selected: stool });
  expect(readSelection("user-a", open)).toEqual(["stool"]);
  rerender({ s: open, selected: [] });
  expect(readSelection("user-a", open)).toEqual([]);
  expect(set).toHaveBeenCalledTimes(1);
});

it("does not replace what is selected already as the first scene opens", () => {
  storeSelection("user-a", "scene-1", ["bench"]);
  const set = vi.fn(), linked = ["stool"];
  renderHook(() => useKeptSelection("user-a", scene("scene-1", "bench", "stool"), linked, set));
  expect(set).not.toHaveBeenCalled();
});

// As the Studio page does: the selection is cleared when the scene changes, then this hook runs.
const usePage = (s: Scene | undefined, id: string | undefined) => {
  const [selected, setSelected] = useState<string[]>([]);
  useEffect(() => { setSelected([]); }, [id]);
  useKeptSelection("user-a", s, selected, setSelected);
  return { selected, setSelected };
};

it("keeps each scene's own through the scene list and straight from one to another", () => {
  const a = scene("a", "bench", "case"), b = scene("b", "bench", "case");
  const { result, rerender } = renderHook(({ s }: { s?: Scene }) => usePage(s, s?.id), { initialProps: { s: a } as { s?: Scene } });
  act(() => result.current.setSelected(["case"]));
  rerender({ s: undefined });
  rerender({ s: a });
  expect(result.current.selected).toEqual(["case"]);
  // B was never opened: it gets nothing of A's.
  rerender({ s: b });
  expect(result.current.selected).toEqual([]);
  expect(readSelection("user-a", b)).toEqual([]);
  act(() => result.current.setSelected(["bench"]));
  rerender({ s: a });
  expect(result.current.selected).toEqual(["case"]);
  rerender({ s: b });
  expect(result.current.selected).toEqual(["bench"]);
  sessionStorage.clear();
  expect(readSelection("user-a", a)).toEqual(["case"]);
});
