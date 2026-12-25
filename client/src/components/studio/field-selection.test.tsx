import { renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import type { Scene } from "@shared/scene";
import { FIELD_SELECTION_KEY, readFieldSelection, storeFieldSelection, useFieldSelection } from "./field-selection";

const scene = (id: string, ...objects: string[]) => ({ id, objects: objects.map((o) => ({ id: o })) }) as unknown as Scene;
beforeEach(() => sessionStorage.clear());

it("restores only for the same account, scene and objects that still exist", () => {
  storeFieldSelection("user-a", "scene-1", ["bench", "gone"]);
  expect(readFieldSelection("user-a", scene("scene-1", "bench", "stool"))).toEqual(["bench"]);
  expect(readFieldSelection("user-b", scene("scene-1", "bench"))).toEqual([]);
  expect(readFieldSelection("user-a", scene("scene-2", "bench"))).toEqual([]);
  expect(readFieldSelection("user-a", scene("scene-1", "stool"))).toEqual([]);
  sessionStorage.setItem(FIELD_SELECTION_KEY, "{broken");
  expect(readFieldSelection("user-a", scene("scene-1", "bench"))).toEqual([]);
});

it("restores once as the scene opens in Field, follows later choices and forgets outside Field", () => {
  storeFieldSelection("user-a", "scene-1", ["bench"]);
  const set = vi.fn();
  const { rerender } = renderHook(({ s, field, selected }: { s?: Scene; field: boolean; selected: string[] }) => useFieldSelection("user-a", s, field, selected, set),
    { initialProps: { s: undefined, field: true, selected: [] } as { s?: Scene; field: boolean; selected: string[] } });
  expect(set).not.toHaveBeenCalled();
  const open = scene("scene-1", "bench", "stool");
  rerender({ s: open, field: true, selected: [] });
  expect(set).toHaveBeenCalledExactlyOnceWith(["bench"]);
  const stool = ["stool"];
  rerender({ s: open, field: true, selected: stool });
  expect(JSON.parse(sessionStorage.getItem(FIELD_SELECTION_KEY)!)).toEqual({ account: "user-a", scene: "scene-1", ids: ["stool"] });
  rerender({ s: open, field: false, selected: stool });
  expect(sessionStorage.getItem(FIELD_SELECTION_KEY)).toBeNull();
  expect(set).toHaveBeenCalledTimes(1);
});
