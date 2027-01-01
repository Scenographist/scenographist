// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { PLAYBACK_SETTINGS_KEY } from "@shared/playback/score";
import { seconds } from "@shared/playback/ticks";
import { queryClient } from "@/lib/queryClient";
import { threeRoomScene, threeRoomScore } from "../../../../tests/fixtures/playback/three-room";
import { ReviewSummary } from "./review-summary";
import { RehearsalReview, useFieldComment } from "./take-comment";

const score = threeRoomScore(), base = threeRoomScene();
const scene = { ...base, settings: { ...base.settings, [PLAYBACK_SETTINGS_KEY]: score } };
const takes = [2, 3, 1].map((number) => ({ id: `t${number}`, number, name: `Take ${number}` }));
let sent: { url: string; key: string | null; body: any }[], refuse: { status: number; error: string } | null, saved: typeof takes, threads: object[];
beforeEach(() => {
  sent = []; refuse = null; saved = takes; threads = [];
  const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      sent.push({ url, key: new Headers(init.headers).get("Idempotency-Key"), body: JSON.parse(String(init.body)) });
      return refuse ? answer(refuse.status, { error: refuse.error }) : answer(201, { id: "c", threads: [] });
    }
    if (url.endsWith("/takes")) return answer(200, { takes: saved, settings: {} });
    if (url.endsWith("/review")) return answer(200, { decisions: [], threads });
    return answer(200, { ...takes[1], snapshot: scene });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); queryClient.clear(); sessionStorage.clear(); });
const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;

it("posts a Field note on the latest saved take, with one key for a retry of the same words", async () => {
  const { result } = renderHook(() => useFieldComment("s1"), { wrapper });
  refuse = { status: 503, error: "Synthetic refusal" };
  await expect(result.current("lamp", "Move west")).rejects.toThrow("Synthetic refusal");
  refuse = null;
  expect(await result.current("lamp", "Move west")).toBe("Posted on Take 3. Only you see it.");
  await result.current("lamp", "Move west");
  expect(sent[0]).toMatchObject({ url: "/api/takes/t3/review/comments", body: { body: "Move west", objectId: "lamp", anchor: { x: 0, y: 0, z: 0 } } });
  expect(sent[1].key).toBe(sent[0].key);
  expect(sent[2].key).not.toBe(sent[0].key);
});

it("asks for a take when none is saved, or when the object is newer than the latest one", async () => {
  const { result } = renderHook(() => useFieldComment("s1"), { wrapper });
  refuse = { status: 400, error: "objectId: no such object in this take" };
  await expect(result.current("lamp", "Move west")).rejects.toThrow("This object is not in Take 3. Save a take, then post again.");
  saved = [];
  await expect(result.current("lamp", "Move west")).rejects.toThrow("Save a take first.");
});

it("opens a playback comment at its exact time, and pins another there", async () => {
  const cue = score.cues[0], at = { takeId: "t3", sceneRevision: 1, cueId: cue.id, tick: seconds(2), frameRate: score.frameRate };
  render(<RehearsalReview scene={scene} openAt={at} />, { wrapper });
  expect((await screen.findByTestId("rehearsal-playhead")).textContent).toContain("00:00:02");
  const pin = screen.getByRole("button", { name: "Pin review comment here" });
  fireEvent.click(pin);
  expect((await screen.findByText("Write your comment first.")).getAttribute("role")).toBe("alert");
  fireEvent.change(screen.getByRole("textbox", { name: /Comment on this take/ }), { target: { value: "Too early" } });
  fireEvent.click(pin);
  await waitFor(() => expect(sent).toMatchObject([{ url: "/api/takes/t3/review/comments", body: { body: "Too early", playback: { cueId: cue.id, tick: seconds(2) } } }]));
  await screen.findByText(/^Comment pinned at/);
});

it("says a comment without a link is the owner's only, and offers its time", async () => {
  const playback = { takeId: "t3", sceneRevision: 1, cueId: "c", tick: seconds(2), frameRate: score.frameRate };
  const t = { id: "a", pinNumber: null, authorName: "Owner", byOwner: true, body: "Too early", resolvedAt: null, createdAt: "2026-12-02T09:00:00Z", outOfDate: false, takeName: "Take 3", replies: [] };
  threads = [{ ...t, linkId: null, playback }, { ...t, id: "b", linkId: "l1", authorName: "Ada", byOwner: false, pinNumber: 1 }];
  const open = vi.fn();
  render(<ReviewSummary sceneId="s1" onOpenPlayback={open} />, { wrapper });
  const [mine, theirs] = await screen.findAllByTestId("review-thread");
  expect(mine.textContent).toContain("Only you see this");
  expect(theirs.textContent).not.toContain("Only you see this");
  fireEvent.click(screen.getByRole("button", { name: /^Open at 00:00:02/ }));
  expect(open).toHaveBeenCalledWith(playback);
});
