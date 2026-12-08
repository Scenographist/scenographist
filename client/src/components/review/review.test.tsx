import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import ReviewPage from "@/pages/review";
import type { Scene } from "@shared/scene";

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
  onmessage?: (e: unknown) => void;
  onclose?: (e: { code: number; reason?: string }) => void;
  send() {}
  close() {}
}
beforeEach(() => {
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal("matchMedia", () => ({ addEventListener() {}, removeEventListener() {} }));
});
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
