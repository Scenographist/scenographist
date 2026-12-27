import { cleanup, render, screen } from "@testing-library/react";
import { readdirSync, readFileSync } from "node:fs";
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

it("a page that fails as it opens is tried once", () => {
  const Broken = (): never => { throw new Error("broken"); };
  const page = (path: string) => <ErrorBoundary resetKey={path}>{path === "/broken" ? <Broken /> : <p>Fine</p>}</ErrorBoundary>;
  const view = render(page("/scenes"));
  view.rerender(page("/broken"));
  expect(screen.getByRole("heading", { name: "Something went wrong" })).toBeTruthy();
  expect(vi.mocked(console.error).mock.calls.filter(([said]) => said === "Error caught by boundary:")).toHaveLength(1);
});

it("everything that loads on demand uses the loader that offers a reload", () => {
  // React keeps a failed plain lazy() import, so "Try Again" could never work for it.
  const plain = readdirSync("client/src", { recursive: true, encoding: "utf8" })
    .filter((file) => /\.tsx?$/.test(file) && !/\.test\.|error-boundary/.test(file))
    .filter((file) => /import\s*(?:\w+\s*,\s*)?\{[^}]*\blazy\b[^}]*\}\s*from\s*["']react["']|\bReact\.lazy\b/.test(readFileSync(`client/src/${file}`, "utf8")));
  expect(plain).toEqual([]);
});
