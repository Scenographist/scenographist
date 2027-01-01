// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { queryClient } from "@/lib/queryClient";
import { ReviewSummary } from "./review-summary";

const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const thread = (extra: object = {}) => ({
  id: "c1", linkId: "l1", pinNumber: 1, objectId: "a", anchor: null, authorName: "Ada", byOwner: false, body: "Too high",
  resolvedAt: null as string | null, createdAt: "2026-12-02T09:00:00Z", outOfDate: false, takeName: "Take 1", replies: [] as object[], ...extra,
});
let threads: ReturnType<typeof thread>[], sent: { url: string; key: string | null; body: any }[], refuse: number;
beforeEach(() => {
  threads = [thread()]; sent = []; refuse = 0;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method !== "POST") return answer(200, { decisions: [], threads });
    sent.push({ url, key: new Headers(init.headers).get("Idempotency-Key"), body: init.body ? JSON.parse(String(init.body)) : null });
    if (refuse) return answer(refuse, { error: "Synthetic refusal" });
    if (url.endsWith("/replies")) threads = [thread({ replies: [{ id: "r1", authorName: "Owner", byOwner: true, body: sent.at(-1)!.body.body }] })];
    if (url.endsWith("/resolve")) threads = [thread({ resolvedAt: "2026-12-02T10:00:00Z" })];
    if (url.endsWith("/reopen")) threads = [thread()];
    return answer(200, { threads });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); queryClient.clear(); });
const open = async () => {
  render(<QueryClientProvider client={queryClient}><ReviewSummary sceneId="s1" /></QueryClientProvider>);
  return screen.findByRole("textbox", { name: "Reply to pin 1" }) as Promise<HTMLTextAreaElement>;
};

it("the owner replies as themselves, and sees the reply", async () => {
  fireEvent.change(await open(), { target: { value: " Lowered it " } });
  fireEvent.click(screen.getByRole("button", { name: "Reply" }));
  await waitFor(() => expect(screen.getByTestId("review-thread").textContent).toContain("You: Lowered it"));
  expect(sent).toMatchObject([{ url: "/api/scenes/s1/review/threads/c1/replies", body: { body: "Lowered it" } }]);
  expect((screen.getByRole("textbox", { name: "Reply to pin 1" }) as HTMLTextAreaElement).value).toBe("");
});

it("keeps the text and the key when a reply is not confirmed", async () => {
  refuse = 503;
  const field = await open();
  fireEvent.change(field, { target: { value: "Lowered it" } });
  fireEvent.click(screen.getByRole("button", { name: "Reply" }));
  expect((await screen.findByRole("alert")).textContent).toBe("Reply not confirmed. Your text is kept. Synthetic refusal");
  expect(field.value).toBe("Lowered it");
  refuse = 0;
  fireEvent.click(screen.getByRole("button", { name: "Reply" }));
  await waitFor(() => expect(sent).toHaveLength(2));
  expect(sent[0].key).toBeTruthy();
  expect(sent[1].key).toBe(sent[0].key);
});

it("resolves a thread, then finds and reopens it", async () => {
  await open();
  fireEvent.click(screen.getByRole("button", { name: "Resolve pin 1" }));
  await waitFor(() => expect(screen.getByTestId("review-pin-counts").textContent).toBe("0 open · 0 out of date · 1 resolved"));
  expect(screen.queryByTestId("review-thread")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Show resolved" }));
  fireEvent.click(within(screen.getByTestId("review-thread")).getByRole("button", { name: "Reopen pin 1" }));
  await waitFor(() => expect(screen.getByTestId("review-pin-counts").textContent).toBe("1 open · 0 out of date"));
  expect(sent.map((s) => s.url.split("/").at(-1))).toEqual(["resolve", "reopen"]);
});
