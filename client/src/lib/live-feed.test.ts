import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { connectLiveFeed, LIVE_CHECK_MS, liveFeed, pollEvery } from "./live-feed";

class Socket {
  static all: Socket[] = [];
  readyState = 1; sent: string[] = [];
  onmessage?: (e: { data: string }) => void; onclose?: (e: { code: number }) => void; onerror?: () => void;
  constructor(readonly url: string) { Socket.all.push(this); }
  send(data: string) { this.sent.push(data); }
  close() { this.readyState = 3; }
  say(message: object | string) { this.onmessage?.({ data: typeof message === "string" ? message : JSON.stringify(message) }); }
}
let stop: () => void, client: QueryClient, reads: string[];
const latest = () => Socket.all.at(-1)!;
const settle = () => vi.advanceTimersByTimeAsync(300);
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", Socket);
  Socket.all = []; reads = [];
  client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  for (const queryKey of [["/api/jobs/tree?status=running"], ["/api/chats", "c", "messages"], ["/api/exports", "p"], ["/api/exports", "p", "readiness"], ["/api/projects"], ["/api/breakdowns/price?references=0"]]) {
    client.setQueryData(queryKey, 1);
    new QueryObserver(client, { queryKey, queryFn: async () => { reads.push(queryKey.join(" ")); return 2; } }).subscribe(() => undefined);
  }
  stop = connectLiveFeed(client);
});
afterEach(() => { stop(); client.clear(); vi.useRealTimers(); vi.unstubAllGlobals(); });

it("polls until it is connected, reads once on connecting, then only what a change shows", async () => {
  expect(pollEvery(3000)).toBe(3000);
  latest().say({ type: "hello", seq: 4, ago: 0 });
  await settle();
  expect(pollEvery(3000)).toBe(LIVE_CHECK_MS);
  expect(reads.sort()).toEqual(["/api/chats c messages", "/api/exports p", "/api/jobs/tree?status=running"]);
  reads = [];
  for (const seq of [5, 6, 7]) latest().say({ type: "change", seq, topic: "job", id: "j", status: "running" });
  await settle();
  expect(reads.sort()).toEqual(["/api/chats c messages", "/api/jobs/tree?status=running"]);
  reads = [];
  latest().say({ type: "change", seq: 6, topic: "export", id: "old", status: "running" });
  latest().say("not json");
  await settle();
  expect(reads).toEqual([]);
});

it("reads nothing again on connecting unless something changed after the page was read", async () => {
  await vi.advanceTimersByTimeAsync(60_000);
  latest().say({ type: "hello", seq: 4, ago: 90_000 });
  await settle();
  expect(liveFeed.connected()).toBe(true);
  expect(reads).toEqual([]);
  stop(); stop = connectLiveFeed(client);
  latest().say({ type: "hello", seq: 0, ago: null });
  await settle();
  expect(reads).toEqual([]);
  // Changed 30 s ago, read 60 s ago.
  stop(); stop = connectLiveFeed(client);
  latest().say({ type: "hello", seq: 5, ago: 30_000 });
  await settle();
  expect(reads).toHaveLength(3);
});

it("polls again when the connection drops, and asks for what it missed", async () => {
  latest().say({ type: "hello", seq: 4, ago: 0 });
  latest().say({ type: "change", seq: 5, topic: "job", id: "j", status: "running" });
  await settle();
  reads = [];
  latest().onclose?.({ code: 1006 });
  expect(liveFeed.connected()).toBe(false);
  expect(pollEvery(3000)).toBe(3000);
  await vi.advanceTimersByTimeAsync(1500);
  expect(Socket.all).toHaveLength(2);
  expect(latest().url).toMatch(/\/api\/feed\?after=5$/);
  latest().say({ type: "hello", seq: 5, ago: 0 });
  await settle();
  expect(liveFeed.connected()).toBe(true);
  expect(reads).toEqual([]);
  latest().say({ type: "reset", seq: 900 });
  await settle();
  expect(reads).toHaveLength(3);
});

it("notices a connection that died without a word", async () => {
  latest().say({ type: "hello", seq: 0, ago: null });
  await vi.advanceTimersByTimeAsync(25_000);
  expect(latest().sent).toEqual(["ping"]);
  latest().say("pong");
  await vi.advanceTimersByTimeAsync(20_000);
  expect(liveFeed.connected()).toBe(true);
  await vi.advanceTimersByTimeAsync(15_100);
  expect(liveFeed.connected()).toBe(false);
  await vi.advanceTimersByTimeAsync(1500);
  expect(Socket.all).toHaveLength(2);
});

it("waits longer after each failure, and stops for a signed-out page", async () => {
  for (const wait of [1500, 3000, 6000]) {
    const count = Socket.all.length;
    latest().onclose?.({ code: 1006 });
    await vi.advanceTimersByTimeAsync(wait - 1);
    expect(Socket.all).toHaveLength(count);
    await vi.advanceTimersByTimeAsync(1);
    expect(Socket.all).toHaveLength(count + 1);
  }
  const count = Socket.all.length;
  latest().onclose?.({ code: 4401 });
  await vi.advanceTimersByTimeAsync(120_000);
  expect(Socket.all).toHaveLength(count);
});

it("leaves nothing running once stopped", async () => {
  latest().say({ type: "hello", seq: 1, ago: 0 });
  stop();
  expect(liveFeed.connected()).toBe(false);
  latest().onclose?.({ code: 1000 });
  await vi.advanceTimersByTimeAsync(120_000);
  expect(Socket.all).toHaveLength(1);
});
