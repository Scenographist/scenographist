// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";

it("follows the size text is drawn at, for components and for classes", async () => {
  let look = () => {}, height = 16;
  vi.stubGlobal("ResizeObserver", class { constructor(run: () => void) { look = run; } observe() {} });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => ({ height }) as DOMRect);
  const { useLargeText, watchTextSize } = await import("./use-large-text");
  watchTextSize(); watchTextSize();
  expect(document.querySelectorAll("body > span")).toHaveLength(1);
  const { result } = renderHook(() => useLargeText());
  const set = (px: number) => act(() => { height = px; look(); });
  const root = document.documentElement;
  expect(result.current).toBe(false);
  set(20);
  expect(result.current).toBe(false);
  set(24);
  expect(result.current).toBe(true);
  expect(root.hasAttribute("data-large-text")).toBe(true);
  set(16);
  expect(result.current).toBe(false);
  expect(root.hasAttribute("data-large-text")).toBe(false);
});
