import { cleanup, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { Suspense } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ErrorBoundary, lazyRoute } from "./error-boundary";

beforeEach(() => { vi.spyOn(console, "error").mockImplementation(() => undefined); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const Gone = lazyRoute<() => null>(() => Promise.reject(new Error("offline")));
const at = (path: string) => (
  <ErrorBoundary resetKey={path}><Suspense fallback="Opening">{path === "/gone" ? <Gone /> : <p>Page {path}</p>}</Suspense></ErrorBoundary>
);

it("a page that could not load does not take the others with it", async () => {
  const view = render(at("/gone"));
  await screen.findByRole("heading", { name: "This view could not load" });
  view.rerender(at("/gone"));
  expect(screen.getByRole("button", { name: "Reload page" })).toBeTruthy();
  view.rerender(at("/scenes"));
  expect(screen.getByText("Page /scenes")).toBeTruthy();
  // Its file is still missing, so going back says so again instead of waiting for ever.
  view.rerender(at("/gone"));
  expect(await screen.findByRole("button", { name: "Reload page" })).toBeTruthy();
});

it("every page that loads on demand offers a reload when its file is missing", () => {
  // React keeps a failed plain lazy() import, so "Try Again" could never work for it.
  expect(readFileSync("client/src/App.tsx", "utf8")).not.toMatch(/(?<![A-Za-z])lazy\(/);
});
