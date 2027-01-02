// @vitest-environment jsdom
// Studio's review wiring (#1091, #1094) on the real page, with a stand-in for WebGL and synthetic data only.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import App from "@/App";
import "@/pages/studio";
import { queryClient } from "@/lib/queryClient";
import { PLAYBACK_SETTINGS_KEY } from "@shared/playback/score";
import { seconds } from "@shared/playback/ticks";
import { threeRoomScene, threeRoomScore } from "../../../tests/fixtures/playback/three-room";

vi.mock("@/components/studio/viewport", async (original) => ({ ...(await original<object>()), Viewport: () => null }));
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
Element.prototype.scrollIntoView ??= () => {};
class Socket {
  static last: Socket;
  onopen?: () => void; onmessage?: (event: { data: string }) => void; onclose?: () => void; onerror?: () => void;
  // The account's live feed opens one too: keep the scene's.
  constructor(url: string) { if (/\/live$/.test(url)) Socket.last = this; }
  close() {}
}
const score = threeRoomScore(), base = threeRoomScene();
const scene = { ...base, id: "s1", settings: { ...base.settings, [PLAYBACK_SETTINGS_KEY]: score } };
const take = { id: "t1", sceneId: "s1", number: 1, name: "Take 1", summary: "", sceneRevision: 1, parentTakeId: null, thumbnailKey: null, thumbnailUrl: null, author: "You", createdAt: "2026-12-02T09:00:00Z", current: true, approved: false };
let proposals: object[], threads: object[];
beforeEach(() => {
  proposals = []; threads = [];
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false }));
  vi.stubGlobal("WebSocket", Socket);
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname } = new URL(String(input), "http://studio.test");
    if (pathname === "/api/auth/user") return Response.json({ id: "u1", email: "u@example.test" });
    if (pathname === "/api/scenes/s1") return Response.json(scene);
    if (pathname === "/api/scenes/s1/takes") return Response.json({ takes: [take], settings: {} });
    if (pathname === "/api/takes/t1") return Response.json({ ...take, snapshot: scene });
    if (pathname === "/api/scenes/s1/review") return Response.json({ decisions: [], threads });
    if (pathname === "/api/live-links/proposals") return Response.json({ proposals });
    if (pathname === "/api/scenes/s1/dress/jobs") return Response.json({ jobs: [] });
    if (init?.method === "POST" || pathname === "/api/dress/options") return Response.json({ error: "Not in this test" }, { status: 503 });
    return Response.json([]);
  }));
  window.localStorage.clear();
});
afterEach(() => { cleanup(); queryClient.clear(); vi.unstubAllGlobals(); window.history.replaceState(null, "", "/"); });
const open = (path: string) => { window.history.replaceState(null, "", path); render(<App />); };
const say = (event: object) => act(() => Socket.last.onmessage?.({ data: JSON.stringify(event) }));
const thread = { id: "c1", linkId: null, pinNumber: null, authorName: "Owner", byOwner: true, body: "Too early", resolvedAt: null, createdAt: "2026-12-02T09:00:00Z", outOfDate: false, takeName: "Take 1", replies: [] };

it("shows a proposal in the open Studio as soon as it is made", async () => {
  open("/studio/s1");
  await waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).startsWith("/api/live-links/proposals"))).toBe(true));
  expect(screen.queryByTestId("mcp-proposals")).toBeNull();
  proposals = [{ id: "p1", sceneId: "s1", clientKind: "blender", credits: 20, rows: [{ index: 0, tool: "regenerate", objectName: "Deck", summary: "regenerate Deck, 20 credits", credits: 20, free: false, provider: "meshy" }], createdAt: "2026-12-02T09:00:00Z" }];
  say({ type: "proposal" });
  expect((await screen.findByTestId("button-approve-p1")).textContent).toBe("Approve · 20 credits");
});

it("shows a reviewer's comment without a reload, and opens a playback comment at its time", async () => {
  open("/studio/s1?review=1");
  await screen.findByText("No decisions or comments yet.");
  threads = [{ ...thread, playback: { takeId: "t1", sceneRevision: 1, cueId: score.cues[0].id, tick: seconds(2), frameRate: score.frameRate } },
    { ...thread, id: "c2", linkId: "l1", pinNumber: 1, authorName: "Ada", byOwner: false, body: "Lower the truss" }];
  say({ type: "review", change: "comments" });
  await screen.findByText(/Lower the truss/);
  fireEvent.click(screen.getByRole("button", { name: /^Open at 00:00:02/ }));
  const dock = await screen.findByRole("region", { name: "Rehearsal dock contents" });
  await waitFor(() => expect(within(dock).getByTestId("rehearsal-playhead").textContent).toContain("00:00:02"));
  expect(screen.queryByTestId("review-summary")).toBeNull();
});
