import { cleanup, render, screen } from "@testing-library/react";
import { readdirSync, readFileSync } from "node:fs";
import { Suspense } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CLIENT_ERROR_LIMITS, CLIENT_ERROR_PATH } from "@shared/client-error";
import { resetClientErrorReports } from "@/lib/report-client-error";
import { ErrorBoundary, lazyRoute } from "./error-boundary";

function Crash({ message }: { message: string }): never {
  throw new TypeError(message);
}

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  resetClientErrorReports();
  fetchMock = vi.fn(() => Promise.resolve(new Response(null, { status: 204 })));
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.head.querySelectorAll("script").forEach((s) => s.remove());
  window.history.replaceState(null, "", "/");
});

const sentReports = () =>
  fetchMock.mock.calls.map(([url, init]) => ({ url, init: init as RequestInit, body: JSON.parse(String((init as RequestInit).body)) }));

it("reports a crash with its message, a bounded stack, the route shape and the build id", () => {
  const entry = document.createElement("script");
  entry.type = "module";
  entry.setAttribute("src", "/assets/index-Dk3f9aB2.js?v=1");
  document.head.append(entry);
  window.history.replaceState(null, "", "/projects/prj_81fa/scenes?invite=secret-code#top");

  render(<ErrorBoundary><Crash message={"m".repeat(2_000)} /></ErrorBoundary>);

  expect(screen.getByRole("alert")).toBeTruthy();
  const [report] = sentReports();
  expect(report.url).toBe(CLIENT_ERROR_PATH);
  expect(report.init.method).toBe("POST");
  expect(report.init.credentials).toBe("include");
  expect(report.body.name).toBe("TypeError");
  expect(report.body.message).toBe("m".repeat(CLIENT_ERROR_LIMITS.message));
  expect(report.body.stack.length).toBeLessThanOrEqual(CLIENT_ERROR_LIMITS.stack);
  expect(report.body.route).toBe("/projects/:id/scenes");
  expect(report.body.buildId).toBe("index-Dk3f9aB2.js");
  expect(Object.keys(report.body).sort()).toEqual(["buildId", "message", "name", "route", "stack"]);
  expect(JSON.stringify(report.body)).not.toContain("secret-code");
});

it("still shows the error screen when the report cannot be sent", () => {
  fetchMock.mockImplementation(() => { throw new Error("offline"); });
  render(<ErrorBoundary><Crash message="boom" /></ErrorBoundary>);
  expect(screen.getByRole("alert")).toBeTruthy();
});

it("stops reporting after a few crashes on one page", () => {
  for (let i = 0; i < 9; i++) {
    render(<ErrorBoundary><Crash message={`boom ${i}`} /></ErrorBoundary>);
    cleanup();
  }
  expect(fetchMock.mock.calls.length).toBe(5);
});

it("never sends the first half of a value the limit cuts through", () => {
  const secret = "sk_live_9aB8cD7eF6gH5iJ4";
  for (const before of [10, 15, 20]) {
    resetClientErrorReports();
    render(<ErrorBoundary><Crash message={`${"m ".repeat((CLIENT_ERROR_LIMITS.message - before) / 2 | 0)}${secret} and more text after it`} /></ErrorBoundary>);
    cleanup();
  }
  expect(sentReports()).toHaveLength(3);
  for (const { body } of sentReports()) expect(body.message).not.toContain("sk_live");
});

const Gone = lazyRoute<() => null>(() => Promise.reject(new Error("offline")));
const at = (path: string) => (
  <ErrorBoundary resetKey={path}><Suspense fallback="Opening">{path === "/gone" ? <Gone /> : <p>Page {path}</p>}</Suspense></ErrorBoundary>
);

it("a page that could not load does not take the others with it, and is reported once", async () => {
  const view = render(at("/gone"));
  await screen.findByRole("heading", { name: "This view could not load" });
  view.rerender(at("/gone"));
  expect(screen.getByRole("button", { name: "Reload page" })).toBeTruthy();
  view.rerender(at("/scenes"));
  expect(screen.getByText("Page /scenes")).toBeTruthy();
  // Its file is still missing, so going back says so again instead of waiting for ever.
  view.rerender(at("/gone"));
  expect(await screen.findByRole("button", { name: "Reload page" })).toBeTruthy();
  expect(sentReports().map(({ body }) => body.message)).toEqual(["offline"]);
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
