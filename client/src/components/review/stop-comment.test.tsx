// #138: reviewers comment on journey stops; threads show the stop as numbered
// in their own take and where it is in the latest take. Synthetic plan only.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import ReviewPage from "@/pages/review";
import { queryClient } from "@/lib/queryClient";
import { ReviewSummary } from "./review-summary";
import type { Scene } from "@shared/scene";
import { savedPreset } from "../../../../tests/fixtures/experience/saved-preset";

const bounds = { width: 24, depth: 18, height: 12 };
const scene: Scene = {
  id: "scene", projectId: "project", title: "Synthetic hall", discipline: "stage", revision: 3,
  settings: { "lens-experience": savedPreset({ bounds }) }, bounds, objects: [],
};
const respond = (status: number, body: unknown) =>
  Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));
class FakeSocket {
  static OPEN = 1;
  readyState = 0;
  send() {}
  close() {}
}
beforeEach(() => {
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal("matchMedia", () => ({ addEventListener() {}, removeEventListener() {} }));
  localStorage.setItem("reviewer-name", "Ada");
});
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
Element.prototype.scrollIntoView ??= () => {};
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
  queryClient.clear();
});

const carry = (over: Record<string, unknown>) => ({
  id: "stop-immersive", routeId: "route-journey", routeName: "Visitor journey", number: 2,
  zoneId: "zone-immersive-exit", zoneName: "Immersive room / Exit", latestNumber: 2, removed: false, moved: false, ...over,
});
const thread = (id: string, n: number, stop: unknown) => ({
  id, objectId: null, anchor: null, pinNumber: n, authorName: "Director", body: `Note ${n}`, stopId: (stop as any)?.id ?? null, stop,
  resolvedAt: null, createdAt: "2026-12-04T10:00:00Z", outOfDate: false, replies: [],
});
function serve(threads: unknown[], posted: unknown[] = []) {
  vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      posted.push(JSON.parse(String(init.body)));
      return respond(201, { threads });
    }
    if (url.endsWith("/comments")) return respond(200, { threads, decisions: [] });
    return respond(200, { link: { access: "comment", takeName: "Take 4", takeDate: "2026-12-04T10:00:00Z", sceneName: "Synthetic hall" }, scene, viewpoints: [], ar: {} });
  }));
}

it("lets a reviewer choose a journey stop by keyboard and posts its stable id", async () => {
  const posted: any[] = [];
  serve([], posted);
  render(<ReviewPage token="t" />);
  const select = (await screen.findByRole("combobox", { name: "Journey stop to comment on" })) as HTMLSelectElement;
  expect(Array.from(select.options).map((o) => o.textContent)).toEqual([
    "Stop 1 · Entry", "Stop 2 · Immersive room / Exit", "Stop 3 · Entry",
  ]);
  fireEvent.change(select, { target: { value: "stop-return" } });
  fireEvent.change(screen.getByRole("textbox", { name: "Comment on journey stop" }), { target: { value: "Exit sign" } });
  fireEvent.click(screen.getByRole("button", { name: "Comment on stop" }));
  await waitFor(() => expect(posted).toHaveLength(1));
  expect(posted[0]).toEqual({ authorName: "Ada", body: "Exit sign", stopId: "stop-return" });
  expect(posted[0].objectId).toBeUndefined();
});

it("labels stop threads with their own number and the latest take's", async () => {
  serve([
    thread("a", 1, carry({ latestNumber: 3, moved: true })),
    thread("b", 2, carry({ id: "stop-return", number: 3, zoneId: "zone-entry", zoneName: "Entry", latestNumber: null, removed: true })),
    thread("c", 3, carry({ id: "stop-arrival", number: 1, zoneName: "Entry", latestNumber: 1 })),
  ]);
  render(<ReviewPage token="t" />);
  await screen.findByText("Note 1");
  const labels = screen.getAllByTestId("stop-label").map((l) => l.textContent);
  expect(labels).toEqual([
    "Stop 2 · Immersive room / Exitnow stop 3",
    "Stop 3 · Entryremoved in latest take",
    "Stop 1 · Entry",
  ]);
});

it("marks the owner's reply on the review page, and no reviewer who typed Owner (#1090)", async () => {
  serve([{ ...thread("a", 1, null), authorName: "Owner", replies: [
    { id: "r1", authorName: "Owner", byOwner: true, body: "From the account" }, { id: "r2", authorName: "Owner", body: "From a link" },
  ] }] as Parameters<typeof serve>[0]);
  render(<ReviewPage token="t" />);
  expect((await screen.findByText("From the account")).textContent).toBe("Owner From the account");
  expect(screen.getByText("From a link").textContent).toBe("Owner: From a link");
});

it("offers no stop chooser when the take has no journey plan", async () => {
  vi.stubGlobal("fetch", vi.fn((url: string) => respond(200, url.endsWith("/comments")
    ? { threads: [], decisions: [] }
    : { link: { access: "comment", takeName: "Take 4", takeDate: "2026-12-04", sceneName: "Synthetic hall" }, scene: { ...scene, settings: {} }, viewpoints: [], ar: {} })));
  render(<ReviewPage token="t" />);
  await screen.findByRole("heading", { name: "Comments · 0 open" });
  expect(screen.queryByRole("combobox", { name: "Journey stop to comment on" })).toBeNull();
});

it("shows the owner where each stop comment sits in the latest take", async () => {
  vi.stubGlobal("fetch", vi.fn(() => respond(200, {
    decisions: [],
    threads: [
      { ...thread("a", 1, carry({ latestNumber: 3, moved: true })), takeName: "Take 1" },
      { ...thread("b", 2, carry({ id: "stop-return", number: 3, zoneName: "Entry", latestNumber: null, removed: true })), takeName: "Take 1" },
    ],
  })));
  render(<QueryClientProvider client={queryClient}><ReviewSummary sceneId="s1" /></QueryClientProvider>);
  await waitFor(() => expect(screen.getAllByTestId("review-thread")).toHaveLength(2));
  const [a, b] = screen.getAllByTestId("review-thread").map((r) => r.textContent);
  expect(a).toContain("Pin 1 · Stop 2 · Immersive room / Exit · now stop 3 · ");
  expect(b).toContain("Pin 2 · Stop 3 · Entry · removed in latest take · ");
  expect(b).toContain("Take 1");
});

it("keeps a refused comment on its own stop when the walkthrough selection moves (#138)", async () => {
  const { reviewStops } = await import("@shared/review-stops");
  const { StopComment } = await import("./stop-comment");
  const stops = reviewStops(scene);
  const onPost = vi.fn<(stopId: string, body: string, key: string) => Promise<void>>()
    .mockRejectedValueOnce(new Error("Synthetic refusal"))
    .mockResolvedValueOnce(undefined);
  const view = (selectedId: string) => <StopComment stops={stops} disabled={false} onPost={onPost} selectedId={selectedId} />;
  const { rerender } = render(view("stop-immersive"));
  fireEvent.change(screen.getByLabelText("Comment on journey stop"), { target: { value: "Written for stop two" } });
  fireEvent.click(screen.getByRole("button", { name: "Comment on stop" }));
  await screen.findByRole("button", { name: "Retry" });
  expect(onPost).toHaveBeenLastCalledWith("stop-immersive", "Written for stop two", expect.any(String));
  // The walkthrough moves to stop three; the unsent comment stays on stop two.
  rerender(view("stop-return"));
  expect((screen.getByLabelText("Journey stop to comment on") as HTMLSelectElement).value).toBe("stop-immersive");
  expect(screen.getByRole("status").textContent).toBe("Not posted · Retry posts to Stop 2 · Immersive room / Exit");
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(onPost).toHaveBeenLastCalledWith("stop-immersive", "Written for stop two", onPost.mock.calls[0][2]));
  // Once sent, the form follows the walkthrough again.
  await waitFor(() => expect((screen.getByLabelText("Journey stop to comment on") as HTMLSelectElement).value).toBe("stop-return"));
});

it("keeps one Idempotency-Key across Retry and mints a new one for an edit, a retarget or a new comment (#138)", async () => {
  const { reviewStops } = await import("@shared/review-stops");
  const { StopComment } = await import("./stop-comment");
  const stops = reviewStops(scene);
  const onPost = vi.fn<(stopId: string, body: string, key: string) => Promise<void>>().mockRejectedValue(new Error("Synthetic refusal"));
  render(<StopComment stops={stops} disabled={false} onPost={onPost} />);
  const text = screen.getByLabelText("Comment on journey stop");
  const send = async () => {
    fireEvent.click(screen.getByRole("button", { name: /^(Comment on stop|Retry)$/ }));
    await screen.findByRole("button", { name: "Retry" });
    return onPost.mock.calls.at(-1)![2];
  };
  fireEvent.change(text, { target: { value: "Too dark" } });
  const first = await send();
  expect(await send()).toBe(first); // unchanged Retry
  fireEvent.change(text, { target: { value: "Too dark here" } });
  const edited = await send();
  expect(edited).not.toBe(first); // an edit is a new submission
  fireEvent.change(screen.getByLabelText("Journey stop to comment on"), { target: { value: "stop-return" } });
  const moved = await send();
  expect(moved).not.toBe(edited); // so is an explicit retarget
  // Acknowledged: the same words again are a deliberate second comment.
  onPost.mockResolvedValueOnce(undefined);
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await screen.findByRole("button", { name: "Comment on stop" });
  expect(onPost.mock.calls.at(-1)![2]).toBe(moved);
  fireEvent.change(text, { target: { value: "Too dark here" } });
  expect(await send()).not.toBe(moved);
  // Clearing the text releases the key too.
  const before = onPost.mock.calls.at(-1)![2];
  fireEvent.change(text, { target: { value: "" } });
  fireEvent.change(text, { target: { value: "Too dark here" } });
  expect(await send()).not.toBe(before);
});

it("mints a new Idempotency-Key when the author changes before Retry (#138)", async () => {
  const { reviewStops } = await import("@shared/review-stops");
  const { StopComment } = await import("./stop-comment");
  const stops = reviewStops(scene);
  const onPost = vi.fn<(stopId: string, body: string, key: string) => Promise<void>>().mockRejectedValue(new Error("Synthetic refusal"));
  const view = (author: string) => <StopComment stops={stops} disabled={false} onPost={onPost} author={author} />;
  const { rerender } = render(view("Designer"));
  fireEvent.change(screen.getByLabelText("Comment on journey stop"), { target: { value: "Too dark" } });
  const send = async () => {
    fireEvent.click(screen.getByRole("button", { name: /^(Comment on stop|Retry)$/ }));
    await screen.findByRole("button", { name: "Retry" });
    return onPost.mock.calls.at(-1)![2];
  };
  const first = await send();
  expect(await send()).toBe(first);
  // The Worker compares the author on a replay, so a renamed Retry is a new submission.
  rerender(view("Designer B"));
  expect(await send()).not.toBe(first);
});

it("keeps one status region mounted from idle through posting and refusal, so the first update is announced (#147 R4)", async () => {
  const { reviewStops } = await import("@shared/review-stops");
  const { StopComment } = await import("./stop-comment");
  const stops = reviewStops(scene);
  let refuse!: (e: Error) => void;
  const onPost = vi.fn(() => new Promise<void>((_, reject) => { refuse = reject; }));
  render(<StopComment stops={stops} disabled={false} onPost={onPost} selectedId="stop-immersive" />);
  const status = screen.getByRole("status");
  expect(status.textContent).toBe("");
  fireEvent.change(screen.getByLabelText("Comment on journey stop"), { target: { value: "Synthetic note" } });
  fireEvent.click(screen.getByRole("button", { name: "Comment on stop" }));
  await waitFor(() => expect(status.textContent).toBe("Posting to Stop 2 · Immersive room / Exit"));
  expect(screen.getByRole("status")).toBe(status);
  refuse(new Error("Synthetic refusal"));
  await screen.findByRole("button", { name: "Retry" });
  expect(screen.getByRole("status")).toBe(status);
  expect(status.textContent).toBe("Not posted · Retry posts to Stop 2 · Immersive room / Exit");
  fireEvent.change(screen.getByLabelText("Comment on journey stop"), { target: { value: "" } });
  expect(screen.getByRole("status")).toBe(status);
  expect(status.textContent).toBe("");
});
