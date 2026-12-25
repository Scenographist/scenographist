import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { STUDIO_DOCK_KEY, useStudioDock } from "./dock-preference";

const mount = () => renderHook(({ scene }) => useStudioDock(scene), { initialProps: { scene: "a" } });
beforeEach(() => localStorage.clear());
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("starts collapsed for every scene and stores nothing until the person chooses", () => {
  const h = mount();
  expect(h.result.current[0]).toBe(false);
  h.rerender({ scene: "b" });
  expect(h.result.current[0]).toBe(false);
  expect(localStorage.getItem(STUDIO_DOCK_KEY)).toBeNull();
});

it("remembers the person's choice, open or collapsed, for later scenes and visits", () => {
  const h = mount();
  act(() => h.result.current[1](true));
  h.rerender({ scene: "b" });
  expect(h.result.current[0]).toBe(true);
  h.unmount();
  const later = mount();
  expect(later.result.current[0]).toBe(true);
  act(() => later.result.current[1](open => !open));
  later.unmount();
  expect(mount().result.current[0]).toBe(false);
});

it("does not remember a dock the app opened, even after the person changes tab in it", () => {
  const h = mount();
  act(() => h.result.current[2]());
  expect(h.result.current[0]).toBe(true);
  act(() => h.result.current[1](true)); // another tab of the open dock
  expect(h.result.current[0]).toBe(true);
  expect(localStorage.getItem(STUDIO_DOCK_KEY)).toBeNull();
  h.rerender({ scene: "b" });
  expect(h.result.current[0]).toBe(false);
});

it("lets the person collapse a dock the app opened", () => {
  const h = mount();
  act(() => h.result.current[2]());
  act(() => h.result.current[1](open => !open));
  expect(h.result.current[0]).toBe(false);
  expect(localStorage.getItem(STUDIO_DOCK_KEY)).toBe("collapsed");
});

it("keeps one stable dispatch that reads the current state, for the registered shortcut", () => {
  const h = mount();
  const [, toggle, show] = h.result.current;
  act(() => { toggle(open => !open); toggle(open => !open); toggle(open => !open); });
  expect(h.result.current[0]).toBe(true);
  h.rerender({ scene: "b" });
  expect(h.result.current[1]).toBe(toggle);
  expect(h.result.current[2]).toBe(show);
  act(() => toggle(open => !open));
  expect(h.result.current[0]).toBe(false);
});

it("works for this visit when storage throws", () => {
  const blocked = vi.fn(() => { throw new Error("blocked"); });
  vi.stubGlobal("localStorage", { getItem: blocked, setItem: blocked });
  const h = mount();
  expect(h.result.current[0]).toBe(false);
  act(() => h.result.current[1](true));
  expect(blocked.mock.calls).toEqual([[STUDIO_DOCK_KEY], [STUDIO_DOCK_KEY, "open"]]);
  expect(h.result.current[0]).toBe(true);
  h.rerender({ scene: "b" });
  expect(h.result.current[0]).toBe(true);
});
