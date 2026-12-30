import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { queryClient } from "@/lib/queryClient";
import { harbourLight } from "@shared/harbour-light";
import { EXPERIENCE_KEY } from "@shared/lens/experience/saved";
import { PLAYBACK_SETTINGS_KEY } from "@shared/playback/score";
import { ShareSheet } from "./share-sheet";

const respond = (status: number, body: unknown) =>
  Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));
const take = (n: number) => ({
  id: `take-${n}`,
  sceneId: "s1",
  parentTakeId: null,
  number: n,
  name: `Take ${n}`,
  summary: "",
  sceneRevision: n,
  thumbnailKey: null,
  thumbnailUrl: null,
  author: "You",
  createdAt: "2026-12-04T10:00:00Z",
  current: n === 2,
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  queryClient.clear();
});

it("lists the scene's real takes, newest first, and pins the current one by default", async () => {
  const posts: unknown[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      if (url.endsWith("/takes")) return respond(200, { takes: [take(1), take(2)], settings: {} });
      if (url.endsWith("/review-links") && init?.method === "POST") {
        posts.push(JSON.parse(init.body as string));
        return respond(201, { path: "/review/abc", token: "abc", link: {} });
      }
      return respond(200, []);
    }),
  );
  render(
    <QueryClientProvider client={queryClient}>
      <ShareSheet open onOpenChange={() => {}} sceneId="s1" />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(screen.getByTestId("share-take").textContent).toContain("Take 2"));
  expect(screen.getByTestId("share-take").textContent).toContain("current · latest");
  expect(screen.queryByTestId("share-older")).toBeNull();
  fireEvent.click(screen.getByTestId("share-create"));
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0]).toMatchObject({ takeId: "take-2", access: "comment" });
});

it("shares the restored take, not a newer one, and says that a newer one exists", async () => {
  const posts: { takeId?: string }[] = [];
  vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => {
    // Take 2 was restored after take 3 was saved: it is current and approved.
    if (url.endsWith("/takes")) return respond(200, { takes: [take(1), { ...take(2), approved: true }, take(3)] });
    if (init?.method === "POST") { posts.push(JSON.parse(init.body as string)); return respond(201, { path: "/review/abc" }); }
    return respond(200, []);
  }));
  render(<QueryClientProvider client={queryClient}><ShareSheet open onOpenChange={() => {}} sceneId="s1" /></QueryClientProvider>);
  await waitFor(() => expect(screen.getByTestId("share-take").textContent).toMatch(/Take 2 · .+ · current · approved$/));
  expect(screen.getByTestId("share-older").textContent).toBe("This link shows Take 2, the current take. Take 3 is newer.");
  fireEvent.click(screen.getByTestId("share-create"));
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0].takeId).toBe("take-2");
});

it("does not claim clipboard success when permission is denied", async () => {
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: vi.fn(async () => { throw new Error("Denied"); }) } });
  vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => {
    if (url.endsWith("/takes")) return respond(200, { takes: [take(1)] });
    return init?.method === "POST" ? respond(201, { path: "/review/abc" }) : respond(200, []);
  }));
  render(<QueryClientProvider client={queryClient}><ShareSheet open onOpenChange={() => {}} sceneId="s1" /></QueryClientProvider>);
  await waitFor(() => expect((screen.getByTestId("share-create") as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByTestId("share-create"));
  await screen.findByText("Link created. Copy or select it before closing this sheet.");
  expect(screen.queryByText(/^Copied\./)).toBeNull();
  expect(screen.getByLabelText("Created review link")).toBeTruthy();
  expect(screen.getByRole("status").textContent).toContain("The browser blocked clipboard access");
  // The manual Copy button reports the same denial instead of failing silently.
  fireEvent.click(screen.getByRole("button", { name: "Copy" }));
  await waitFor(() => expect(navigator.clipboard.writeText).toHaveBeenCalledTimes(2));
  expect((await screen.findByRole("status")).textContent).toContain("Click the link to select it");
  expect(screen.queryByText(/^Copied\./)).toBeNull();
});

it("selects the whole created link when it is focused, for manual copying", async () => {
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
  vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => {
    if (url.endsWith("/takes")) return respond(200, { takes: [take(1)] });
    return init?.method === "POST" ? respond(201, { path: "/review/abc" }) : respond(200, []);
  }));
  render(<QueryClientProvider client={queryClient}><ShareSheet open onOpenChange={() => {}} sceneId="s1" /></QueryClientProvider>);
  await waitFor(() => expect((screen.getByTestId("share-create") as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByTestId("share-create"));
  const field = (await screen.findByLabelText("Created review link")) as HTMLInputElement;
  // No clipboard API at all counts as blocked.
  expect(screen.getByRole("status").textContent).toContain("The browser blocked clipboard access");
  fireEvent.focus(field);
  expect(field.selectionStart).toBe(0);
  expect(field.selectionEnd).toBe(field.value.length);
  expect(field.value).toMatch(/\/review\/abc$/);
});

it("relabels Create link Retry after a failed create and keeps the settings", async () => {
  let fail = true;
  vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => {
    if (url.endsWith("/takes")) return respond(200, { takes: [take(1)] });
    if (init?.method === "POST") return fail ? respond(503, { error: "Review links unavailable" }) : respond(201, { path: "/review/abc" });
    return respond(200, []);
  }));
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: vi.fn(async () => {}) } });
  render(<QueryClientProvider client={queryClient}><ShareSheet open onOpenChange={() => {}} sceneId="s1" /></QueryClientProvider>);
  await waitFor(() => expect((screen.getByTestId("share-create") as HTMLButtonElement).disabled).toBe(false));
  fireEvent.change(screen.getByLabelText("Password (optional)"), { target: { value: "stage-door" } });
  fireEvent.click(screen.getByTestId("share-create"));
  expect((await screen.findByRole("alert")).textContent).toContain("Review links unavailable");
  expect(screen.getByTestId("share-create").textContent).toBe("Retry");
  expect(screen.getByLabelText("Password (optional)")).toHaveProperty("value", "stage-door");
  fail = false;
  fireEvent.click(screen.getByTestId("share-create"));
  expect(await screen.findByText("Copied. This is the only time the link is shown.")).toBeTruthy();
  expect(screen.getByTestId("share-create").textContent).toBe("Create link");
  expect(screen.queryByRole("status")).toBeNull();
});


it("does not expose or copy a late link from the previous scene", async () => {
  let finish!: (response: Response) => void;
  const pending = new Promise<Response>((resolve) => { finish = resolve; });
  const writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => {
    if (url.endsWith("/takes")) return respond(200, { takes: [] });
    if (init?.method === "POST") return pending;
    return respond(200, []);
  }));
  const view = (sceneId: string) => <QueryClientProvider client={queryClient}><ShareSheet open onOpenChange={() => {}} sceneId={sceneId} /></QueryClientProvider>;
  const { rerender } = render(view("s1"));
  await waitFor(() => expect(screen.getByTestId("share-create")).toHaveProperty("disabled", false));
  fireEvent.click(screen.getByTestId("share-create"));
  rerender(view("s2"));
  fireEvent.change(screen.getByLabelText("Password (optional)"), { target: { value: "new-password" } });
  await act(async () => { finish(new Response(JSON.stringify({ path: "/review/old-scene" }))); await pending; });
  await waitFor(() => expect(screen.getByTestId("share-create")).toHaveProperty("disabled", false));
  expect(screen.queryByLabelText("Created review link")).toBeNull();
  expect(writeText).not.toHaveBeenCalled();
  expect(screen.getByLabelText("Password (optional)")).toHaveProperty("value", "new-password");
});


it("does not let an old request unlock a newer request after closing and reopening", async () => {
  const finishes: ((response: Response) => void)[] = [];
  vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => {
    if (url.endsWith("/takes")) return respond(200, { takes: [] });
    if (init?.method === "POST") return new Promise<Response>((resolve) => { finishes.push(resolve); });
    return respond(200, []);
  }));
  const view = (open: boolean) => <QueryClientProvider client={queryClient}><ShareSheet open={open} onOpenChange={() => {}} sceneId="s1" /></QueryClientProvider>;
  const { rerender } = render(view(true));
  await waitFor(() => expect(screen.getByTestId("share-create")).toHaveProperty("disabled", false));
  fireEvent.click(screen.getByTestId("share-create"));
  rerender(view(false)); rerender(view(true));
  // Opening again reads the takes again before one can be pinned.
  await waitFor(() => expect(screen.getByTestId("share-create")).toHaveProperty("disabled", false));
  fireEvent.click(screen.getByTestId("share-create"));
  await waitFor(() => expect(finishes).toHaveLength(2));
  expect(screen.getByTestId("share-create").textContent).toBe("Creating link…");
  await act(async () => { finishes[0](new Response(JSON.stringify({ error: "Old failure" }), { status: 503 })); });
  // Busy is aria-disabled so the focused button keeps focus; a press is ignored.
  expect(screen.getByTestId("share-create").getAttribute("aria-disabled")).toBe("true");
  expect(screen.queryByText(/Old failure/)).toBeNull();
  await act(async () => { finishes[1](new Response(JSON.stringify({ error: "Current failure" }), { status: 503 })); });
  expect((await screen.findByRole("alert")).textContent).toContain("Current failure");
  expect(screen.getByTestId("share-create")).toHaveProperty("disabled", false);
  expect(screen.getByTestId("share-create").getAttribute("aria-disabled")).toBeNull();
});

const frozen = (id = "screen", visible = true) => ({ ...take(2), snapshot: { objects: [{ id, name: "Frozen screen", visible, provenance: "visual only" }], settings: {} } });
const fieldShare = (id = "screen") => <QueryClientProvider client={queryClient}><ShareSheet open onOpenChange={() => {}} sceneId="s1" commentObjectId={id} /></QueryClientProvider>;

it("checks the frozen take before explicitly creating a comment link to that object", async () => {
  const posts: unknown[] = [];
  vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => {
    if (url.endsWith("/takes")) return respond(200, { takes: [take(2)] });
    if (url.endsWith("/api/takes/take-2")) return respond(200, frozen("screen / 1"));
    if (init?.method === "POST") { posts.push(JSON.parse(init.body as string)); return respond(201, { path: "/review/frozen" }); }
    return respond(200, []);
  }));
  render(fieldShare("screen / 1"));
  await waitFor(() => expect(screen.getByTestId("share-create")).toHaveProperty("disabled", false));
  expect(screen.getByRole("region", { name: "Comment target" }).textContent).toContain("Take 2 · revision 2 · Frozen screen");
  expect(screen.getByRole("region", { name: "Comment target" }).textContent).toContain("visual only");
  expect(posts).toEqual([]);
  fireEvent.click(screen.getByTestId("share-create"));
  const link = await screen.findByRole("link", { name: "Open saved-take review" });
  expect(link.getAttribute("href")).toMatch(/\/review\/frozen\?object=screen%20%2F%201$/);
  expect(posts).toEqual([{ takeId: "take-2", access: "comment", expiresInHours: 168 }]);
});

it.each([['missing', frozen("other")], ['hidden', frozen("screen", false)]])("blocks a %s object instead of linking it to an unrelated saved object", async (_state, snapshot) => {
  const posts = vi.fn();
  vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => {
    if (url.endsWith("/takes")) return respond(200, { takes: [take(2)] });
    if (url.endsWith("/api/takes/take-2")) return respond(200, snapshot);
    if (init?.method === "POST") posts();
    return respond(200, []);
  }));
  render(fieldShare());
  await waitFor(() => expect(screen.getByRole("region", { name: "Comment target" }).textContent).toContain("not available"));
  expect(screen.getByTestId("share-create")).toHaveProperty("disabled", true);
  fireEvent.click(screen.getByTestId("share-create"));
  expect(posts).not.toHaveBeenCalled();
});

it("holds a failed snapshot lookup closed until the explicit retry verifies it", async () => {
  let failed = true;
  vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => {
    if (url.endsWith("/takes")) return respond(200, { takes: [take(2)] });
    if (url.endsWith("/api/takes/take-2")) return failed ? respond(503, { error: "Unavailable" }) : respond(200, frozen());
    return respond(200, []);
  }));
  render(fieldShare());
  await screen.findByRole("button", { name: "Retry take" });
  expect(screen.getByTestId("share-create")).toHaveProperty("disabled", true);
  failed = false;fireEvent.click(screen.getByRole("button", { name: "Retry take" }));
  await waitFor(() => expect(screen.getByTestId("share-create")).toHaveProperty("disabled", false));
  expect(screen.getByRole("region", { name: "Comment target" }).textContent).toContain("Frozen screen");
});

it("offers retry when rechecking a previously cached take fails", async () => {
  let failed = false;
  vi.stubGlobal("fetch", vi.fn((url: string) => {
    if (url.endsWith("/takes")) return respond(200, { takes: [take(2)] });
    if (url.endsWith("/api/takes/take-2")) return failed ? respond(503, { error: "Unavailable" }) : respond(200, frozen());
    return respond(200, []);
  }));
  render(fieldShare());
  await waitFor(() => expect(screen.getByTestId("share-create")).toHaveProperty("disabled", false));
  failed = true;
  await act(async () => { await queryClient.invalidateQueries({ queryKey: ["/api/takes/take-2"] }); });
  await screen.findByRole("button", { name: "Retry take" });
  expect(screen.getByTestId("share-create")).toHaveProperty("disabled", true);
  failed = false;fireEvent.click(screen.getByRole("button", { name: "Retry take" }));
  await waitFor(() => expect(screen.getByTestId("share-create")).toHaveProperty("disabled", false));
});

it("does not expose or copy a late comment link after the selected object changes", async () => {
  let finish!: (response: Response) => void;
  const pending = new Promise<Response>(resolve => { finish = resolve; });
  const writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => {
    if (url.endsWith("/takes")) return respond(200, { takes: [take(2)] });
    if (url.endsWith("/api/takes/take-2")) return respond(200, frozen());
    return init?.method === "POST" ? pending : respond(200, []);
  }));
  const { rerender } = render(fieldShare());
  await waitFor(() => expect(screen.getByTestId("share-create")).toHaveProperty("disabled", false));
  fireEvent.click(screen.getByTestId("share-create"));
  rerender(fieldShare("missing"));
  await act(async () => { finish(new Response(JSON.stringify({ path: "/review/old-object" }))); await pending; });
  expect(screen.queryByLabelText("Created review link")).toBeNull();
  expect(writeText).not.toHaveBeenCalled();
  expect(screen.getByTestId("share-create")).toHaveProperty("disabled", true);
});

it("shares the take that is current now when another screen kept an older list", async () => {
  const posts: { takeId?: string }[] = [];
  let answer = () => {};
  const wait = new Promise<void>((done) => { answer = done; });
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith("/takes")) { await wait; return respond(200, { takes: [take(1), take(2)] }); }
    if (init?.method === "POST") { posts.push(JSON.parse(init.body as string)); return respond(201, { path: "/review/abc" }); }
    return respond(200, []);
  }));
  // As Takes or Export left it, before take 2 was saved in another tab.
  queryClient.setQueryData(["/api/scenes/s1/takes"], { takes: [take(1)] });
  render(<QueryClientProvider client={queryClient}><ShareSheet open onOpenChange={() => {}} sceneId="s1" /></QueryClientProvider>);
  const create = screen.getByTestId("share-create") as HTMLButtonElement;
  expect(create.disabled).toBe(true);
  answer();
  await waitFor(() => expect(create.disabled).toBe(false));
  fireEvent.click(create);
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0].takeId).toBe("take-2");
});

it("says that clients will see any stop notes while the take is still being checked", async () => {
  const snapshot = harbourLight({ width: 40, depth: 20, height: 4 });
  delete snapshot.settings[PLAYBACK_SETTINGS_KEY];
  let answer = () => {};
  const wait = new Promise<void>((done) => { answer = done; });
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url.endsWith("/api/takes/take-2")) { await wait; return respond(200, { ...take(2), snapshot }); }
    return respond(200, url.endsWith("/takes") ? { takes: [take(2)] } : []);
  }));
  render(<QueryClientProvider client={queryClient}><ShareSheet open onOpenChange={() => {}} sceneId="s1" /></QueryClientProvider>);
  await waitFor(() => expect(screen.getByTestId("share-create")).toHaveProperty("disabled", false));
  expect(screen.getByTestId("share-stop-notes").textContent).toBe("Checking this take for stop notes. Clients will see any it has.");
  answer();
  await waitFor(() => expect(screen.queryByTestId("share-stop-notes")).toBeNull());
});

it("says that clients will see stop notes only when the chosen take's visit shows some", async () => {
  const visit = harbourLight({ width: 40, depth: 20, height: 4 });
  const bare = structuredClone(visit);
  for (const route of (bare.settings[EXPERIENCE_KEY] as { routes: { beats?: unknown }[] }).routes) delete route.beats;
  const unplayed = structuredClone(visit);
  delete unplayed.settings[PLAYBACK_SETTINGS_KEY];
  for (const [snapshot, shown] of [[visit, "Clients will see the notes written for the stops in this take."], [bare, null], [unplayed, null], [null, "Could not check this take for stop notes. Clients will see any it has."]] as const) {
    const fetch = vi.fn((url: string) => url.endsWith("/takes") ? respond(200, { takes: [take(2)] })
      : url.endsWith("/api/takes/take-2") ? snapshot ? respond(200, { ...take(2), snapshot }) : respond(503, { error: "Unavailable" }) : respond(200, []));
    vi.stubGlobal("fetch", fetch);
    render(<QueryClientProvider client={queryClient}><ShareSheet open onOpenChange={() => {}} sceneId="s1" /></QueryClientProvider>);
    await waitFor(() => expect(queryClient.getQueryState(["/api/takes/take-2"])?.status).toBe(snapshot ? "success" : "error"));
    if (shown) expect((await screen.findByTestId("share-stop-notes")).textContent).toBe(shown);
    else { await act(async () => {}); expect(screen.queryByTestId("share-stop-notes")).toBeNull(); }
    expect(screen.getByTestId("share-create")).toHaveProperty("disabled", false);
    cleanup();
    queryClient.clear();
  }
});
