import type { QueryClient } from "@tanstack/react-query";
import type { FeedMessage, FeedTopic } from "@shared/live-feed";

/**
 * The signed-in account's live channel (#1144). While it is connected, a change
 * makes the pages that show it read again. While it is not, they poll as before.
 */
/** A page that is live still looks now and then, in case a message was lost. */
export const LIVE_CHECK_MS = 60_000;
const PING_MS = 25_000, PONG_MS = 10_000, GATHER_MS = 200;
/** Longest a read is taken to have been on its way when the page got it. */
const READ_MS = 5_000;
const SIGNED_OUT = 4401;

const shows: Record<FeedTopic, (path: string, key: readonly unknown[]) => boolean> = {
  job: (path, key) => path.startsWith("/api/jobs/") || path === "/api/generate/jobs" || (path === "/api/chats" && key[2] === "messages"),
  breakdown: (path) => path.startsWith("/api/breakdowns") && !path.startsWith("/api/breakdowns/price"),
  // The package's own state. Its receipts and readiness are read when asked for.
  export: (path, key) => path === "/api/exports" && key.length === 2,
};

let live = false;
const listeners = new Set<() => void>();
export const liveFeed = {
  subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  connected: () => live,
};
/** How often a page asks: seldom while live, `ms` otherwise. */
export const pollEvery = (ms: number) => (live ? Math.max(ms, LIVE_CHECK_MS) : ms);
function setLive(next: boolean) {
  if (live === next) return;
  live = next;
  for (const listener of Array.from(listeners)) listener();
}

/** Connects, and reconnects from the last number seen. Returns the stop function. */
export function connectLiveFeed(client: QueryClient): () => void {
  let closed = false, retries = 0, seen: number | null = null, socket: WebSocket | undefined;
  let again: ReturnType<typeof setTimeout> | undefined, gather: ReturnType<typeof setTimeout> | undefined;
  let ping: ReturnType<typeof setInterval> | undefined, pong: ReturnType<typeof setTimeout> | undefined;
  const changed = new Set<FeedTopic>();
  const read = () => {
    gather = undefined;
    const topics = Array.from(changed);
    changed.clear();
    void client.invalidateQueries({
      predicate: ({ queryKey }) => typeof queryKey[0] === "string" && topics.some((t) => shows[t](queryKey[0] as string, queryKey)),
    });
  };
  // Several changes at once are one read.
  const mark = (...topics: FeedTopic[]) => {
    for (const t of topics) changed.add(t);
    gather ??= setTimeout(read, GATHER_MS);
  };
  const everything = () => mark("job", "breakdown", "export");
  /** Only pages read before the last change: a page that just opened is not read twice. */
  const olderThan = (ago: number) => {
    const now = Date.now(), changedAt = now - ago + READ_MS;
    void client.invalidateQueries({
      predicate: ({ queryKey, state }) => typeof queryKey[0] === "string"
        && Object.values(shows).some((shown) => shown(queryKey[0] as string, queryKey))
        && (state.fetchStatus === "fetching" ? now : state.dataUpdatedAt) < changedAt,
    });
  };
  const connect = () => {
    const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/feed${seen === null ? "" : `?after=${seen}`}`);
    socket = ws;
    let over = false;
    const down = (code?: number) => {
      if (over) return;
      over = true;
      clearInterval(ping);
      clearTimeout(pong);
      if (closed) return;
      setLive(false);
      if (code === SIGNED_OUT) { void client.invalidateQueries({ queryKey: ["/api/auth/user"] }); return; }
      again = setTimeout(connect, Math.min(1500 * 2 ** retries++, 60_000));
    };
    ws.onmessage = (e) => {
      if (over || closed) return;
      if (e.data === "pong") { clearTimeout(pong); return; }
      let message: FeedMessage;
      try { message = JSON.parse(String(e.data)) as FeedMessage; } catch { return; }
      if (message.type === "change") {
        // Seen already: a replay cannot bring an old state back.
        if (seen !== null && message.seq <= seen) return;
        seen = message.seq;
        mark(message.topic);
        return;
      }
      retries = 0;
      if (message.type === "reset") { seen = message.seq; everything(); }
      else if (seen === null) { seen = message.seq; if (message.ago !== null) olderThan(message.ago); }
      setLive(true);
    };
    ws.onclose = (e) => down(e?.code);
    ws.onerror = () => ws.close();
    // A connection that died without a word must not keep the pages from polling.
    ping = setInterval(() => {
      if (ws.readyState !== 1) return;
      ws.send("ping");
      clearTimeout(pong);
      pong = setTimeout(() => { down(); ws.close(); }, PONG_MS);
    }, PING_MS);
  };
  connect();
  return () => {
    closed = true;
    clearTimeout(again);
    clearTimeout(gather);
    clearInterval(ping);
    clearTimeout(pong);
    socket?.close();
    setLive(false);
  };
}
