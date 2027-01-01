import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppVersion } from "./app-version";

const A = "a".repeat(40), B = "b".repeat(40);
const release = (artifactId: string, revision: string | null) => ({ release: { artifactId, revision, builtAt: "2026-12-25T12:10:00.000Z", apiContract: "scenographist.api/v1", capabilityContract: "scenographist.capabilities/v1" } });

let answers: Record<string, () => Response | Promise<Response>> = {};
function mount(pageBuild: string | null, app: () => Response | Promise<Response>, server: () => Response | Promise<Response>) {
  answers = { "/release.json": app, "/api/release": server };
  vi.stubGlobal("fetch", vi.fn(async (path: string, init?: RequestInit) => {
    expect(init?.cache).toBe("no-store");
    return answers[path]();
  }));
  if (pageBuild) document.head.insertAdjacentHTML("beforeend", `<meta name="scenographist-build" content="${pageBuild}">`);
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><AppVersion /></QueryClientProvider>);
}
const both = (text: string) => waitFor(() => expect(screen.getByTestId("app-version-both").textContent).toBe(text));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  document.querySelector('meta[name="scenographist-build"]')?.remove();
});

describe("App version", () => {
  it("says Same release when both revisions are known and equal", async () => {
    mount("web-1", () => Response.json(release("web-1", A)), () => Response.json(release(A, A)));
    await both("Same release");
    expect(screen.getByTestId("app-version-app").textContent).toMatch(/^aaaaaaa · built .*2026/);
    expect(screen.getByTestId("app-version-server").textContent).toMatch(/^aaaaaaa · built .*2026/);
  });

  it("says Different releases when the revisions differ, though the contracts match", async () => {
    mount("web-1", () => Response.json(release("web-1", A)), () => Response.json(release(B, B)));
    await both("Different releases");
  });

  it("never compares unknown revisions, even two of them", async () => {
    mount("web-1", () => Response.json(release("web-1", null)), () => Response.json(release(A, null)));
    await both("Not known");
  });

  it("does not take the newest app's revision for a page loaded from an older build", async () => {
    mount("web-1", () => Response.json(release("web-2", A)), () => Response.json(release(A, A)));
    await both("Not known");
    expect(screen.getByTestId("app-version-app").textContent).toBe("Not known");
    expect(screen.getByText(/Reload the page/)).toBeTruthy();
  });

  it("does not know the page's release when the page names no build", async () => {
    mount(null, () => Response.json(release("web-1", A)), () => Response.json(release(A, A)));
    await both("Not known");
    expect(screen.queryByText(/Reload the page/)).toBeNull();
  });

  it("offline or refused reads as not known, then recovers with Check again", async () => {
    mount("web-1", () => Promise.reject(new TypeError("offline")), () => new Response("<!doctype html>", { status: 503 }));
    await both("Not known");
    answers = { "/release.json": () => Response.json(release("web-1", A)), "/api/release": () => Response.json(release(A, A)) };
    fireEvent.click(await screen.findByRole("button", { name: "Check again" }));
    await both("Same release");
  });

  it("copies both revisions for support, without calling it a failure", async () => {
    const writeText = vi.fn(async (_text: string) => {});
    vi.stubGlobal("navigator", Object.assign(Object.create(navigator), { clipboard: { writeText } }));
    mount("web-1", () => Response.json(release("web-1", A)), () => Response.json(release(B, B)));
    await both("Different releases");
    fireEvent.click(screen.getByRole("button", { name: "Preview support summary" }));
    fireEvent.click(await screen.findByRole("button", { name: "Copy summary" }));
    expect(await screen.findByText("Support summary copied.")).toBeTruthy();
    expect(JSON.parse(writeText.mock.calls[0][0])).toMatchObject({ step: "app-version", code: "no-failure", buildRevision: B, appRevision: A });
  });

  it("offers the support summary only once the page's own release has been checked", async () => {
    let answer = (_: Response) => {};
    mount("web-1", () => new Promise<Response>((resolve) => { answer = resolve; }), () => Response.json(release(A, A)));
    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/release.json", expect.anything()));
    expect(screen.queryByRole("button", { name: "Preview support summary" })).toBeNull();
    answer(Response.json(release("web-1", A)));
    await both("Same release");
    fireEvent.click(screen.getByRole("button", { name: "Preview support summary" }));
    await waitFor(() => expect(screen.getByLabelText("Support summary").textContent).toContain(`"appRevision": "${A}"`));
  });

  it("keeps the check button focusable while it checks, and ignores a second press", async () => {
    mount("web-1", () => Response.json(release("web-1", A)), () => Response.json(release(A, A)));
    await both("Same release");
    let answer = (_: Response) => {};
    answers["/release.json"] = () => new Promise<Response>((resolve) => { answer = resolve; });
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    const checking = await screen.findByRole<HTMLButtonElement>("button", { name: "Checking…" });
    expect(checking.disabled).toBe(false);
    expect(checking.getAttribute("aria-disabled")).toBe("true");
    const calls = vi.mocked(fetch).mock.calls.length;
    fireEvent.click(checking);
    expect(fetch).toHaveBeenCalledTimes(calls);
    answer(Response.json(release("web-1", A)));
    expect((await screen.findByRole("button", { name: "Check again" })).getAttribute("aria-disabled")).toBeNull();
  });
});
