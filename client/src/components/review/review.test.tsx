import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import ReviewPage from "@/pages/review";
import type { Scene } from "@shared/scene";
import { EXPERIENCE_KEY, newExperience } from "@shared/lens/experience/saved";
import { PLAYBACK_SETTINGS_KEY, type Score } from "@shared/playback/score";
import { seconds } from "@shared/playback/ticks";

const scene: Scene = {
  id: "scene",
  projectId: "project",
  title: "Main stage",
  discipline: "stage",
  revision: 3,
  settings: {},
  bounds: { width: 24, depth: 18, height: 12 },
  objects: [
    {
      id: "gen",
      parentId: null,
      name: "Bar counter",
      group: "set",
      role: "bar",
      kind: "box",
      params: {},
      position: { x: 0, y: 0.5, z: 0 },
      size: { width: 3, height: 1, depth: 1 },
      rotation: { x: 0, y: 0, z: 0 },
      status: "draft",
      asset: null,
      material: null,
      notes: null,
      visible: true,
      locked: false,
      provenance: "visual only",
    },
  ],
};
const respond = (status: number, body: unknown) =>
  Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));

class FakeSocket {
  static instances: FakeSocket[] = [];
  constructor() { FakeSocket.instances.push(this); }
  static OPEN = 1;
  readyState = 0;
  sent: unknown[] = [];
  onopen?: () => void;
  onmessage?: (e: unknown) => void;
  onclose?: (e: { code: number; reason?: string }) => void;
  // Like a browser: sending before the socket opens throws.
  send(data: string) {
    if (this.readyState !== FakeSocket.OPEN) throw new DOMException("Still in CONNECTING state.", "InvalidStateError");
    this.sent.push(JSON.parse(data));
  }
  open() { this.readyState = FakeSocket.OPEN; this.onopen?.(); }
  close() {}
}
beforeEach(() => {
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal("matchMedia", () => ({ addEventListener() {}, removeEventListener() {} }));
});
// The command palette's list (cmdk) measures itself; jsdom has neither API.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;
Element.prototype.scrollIntoView ??= () => {};
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStorage.clear();
  FakeSocket.instances = [];
});

it("shows a refusal and no scene for a revoked link", async () => {
  vi.stubGlobal("fetch", vi.fn(() => respond(410, { error: "This review link has been revoked" })));
  render(<ReviewPage token="t" />);
  expect((await screen.findByRole("alert")).textContent).toContain("revoked");
  expect(screen.queryByText("Main stage")).toBeNull();
});

it("asks for the password and keeps the grant", async () => {
  const fetchMock = vi.fn((url: string, init?: RequestInit) => {
    if (url.endsWith("/unlock")) return respond(200, { grant: "g1" });
    const grant = new Headers(init?.headers).get("X-Review-Grant");
    if (!grant) return respond(401, { error: "This review link needs a password", details: { passwordRequired: true } });
    if (url.endsWith("/comments")) return respond(200, { threads: [], decisions: [] });
    return respond(200, {
      link: { access: "view", takeName: "Revision 3", takeDate: "2026-12-04T10:00:00Z", sceneName: "Main stage" },
      scene,
      viewpoints: [],
    });
  });
  vi.stubGlobal("fetch", fetchMock);
  render(<ReviewPage token="t" />);
  fireEvent.change(await screen.findByLabelText("Password"), { target: { value: "secret" } });
  fireEvent.click(screen.getByRole("button", { name: "Open" }));
  expect(await screen.findByText("Main stage")).toBeTruthy();
  expect(sessionStorage.getItem("review-grant:t")).toBe("g1");
  // View links offer no decision bar.
  expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
  expect(screen.getByText(/Revision 3/)).toBeTruthy();
});

it("moves between guided stops with the arrow keys and tags generated objects", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) =>
      url.endsWith("/comments")
        ? respond(200, { threads: [], decisions: [] })
        : respond(200, {
            link: { access: "comment", takeName: "Revision 3", takeDate: "2026-12-04T10:00:00Z", sceneName: "Main stage" },
            scene,
            viewpoints: ["From the house", "Upstage looking out"].map((name, i) => ({
              id: `vp-${i}`,
              name,
              position: { x: 0, y: 1.6, z: 10 },
              target: { x: 0, y: 1, z: 0 },
            })),
          }),
    ),
  );
  render(<ReviewPage token="t" />);
  const first = await screen.findByRole("button", { name: "From the house" });
  fireEvent.keyDown(document.body, { key: "ArrowRight" });
  await waitFor(() => expect(first.getAttribute("aria-current")).toBe("step"));
  fireEvent.keyDown(document.body, { key: "ArrowRight" });
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Upstage looking out" }).getAttribute("aria-current")).toBe("step"),
  );
  expect((screen.getByRole("button", { name: "Approve" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByText(/Objects in this take/));
  expect(screen.getByText("visual only")).toBeTruthy();
});

it("offers View in your space only when the take has a stored USDZ", async () => {
  const body = (ar: Record<string, string>) => ({
    link: { access: "view", takeName: "Take 2", takeDate: "2026-12-04T10:00:00Z", sceneName: "Main stage" },
    scene,
    viewpoints: [],
    ar,
  });
  vi.stubGlobal("innerWidth", 390);
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) => (url.endsWith("/comments") ? respond(200, { threads: [], decisions: [] }) : respond(200, body({})))),
  );
  render(<ReviewPage token="t" />);
  await screen.findByTestId("review-phone");
  expect(screen.queryByText("View in your space")).toBeNull();
  cleanup();
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) =>
      url.endsWith("/comments")
        ? respond(200, { threads: [], decisions: [] })
        : respond(200, body({ gen: "users/u/models/bar.usdz" })),
    ),
  );
  render(<ReviewPage token="t" />);
  const link = (await screen.findByText("View in your space")).closest("a")!;
  expect(link.getAttribute("rel")).toBe("ar");
  expect(link.getAttribute("href")).toContain("bar.usdz");
});

it("preserves a failed reply for retry instead of deleting the reviewer's text", async () => {
  const thread = { id: "comment", objectId: "gen", anchor: { x: 0, y: 0, z: 0 }, pinNumber: 1, authorName: "Director", body: "Check height", resolvedAt: null, outOfDate: false, replies: [] };
  vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => {
    if (init?.method === "POST") return respond(503, { error: "Review store unavailable" });
    if (url.endsWith("/comments")) return respond(200, { threads: [thread], decisions: [] });
    return respond(200, { link: { access: "comment", takeName: "Take1", takeDate: "2026-12-04", sceneName: "Main stage" }, scene, viewpoints: [], ar: {} });
  }));
  render(<ReviewPage token="t" />);
  fireEvent.change(await screen.findByLabelText("Your name"), { target: { value: "Designer" } });
  fireEvent.change(await screen.findByLabelText("Reply to comment"), { target: { value: "Keep this draft after failure" } });
  fireEvent.click(screen.getByRole("button", { name: /^Reply$/ }));
  await waitFor(() => expect(screen.getByText("Review store unavailable").getAttribute("role")).toBe("alert"));
  expect((screen.getByLabelText("Reply to comment") as HTMLInputElement).value).toBe("Keep this draft after failure");
});

it("shows a failed phone decision outside the closed comments drawer", async () => {
  vi.stubGlobal("innerWidth", 390);
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => init?.method === "POST"
    ? respond(503, { error: "Decision unavailable" })
    : respond(200, url.endsWith("/comments") ? { threads: [], decisions: [] } : { link: { access: "comment", takeName: "Take1", takeDate: "2026-12-04", sceneName: "Main stage" }, scene, viewpoints: [], ar: {} })));
  render(<ReviewPage token="t" />);
  fireEvent.change(await screen.findByLabelText("Your name"), { target: { value: "Director" } });
  fireEvent.click(screen.getByRole("button", { name: /^Approve$/ }));
  const alert = await screen.findByText("Decision unavailable");
  expect(alert.getAttribute("role")).toBe("alert");
  expect(alert.closest("header")).toBeTruthy();
  expect(screen.queryByRole("dialog")).toBeNull();
});


it("removes expired socket content and displays the server's expiry reason", async () => {
  vi.stubGlobal("fetch", vi.fn((url: string) => respond(200, url.endsWith("/comments") ? { threads: [], decisions: [] } : { link: { access: "view", takeName: "Take1", takeDate: "2026-12-04", sceneName: "Main stage" }, scene, viewpoints: [], ar: {} })));
  render(<ReviewPage token="t" />);
  await screen.findByRole("heading", { name: "Main stage" });
  act(() => FakeSocket.instances[0].onclose?.({ code: 4403, reason: "Review access has expired; reconnect" }));
  expect((await screen.findByRole("alert")).textContent).toContain("expired");
  expect(screen.queryByRole("heading", { name: "Main stage" })).toBeNull();
  expect(screen.queryByLabelText("Scene viewport")).toBeNull();
});

it("removes the open review content when the owner revokes its socket", async () => {
  vi.stubGlobal("fetch", vi.fn((url: string) => respond(200, url.endsWith("/comments") ? { threads: [], decisions: [] } : { link: { access: "view", takeName: "Take1", takeDate: "2026-12-04", sceneName: "Main stage" }, scene, viewpoints: [], ar: {} })));
  render(<ReviewPage token="t" />);
  await screen.findByRole("heading", { name: "Main stage" });
  act(() => FakeSocket.instances[0].onclose?.({ code: 4403 }));
  expect((await screen.findByRole("alert")).textContent).toContain("revoked");
  expect(screen.queryByRole("heading", { name: "Main stage" })).toBeNull();
  expect(screen.queryByLabelText("Scene viewport")).toBeNull();
});

const link = (access: "view" | "comment") => ({ access, takeName: "Take 4", takeDate: "2026-12-04T10:00:00Z", sceneName: "Main stage" });
const pin = (id: string, n: number, extra: Record<string, unknown> = {}) => ({
  id, objectId: "gen", anchor: { x: 0, y: 0, z: 0 }, pinNumber: n, authorName: "Director", body: `Note ${n}`,
  resolvedAt: null, createdAt: "2026-12-04T10:00:00Z", outOfDate: false, replies: [], ...extra,
});
const stops = ["From the house", "Upstage looking out", "Wing left"].map((name, i) => ({
  id: `vp-${i}`, name, position: { x: 0, y: 1.6, z: 10 }, target: { x: 0, y: 1, z: 0 },
}));
function serve(access: "view" | "comment", threads: unknown[], post?: () => Promise<Response>) {
  vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => {
    if (init?.method === "POST") return post ? post() : respond(200, { threads });
    if (url.endsWith("/comments")) return respond(200, { threads, decisions: [] });
    return respond(200, { link: link(access), scene, viewpoints: stops, ar: {} });
  }));
}
const phone = () => {
  vi.stubGlobal("innerWidth", 390);
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
};

it("marks the header take as pinned so reviewers know later edits do not appear", async () => {
  serve("comment", []);
  render(<ReviewPage token="t" />);
  const pinned = await screen.findByTitle("Pinned take · later edits don't appear");
  expect(pinned.textContent).toContain("pinned");
  expect(pinned.closest("p")!.textContent).toMatch(/^Take 4 · .+ · pinned/);
});

it("counts open threads, hides resolved ones by default and shows them on request", async () => {
  serve("comment", [pin("a", 1), pin("b", 2, { outOfDate: true }), pin("c", 3, { resolvedAt: "2026-12-05T10:00:00Z" })]);
  render(<ReviewPage token="t" />);
  expect(await screen.findByRole("heading", { name: "Comments · 2 open" })).toBeTruthy();
  expect(screen.queryByText("Note 3")).toBeNull();
  expect(document.querySelector('[data-marker="pin-c"]')).toBeNull();
  expect(document.querySelector('[data-marker="pin-a"]')!.getAttribute("data-tone")).toBe("open");
  expect(document.querySelector('[data-marker="pin-b"]')!.getAttribute("data-tone")).toBe("out-of-date");
  fireEvent.click(screen.getByRole("button", { name: "Show resolved" }));
  expect(screen.getByText("Note 3")).toBeTruthy();
  expect(document.querySelector('[data-marker="pin-c"]')!.getAttribute("data-tone")).toBe("resolved");
  fireEvent.click(screen.getByRole("button", { name: "Hide resolved" }));
  expect(screen.queryByText("Note 3")).toBeNull();
});

it("says when every thread is resolved instead of showing an empty panel", async () => {
  serve("comment", [pin("c", 1, { resolvedAt: "2026-12-05T10:00:00Z" })]);
  render(<ReviewPage token="t" />);
  expect(await screen.findByRole("heading", { name: "Comments · 0 open" })).toBeTruthy();
  expect(screen.getByText("No open comments. Every thread is resolved.")).toBeTruthy();
});

it("explains a view-only link instead of silently removing comment and decision controls", async () => {
  serve("view", [pin("a", 1)]);
  render(<ReviewPage token="t" />);
  expect(await screen.findByText("View-only link · comments are off")).toBeTruthy();
  expect(screen.getByRole("region", { name: "Decision" }).textContent).toBe("View-only link · approving and requesting changes are off. To comment or answer, ask for another link.");
  expect(screen.getByText("Note 1")).toBeTruthy();
  for (const name of ["Approve", "Request changes", "Reply", "Resolve"])
    expect(screen.queryByRole("button", { name })).toBeNull();
  expect(screen.queryByLabelText("Reply to comment")).toBeNull();
});

it("jumps to a stop with its number key, but not while typing, and lists review shortcuts", async () => {
  serve("comment", []);
  render(<ReviewPage token="t" />);
  const third = await screen.findByRole("button", { name: "Wing left" });
  const name = screen.getByLabelText("Your name");
  fireEvent.keyDown(name, { key: "3" });
  expect(third.getAttribute("aria-current")).toBeNull();
  fireEvent.keyDown(document.body, { key: "3" });
  await waitFor(() => expect(third.getAttribute("aria-current")).toBe("step"));
  fireEvent.keyDown(document.body, { key: "ArrowRight" });
  await waitFor(() => expect(screen.getByRole("button", { name: "From the house" }).getAttribute("aria-current")).toBe("step"));
  fireEvent.keyDown(document.body, { key: "?" });
  const list = await screen.findByRole("dialog");
  expect(list.textContent).toContain("Go to viewpoint: Wing left");
  expect(list.textContent).toContain("Next viewpoint");
  fireEvent.keyDown(document.body, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  fireEvent.keyDown(document.body, { key: "k", ctrlKey: true });
  expect((await screen.findByRole("dialog")).textContent).toContain("Previous viewpoint");
});

it("toggles the phone comments sheet with C", async () => {
  phone();
  serve("comment", [pin("a", 1)]);
  render(<ReviewPage token="t" />);
  await screen.findByTestId("review-phone");
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.keyDown(document.body, { key: "c" });
  const sheet = await screen.findByRole("dialog");
  expect(sheet.textContent).toContain("Comments · 1 open");
  expect(sheet.textContent).toContain("Note 1");
});

it("relabels a failed reply Retry and explains the failure on that thread", async () => {
  serve("comment", [pin("a", 1), pin("b", 2)], () => respond(503, { error: "Review store unavailable" }));
  render(<ReviewPage token="t" />);
  fireEvent.change(await screen.findByLabelText("Your name"), { target: { value: "Designer" } });
  const [first] = await screen.findAllByLabelText("Reply to comment");
  fireEvent.change(first, { target: { value: "Lower it" } });
  fireEvent.click(screen.getAllByRole("button", { name: /^Reply$/ })[0]);
  const inline = await screen.findByTestId("thread-write-error");
  expect(inline.textContent).toBe("Reply not saved · Review store unavailable. Your text is kept below.");
  expect(inline.closest("article")!.textContent).toContain("Note 1");
  expect(screen.getAllByRole("button", { name: "Retry" })).toHaveLength(1);
  expect((screen.getAllByLabelText("Reply to comment")[0] as HTMLInputElement).value).toBe("Lower it");
});

it("offers Open comments to retry beside a failed phone reply and opens the sheet", async () => {
  phone();
  serve("comment", [pin("a", 1)], () => respond(503, { error: "Review store unavailable" }));
  render(<ReviewPage token="t" />);
  fireEvent.change(await screen.findByLabelText("Your name"), { target: { value: "Designer" } });
  fireEvent.click(screen.getByRole("button", { name: "Comments (1)" }));
  fireEvent.change(await screen.findByLabelText("Reply to comment"), { target: { value: "Lower it" } });
  fireEvent.click(screen.getByRole("button", { name: /^Reply$/ }));
  await screen.findByTestId("thread-write-error");
  expect(screen.queryByRole("button", { name: "Open comments to retry" })).toBeNull();
  fireEvent.keyDown(document.body, { key: "c" });
  const reopen = await screen.findByRole("button", { name: "Open comments to retry" });
  const alert = screen.getByText("Review store unavailable");
  expect(alert.closest("header")).toBeTruthy();
  fireEvent.click(reopen);
  const sheet = await screen.findByRole("dialog");
  expect((sheet.querySelector('input[aria-label="Reply to comment"]') as HTMLInputElement).value).toBe("Lower it");
  expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
});

it("keeps the requested-changes note and relabels Send request Retry after a failure", async () => {
  serve("comment", [], () => respond(503, { error: "Decision unavailable" }));
  render(<ReviewPage token="t" />);
  fireEvent.change(await screen.findByLabelText("Your name"), { target: { value: "Director" } });
  fireEvent.click(screen.getByRole("button", { name: "Request changes" }));
  fireEvent.change(screen.getByLabelText("Requested changes"), { target: { value: "Raise the rail" } });
  fireEvent.click(screen.getByRole("button", { name: "Send request" }));
  expect((await screen.findByText("Decision unavailable")).getAttribute("role")).toBe("alert");
  expect(await screen.findByRole("button", { name: "Retry" })).toBeTruthy();
  expect((screen.getByLabelText("Requested changes") as HTMLInputElement).value).toBe("Raise the rail");
  expect(screen.queryByTestId("thread-write-error")).toBeNull();
  expect(screen.queryByRole("button", { name: "Open comments to retry" })).toBeNull();
});

it("does not carry a failed Approve over to the change-request Retry label", async () => {
  serve("comment", [], () => respond(503, { error: "Decision unavailable" }));
  render(<ReviewPage token="t" />);
  fireEvent.change(await screen.findByLabelText("Your name"), { target: { value: "Director" } });
  fireEvent.click(screen.getByRole("button", { name: "Approve" }));
  await screen.findByText("Decision unavailable");
  await waitFor(() => expect((screen.getByRole("button", { name: "Request changes" }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole("button", { name: "Request changes" }));
  expect(screen.getByRole("button", { name: "Send request" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
});

/** Serves one link and records each decision sent, answering it as the Worker does. */
function serveAnswers(extra: Record<string, unknown> = {}, decisions: unknown[] = []) {
  const sent: Record<string, unknown>[] = [];
  vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      const body = JSON.parse(String(init.body));
      sent.push(body);
      return respond(201, { note: null, ...body, createdAt: new Date(Date.UTC(2026, 11, 5, 10, sent.length)).toISOString() });
    }
    if (url.endsWith("/comments")) return respond(200, { threads: [], decisions });
    return respond(200, { link: { ...link("comment"), ...extra }, scene, viewpoints: [], ar: {} });
  }));
  return sent;
}

it("never sends a cancelled change request with an approval", async () => {
  const sent = serveAnswers();
  render(<ReviewPage token="t" />);
  fireEvent.change(await screen.findByLabelText("Your name"), { target: { value: "Kim" } });
  fireEvent.click(screen.getByRole("button", { name: "Request changes" }));
  fireEvent.change(screen.getByLabelText("Requested changes"), { target: { value: "Raise the rail" } });
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  fireEvent.click(screen.getByRole("button", { name: "Approve" }));
  await waitFor(() => expect(sent).toEqual([{ decision: "approved", reviewerName: "Kim" }]));
});

it("says what an approval covers, then lets the same person change it", async () => {
  const sent = serveAnswers();
  render(<ReviewPage token="t" />);
  fireEvent.change(await screen.findByLabelText("Your name"), { target: { value: "Kim" } });
  const bar = screen.getByRole("region", { name: "Decision" });
  expect(bar.textContent).not.toContain("newest answer");
  fireEvent.click(within(bar).getByRole("button", { name: "Approve" }));
  const change = await within(bar).findByRole("button", { name: "Change my answer" });
  expect(within(bar).getByRole("status").textContent).toBe("Approved by Kim. This is for Take 4 only; a later take needs a new answer.");
  expect(within(bar).queryByRole("button", { name: "Approve" })).toBeNull();
  expect(document.activeElement).toBe(bar);
  fireEvent.click(change);
  expect(within(bar).getByText("The newest answer counts.")).toBeTruthy();
  // Cancel keeps the answer already given.
  fireEvent.click(within(bar).getByRole("button", { name: "Request changes" }));
  fireEvent.click(within(bar).getByRole("button", { name: "Cancel" }));
  fireEvent.click(within(bar).getByRole("button", { name: "Change my answer" }));
  fireEvent.click(within(bar).getByRole("button", { name: "Request changes" }));
  fireEvent.change(within(bar).getByLabelText("Requested changes"), { target: { value: "Raise the rail" } });
  fireEvent.click(within(bar).getByRole("button", { name: "Send request" }));
  expect(await within(bar).findByText("“Raise the rail”")).toBeTruthy();
  expect(within(bar).getByRole("status").textContent).toContain("Changes requested by Kim. This is for Take 4 only");
  expect(sent).toEqual([
    { decision: "approved", reviewerName: "Kim" },
    { decision: "changes_requested", note: "Raise the rail", reviewerName: "Kim" },
  ]);
});

it("lets another person answer after someone else, and says the newest answer counts", async () => {
  serveAnswers({}, [{ decision: "approved", note: null, reviewerName: "Kim", createdAt: "2026-12-04T10:00:00Z" }]);
  render(<ReviewPage token="t" />);
  fireEvent.change(await screen.findByLabelText("Your name"), { target: { value: "Robin" } });
  const bar = screen.getByRole("region", { name: "Decision" });
  expect(await within(bar).findByText("The newest answer counts.")).toBeTruthy();
  expect(within(bar).queryByRole("button", { name: "Change my answer" })).toBeNull();
  expect((within(bar).getByRole("button", { name: "Approve" }) as HTMLButtonElement).disabled).toBe(false);
});

it("does not cancel a change request that is already being sent", async () => {
  serve("comment", [], () => new Promise<Response>(() => {}));
  render(<ReviewPage token="t" />);
  fireEvent.change(await screen.findByLabelText("Your name"), { target: { value: "Kim" } });
  fireEvent.click(screen.getByRole("button", { name: "Request changes" }));
  fireEvent.change(screen.getByLabelText("Requested changes"), { target: { value: "Raise the rail" } });
  fireEvent.click(screen.getByRole("button", { name: "Send request" }));
  expect((screen.getByRole("button", { name: "Cancel" }) as HTMLButtonElement).disabled).toBe(true);
});

it("shows when the link ends, and says nothing for a link without an end date", async () => {
  const end = new Date(new Date().getFullYear() + 1, 0, 1, 12);
  serveAnswers({ expiresAt: end.toISOString() });
  render(<ReviewPage token="t" />);
  const until = await screen.findByText(/^This link works until/);
  expect(until.textContent).toBe(`This link works until ${end.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}`);
  cleanup();
  serveAnswers({ expiresAt: null });
  render(<ReviewPage token="t" />);
  await screen.findByRole("heading", { name: "Main stage" });
  expect(screen.queryByText(/This link works until/)).toBeNull();
});

it.each([
  [410, "This review link has been revoked", true],
  [410, "This review link has expired", true],
  [404, "Review link not found", false],
])("on a %i '%s' says answers are kept: %s", async (status, error, kept) => {
  vi.stubGlobal("fetch", vi.fn(() => respond(status, { error })));
  render(<ReviewPage token="t" />);
  await screen.findByRole("alert");
  expect(!!screen.queryByText(/Comments and answers already given are kept\./)).toBe(kept);
});

it("promises nothing when an open link's scene is deleted", async () => {
  serve("comment", []);
  render(<ReviewPage token="t" />);
  await screen.findByRole("heading", { name: "Main stage" });
  act(() => FakeSocket.instances[0].onclose?.({ code: 4403, reason: "Review link not found" }));
  expect((await screen.findByRole("alert")).textContent).toContain("not found");
  expect(screen.queryByText(/already given are kept/)).toBeNull();
});

it("labels a resolved pin resolved even when it is also out of date", async () => {
  serve("comment", [pin("c", 1, { resolvedAt: "2026-12-05T10:00:00Z", outOfDate: true })]);
  render(<ReviewPage token="t" />);
  fireEvent.click(await screen.findByRole("button", { name: "Show resolved" }));
  const marker = document.querySelector('[data-marker="pin-c"]')!;
  expect(marker.getAttribute("data-tone")).toBe("resolved");
  expect(marker.getAttribute("aria-label")).toBe("Pin 1 · resolved");
});

it("reopens a resolved thread from the thread list", async () => {
  const resolved = pin("c", 1, { resolvedAt: "2026-12-05T10:00:00Z" });
  const posts: string[] = [];
  vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      posts.push(url);
      return respond(200, { threads: [{ ...resolved, resolvedAt: null }] });
    }
    if (url.endsWith("/comments")) return respond(200, { threads: [resolved], decisions: [] });
    return respond(200, { link: link("comment"), scene, viewpoints: stops, ar: {} });
  }));
  render(<ReviewPage token="t" />);
  expect(await screen.findByRole("heading", { name: "Comments · 0 open" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Show resolved" }));
  expect(screen.queryByRole("button", { name: /^Resolve comment/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /^Reopen comment/ }));
  expect(await screen.findByRole("heading", { name: "Comments · 1 open" })).toBeTruthy();
  expect(posts).toEqual(["/api/review/t/comments/c/reopen"]);
  expect(screen.queryByRole("button", { name: /^Reopen comment/ })).toBeNull();
  expect(screen.getByRole("button", { name: /^Resolve comment/ })).toBeTruthy();
});

it("relabels a failed Reopen Retry and explains the failure on that thread", async () => {
  serve("comment", [pin("a", 1), pin("c", 2, { resolvedAt: "2026-12-05T10:00:00Z" })], () => respond(503, { error: "Review store unavailable" }));
  render(<ReviewPage token="t" />);
  fireEvent.click(await screen.findByRole("button", { name: "Show resolved" }));
  fireEvent.click(screen.getByRole("button", { name: /^Reopen comment/ }));
  const inline = await screen.findByTestId("thread-write-error");
  expect(inline.textContent).toBe("Not reopened · Review store unavailable.");
  expect(inline.closest("article")!.textContent).toContain("Note 2");
  // The resolved thread's content is faded, but the error and Retry are not.
  expect(inline.closest("article")!.querySelector(".opacity-60")!.textContent).toContain("Note 2");
  expect(inline.closest(".opacity-60")).toBeNull();
  const retry = await screen.findByRole("button", { name: "Retry reopening comment 2" });
  expect((retry as HTMLButtonElement).disabled).toBe(false);
  expect(retry.closest(".opacity-60")).toBeNull();
  expect(screen.queryByRole("button", { name: /^Reopen comment/ })).toBeNull();
});

it("names each thread's Reopen and Resolve by its pin for screen readers", async () => {
  serve("comment", [
    pin("a", 1),
    pin("b", 2),
    pin("c", 3, { resolvedAt: "2026-12-05T10:00:00Z" }),
    pin("d", 4, { resolvedAt: "2026-12-05T10:00:00Z" }),
  ]);
  render(<ReviewPage token="t" />);
  fireEvent.click(await screen.findByRole("button", { name: "Show resolved" }));
  expect(screen.getAllByRole("button", { name: /^Resolve comment/ }).map((b) => b.getAttribute("aria-label"))).toEqual(["Resolve comment 1", "Resolve comment 2"]);
  expect(screen.getAllByRole("button", { name: /^Reopen comment/ }).map((b) => b.getAttribute("aria-label"))).toEqual(["Reopen comment 3", "Reopen comment 4"]);
});

it("offers no Reopen on a view-only link", async () => {
  serve("view", [pin("c", 1, { resolvedAt: "2026-12-05T10:00:00Z" })]);
  render(<ReviewPage token="t" />);
  fireEvent.click(await screen.findByRole("button", { name: "Show resolved" }));
  expect(screen.getByText("Note 1")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /^Reopen comment/ })).toBeNull();
});

it("keeps the review on screen when a name is typed before the live socket opens, and sends it on open", async () => {
  // CI runs 48546150651 and 48549935564: send() while connecting threw and the
  // error boundary replaced the review.
  vi.stubGlobal("fetch", vi.fn((url: string) =>
    url.endsWith("/comments")
      ? respond(200, { threads: [], decisions: [] })
      : respond(200, { link: { access: "comment", takeName: "Take1", takeDate: "2026-12-04", sceneName: "Main stage" }, scene, viewpoints: [], ar: {} })));
  render(<ReviewPage token="t" />);
  fireEvent.change(await screen.findByLabelText("Your name"), { target: { value: "Early reviewer" } });
  expect(screen.queryByText("Something went wrong")).toBeNull();
  expect(screen.getByText("Main stage")).toBeTruthy();
  const socket = FakeSocket.instances.at(-1)!;
  expect(socket.sent).toEqual([]);
  act(() => socket.open());
  expect(socket.sent).toEqual([{ type: "presence", name: "Early reviewer" }]);
  // Once open, a changed name is sent at once.
  fireEvent.change(screen.getByLabelText("Your name"), { target: { value: "Renamed reviewer" } });
  expect(socket.sent.at(-1)).toEqual({ type: "presence", name: "Renamed reviewer" });
});

it("mints a new Idempotency-Key when the reviewer renames before Retry, so a pin or reply is not refused forever (#138)", async () => {
  // Like the Worker: the first attempt under a key is stored but its answer is
  // lost; a repeat under that key must match what was stored, or it is a 409.
  const stored = new Map<string, string>();
  const keys: string[] = [];
  vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      const key = new Headers(init.headers).get("Idempotency-Key")!;
      const { authorName, body, objectId, anchor, parentId } = JSON.parse(String(init.body));
      const content = JSON.stringify([authorName, body, objectId, anchor, parentId]);
      keys.push(key);
      if (!stored.has(key)) { stored.set(key, content); return respond(503, { error: "Synthetic: stored, but the answer was lost" }); }
      if (stored.get(key) !== content) return respond(409, { error: "This retry does not match the comment it repeats. Post it as a new comment." });
      return respond(200, { threads: [pin("a", 1)], replayed: true });
    }
    if (url.endsWith("/comments")) return respond(200, { threads: [pin("a", 1)], decisions: [] });
    return respond(200, { link: link("comment"), scene, viewpoints: [], ar: {} });
  }));
  render(<ReviewPage token="t" />);
  const name = await screen.findByLabelText("Your name");
  fireEvent.change(name, { target: { value: "Designer" } });
  // A pin: the answer is lost, the reviewer fixes their name, then Retry.
  fireEvent.click(await screen.findByRole("button", { name: "Pin comment" }));
  fireEvent.change(await screen.findByLabelText("Comment on pinned object"), { target: { value: "Lower the bar" } });
  fireEvent.click(screen.getByRole("button", { name: "Post" }));
  await screen.findByRole("button", { name: "Retry" });
  fireEvent.change(name, { target: { value: "Designer B" } });
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(keys).toHaveLength(2));
  expect(keys[1]).not.toBe(keys[0]);
  // A reply, the same way.
  fireEvent.change(screen.getByLabelText("Reply to comment"), { target: { value: "Agreed" } });
  fireEvent.click(screen.getByRole("button", { name: /^Reply$/ }));
  await waitFor(() => expect(keys).toHaveLength(3));
  const reply = within(screen.getByLabelText("Reply to comment").closest("form")!);
  await reply.findByRole("button", { name: "Retry" });
  fireEvent.change(name, { target: { value: "Designer C" } });
  fireEvent.click(reply.getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(keys).toHaveLength(4));
  expect(keys[3]).not.toBe(keys[2]);
  // The refused reply keeps its text for the next Retry.
  await waitFor(() => expect((screen.getByLabelText("Reply to comment") as HTMLInputElement).value).toBe("Agreed"));
});

/** A take with three stops, and a cue at each: at 0, 3 and 6 of 8 seconds. */
function visitScene(stops = ["Arrival", "Archive", "Reveal"], cues = true): Scene {
  const ids = stops.map((name) => name.toLowerCase());
  const plan = { ...newExperience(scene, "exhibition-event"),
    zones: stops.map((name, i) => ({ id: ids[i], name, kind: "experience", objectIds: [], notes: `Private ${name}`, outline: [{ x: i * 4, z: 0 }, { x: i * 4 + 3, z: 0 }, { x: i * 4 + 3, z: 3 }] })),
    routes: [{ id: "r", name: "Route", points: ids.map((_, i) => ({ x: i * 4, z: 0 })), targetWidthM: 1, assumedSpeedMps: null, waypointIds: ids.map((id) => `w-${id}`), segmentIds: ids.slice(1).map((id) => `g-${id}`), zoneIds: ids, stopIds: ids.map((id) => `s-${id}`),
      beats: ids.map((id, i) => ({ stopId: `s-${id}`, intent: `What happens in ${stops[i]}`, viewpoint: `Look into ${stops[i]}`, reveal: "hold", durationTicks: null, cueId: `c-${id}`, skipToStopId: null, stepFreeAlternative: null })) }] };
  const score: Score = { version: 1, frameRate: { num: 25, den: 1 }, durationTicks: seconds(8), loop: null,
    tracks: [{ id: "t", target: { kind: "object", id: "gen" }, param: "level", base: 0 }],
    cues: cues ? ids.map((id, i) => ({ id: `c-${id}`, label: `${stops[i]} cue`, order: i, stopId: `s-${id}`, trigger: { type: "time", at: seconds(i * 3) }, changes: [{ trackId: "t", curve: "step", points: [{ at: 0, value: 1 }] }] })) : [] };
  return { ...scene, settings: { [EXPERIENCE_KEY]: plan, [PLAYBACK_SETTINGS_KEY]: score } };
}
function serveVisit(shown: Scene, access = "view", viewpoints: unknown[] = []) {
  const asked = vi.fn((url: string, _init?: RequestInit) => {
    if (url.endsWith("/comments")) return respond(200, { threads: [], decisions: [] });
    const other = url.includes("/revised");
    return respond(200, { link: { access, takeId: other ? "take-2" : "take-1", takeName: other ? "Take 2" : "Take 1", takeDate: "2026-12-04", sceneName: "Main stage" }, scene: shown, viewpoints, ar: {} });
  });
  vi.stubGlobal("fetch", asked);
  return asked;
}
const atStop = () => document.querySelector("[data-review-stop][aria-current='step']")?.getAttribute("data-review-stop");
const caption = () => screen.getByTestId("guided-caption-text").textContent;
const visitButton = (name: string) => screen.getByRole("button", { name });

it("plays the frozen take's visit as captions on a view-only link, and says light and sound do not change", async () => {
  const asked = serveVisit(visitScene());
  render(<ReviewPage token="t" />);
  expect((await screen.findByTestId("review-visit")).textContent).toContain("Captions only. The light and sound do not change on this page.");
  expect(caption()).toBe("Cue 1 of 3 · Arrival cueStop 1 · ArrivalWhat happens in ArrivalLook into Arrival");
  // The object is named, but is no button: nothing on this page selects one.
  expect(screen.getByRole("group", { name: "Cue captions" }).textContent).toContain("Objects: Bar counter");
  expect(screen.queryByRole("button", { name: /Bar counter/ })).toBeNull();
  const before = asked.mock.calls.length;
  fireEvent.click(visitButton("Next cue caption"));
  expect(caption()).toContain("What happens in Archive");
  expect(atStop()).toBe("s-archive");
  expect(screen.getByTestId("review-visit-announcer").textContent).toContain("Cue 2 of 3, Archive cue");
  // The review page's own keys leave [ and ] free.
  fireEvent.keyDown(document.body, { key: "]" });
  expect([caption()!.includes("Reveal"), atStop()]).toEqual([true, "s-reveal"]);
  fireEvent.keyDown(document.body, { key: "[" });
  expect(atStop()).toBe("s-archive");
  expect(asked.mock.calls.length).toBe(before);
  // The planner's own room notes are in the plan, but are not part of the visit.
  expect(document.body.textContent).not.toContain("Private");
});

it("plays a visit whose link leaves out the stop notes and cue names", async () => {
  const older = visitScene();
  for (const route of (older.settings[EXPERIENCE_KEY] as { routes: { beats?: unknown }[] }).routes) delete route.beats;
  const { cues } = older.settings[PLAYBACK_SETTINGS_KEY] as Score;
  // Between the first two in time: the cues that play are numbered without it.
  cues.push({ ...cues[0], id: "c-room", order: 9, trigger: { type: "zone-entry", zoneId: "archive", after: seconds(1), rearm: "once" } } as (typeof cues)[number]);
  for (const cue of cues) delete cue.label;
  serveVisit(older);
  render(<ReviewPage token="t" />);
  await screen.findByTestId("review-visit");
  expect(caption()).toBe("Cue 1 of 3Stop 1 · Arrival");
  fireEvent.click(visitButton("Next cue caption"));
  expect([caption(), atStop()]).toEqual(["Cue 2 of 3Stop 2 · Archive", "s-archive"]);
  expect(screen.getByTestId("review-visit-announcer").textContent).toBe("Cue 2 of 3: Bar counter.");
  expect(screen.getByTestId("guided-visit-skipped").querySelector("li")!.textContent).toBe("One cue: it waits for a visitor to enter a room");
});

it("pauses the visit when a stop is chosen by click or key, and Play returns to its place", async () => {
  serveVisit(visitScene());
  render(<ReviewPage token="t" />);
  await screen.findByTestId("review-visit");
  fireEvent.click(visitButton("Play visit"));
  fireEvent.click(screen.getByRole("button", { name: /^3\. Reveal/ }));
  expect(atStop()).toBe("s-reveal");
  expect(screen.getByText("Paused, because you chose another view.")).toBeTruthy();
  expect(caption()).toContain("Arrival");
  fireEvent.click(visitButton("Play visit"));
  expect(atStop()).toBe("s-arrival");
  fireEvent.keyDown(document.body, { key: "ArrowRight" });
  expect(atStop()).toBe("s-archive");
  expect(visitButton("Play visit")).toBeTruthy();
});

it("pauses for a viewpoint where the take has no journey stops", async () => {
  const bare = visitScene();
  delete bare.settings[EXPERIENCE_KEY];
  for (const cue of (bare.settings[PLAYBACK_SETTINGS_KEY] as Score).cues) delete cue.stopId;
  serveVisit(bare, "view", [{ id: "v", name: "From the house", position: { x: 0, y: 1, z: 5 }, target: { x: 0, y: 1, z: 0 } }]);
  render(<ReviewPage token="t" />);
  await screen.findByTestId("review-visit");
  fireEvent.click(visitButton("Play visit"));
  fireEvent.click(visitButton("From the house"));
  expect(visitButton("From the house").getAttribute("aria-current")).toBe("step");
  expect(visitButton("Play visit")).toBeTruthy();
});

it("offers no visit without a score that plays", async () => {
  for (const shown of [scene, visitScene(undefined, false), { ...scene, settings: { [PLAYBACK_SETTINGS_KEY]: { version: 999 } } }]) {
    serveVisit(shown);
    render(<ReviewPage token="t" />);
    await screen.findByRole("heading", { name: "Main stage" });
    expect(screen.queryByTestId("review-visit")).toBeNull();
    cleanup();
  }
});

it("folds the visit on a phone, and folding it again pauses it", async () => {
  phone();
  serveVisit(visitScene());
  render(<ReviewPage token="t" />);
  await screen.findByTestId("review-phone");
  const fold = screen.getByTestId("review-visit") as HTMLDetailsElement;
  await waitFor(() => expect(fold.open).toBe(false));
  fireEvent.click(screen.getByText("Play the visit as captions"));
  await waitFor(() => expect(fold.open).toBe(true));
  await waitFor(() => { fireEvent.click(visitButton("Play visit")); expect(visitButton("Pause visit")).toBeTruthy(); });
  fireEvent.click(screen.getByText("Play the visit as captions"));
  await waitFor(() => expect(fold.textContent).toContain("Play visit"));
});

it("puts the visit away, paused, while takes are compared", async () => {
  serveVisit(visitScene());
  render(<ReviewPage token="t" />);
  const visit = await screen.findByTestId("review-visit");
  fireEvent.click(visitButton("Next cue caption"));
  fireEvent.click(visitButton("Play visit"));
  fireEvent.change(screen.getByLabelText("Revised take review link"), { target: { value: `${location.origin}/review/revised` } });
  fireEvent.submit(screen.getByRole("form", { name: "Compare a revised take" }));
  await screen.findByRole("region", { name: "Take comparison" });
  expect(visit.hidden).toBe(true);
  expect(visit.textContent).toContain("Play visit");
  fireEvent.keyDown(document.body, { key: "]" });
  expect(caption()).toContain("Archive");
  fireEvent.click(visitButton("Return to source take"));
  await waitFor(() => expect(visit.hidden).toBe(false));
  expect(caption()).toContain("Archive");
});

it("keeps a stop comment that is being written on its own stop while the visit plays on", async () => {
  localStorage.setItem("reviewer-name", "Ada");
  const asked = serveVisit(visitScene(), "comment");
  render(<ReviewPage token="t" />);
  await screen.findByTestId("review-visit");
  const target = () => (screen.getByLabelText("Journey stop to comment on") as HTMLSelectElement).value;
  const write = (value: string) => fireEvent.change(screen.getByLabelText("Comment on journey stop"), { target: { value } });
  write("About arrival");
  // The next two cues move the view, not the comment.
  fireEvent.click(visitButton("Next cue caption"));
  fireEvent.click(visitButton("Next cue caption"));
  expect([atStop(), target()]).toEqual(["s-reveal", "s-arrival"]);
  fireEvent.click(visitButton("Comment on stop"));
  await waitFor(() => expect(asked.mock.calls.some(([, init]) => init?.method === "POST")).toBe(true));
  expect(JSON.parse(String(asked.mock.calls.find(([, init]) => init?.method === "POST")![1]!.body))).toMatchObject({ body: "About arrival", stopId: "s-arrival" });
  // Once sent, the form follows the visit again; a stop the reviewer chooses still moves unsent text.
  await waitFor(() => expect(target()).toBe("s-reveal"));
  write("About reveal");
  fireEvent.click(visitButton("Previous cue caption"));
  expect([atStop(), target()]).toEqual(["s-archive", "s-reveal"]);
  fireEvent.click(screen.getByRole("button", { name: /^1\. Arrival/ }));
  expect(target()).toBe("s-arrival");
});
