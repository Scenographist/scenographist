import { DurableObject } from "cloudflare:workers";
import type { Env } from "../env";
import type { FeedChange, FeedMessage } from "../../shared/live-feed";

/**
 * One account's live channel (#1144), named by user id. It tells the account's
 * open pages that a job, run or export changed. Sockets hibernate. Changes are
 * numbered and kept for a short time, so a page that reconnects gets what it
 * missed. Never the record itself: D1 stays the only truth.
 */
export const KEPT = 200;
const KEPT_MS = 60 * 60_000;
export const MAX_SOCKETS = 20;
interface Attached { userId: string; sessionId: string; sent: number }

export class UserFeed extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Answered without waking the object. A page that hears nothing back reconnects.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }
  private get sql() {
    this.ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS changes (seq INTEGER PRIMARY KEY, at INTEGER NOT NULL, body TEXT NOT NULL)");
    // A table, not key-value storage, so that a database export is readable.
    this.ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS last (id INTEGER PRIMARY KEY CHECK (id = 1), seq INTEGER NOT NULL, at INTEGER NOT NULL)");
    return this.ctx.storage.sql;
  }
  /** Outlives the changes, so a number is never used twice. */
  private get last() { return this.sql.exec<{ seq: number; at: number }>("SELECT seq, at FROM last").toArray()[0]; }
  private get seq(): number { return this.last?.seq ?? 0; }

  async publish(change: FeedChange): Promise<void> {
    const seq = this.seq + 1, now = Date.now();
    this.sql.exec("INSERT INTO changes VALUES (?, ?, ?)", seq, now, JSON.stringify(change));
    this.sql.exec("INSERT INTO last VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET seq = excluded.seq, at = excluded.at", seq, now);
    this.sql.exec("DELETE FROM changes WHERE seq <= ?", seq - KEPT);
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(now + KEPT_MS);
    await this.closeEndedSessions();
    // From what each page was last sent, so two changes at once still arrive in order.
    for (const ws of this.ctx.getWebSockets()) this.flush(ws);
  }

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return new Response(null, { status: 426 });
    const userId = request.headers.get("X-User-Id"), sessionId = request.headers.get("X-Session-Id");
    if (!userId || !sessionId) return new Response(null, { status: 401 });
    const open = this.ctx.getWebSockets().filter((ws) => ws.readyState === WebSocket.OPEN);
    if (open.length >= MAX_SOCKETS) return Response.json({ error: "Too many open pages" }, { status: 503 });
    const after = new URL(request.url).searchParams.get("after");
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1]);
    const last = this.last, seq = last?.seq ?? 0;
    // A number this object never gave means that its record was lost.
    const known = after !== null && /^\d{1,15}$/.test(after) && Number(after) <= seq;
    pair[1].serializeAttachment({ userId, sessionId, sent: known ? Number(after) : seq } satisfies Attached);
    this.send(pair[1], after !== null && !known ? { type: "reset", seq } : { type: "hello", seq, ago: last ? Math.max(0, Date.now() - last.at) : null });
    this.flush(pair[1]);
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  private flush(ws: WebSocket) {
    if (ws.readyState !== WebSocket.OPEN) return;
    const to = ws.deserializeAttachment() as Attached, seq = this.seq;
    if (to.sent >= seq) return;
    const rows = this.sql.exec<{ seq: number; body: string }>("SELECT seq, body FROM changes WHERE seq > ? ORDER BY seq", to.sent).toArray();
    // Numbers have no gaps, so a missing one was dropped.
    if (rows[0]?.seq !== to.sent + 1) this.send(ws, { type: "reset", seq });
    else for (const row of rows) this.send(ws, { type: "change", seq: row.seq, ...(JSON.parse(row.body) as FeedChange) });
    ws.serializeAttachment({ ...to, sent: seq } satisfies Attached);
  }
  private send(ws: WebSocket, message: FeedMessage) {
    try { ws.send(JSON.stringify(message)); } catch { ws.close(1011, "Reconnect"); }
  }
  /** Signed out, expired or ended by an operator: nothing more is sent. */
  private async closeEndedSessions() {
    const open = this.ctx.getWebSockets().filter((ws) => ws.readyState === WebSocket.OPEN)
      .map((ws) => ({ ws, to: ws.deserializeAttachment() as Attached }));
    if (!open.length) return;
    try {
      const { results } = await this.env.DB.prepare(
        "SELECT id, user_id FROM sessions WHERE expires_at > ? AND id IN (SELECT value FROM json_each(?))",
      ).bind(Math.floor(Date.now() / 1000), JSON.stringify([...new Set(open.map(({ to }) => to.sessionId))]))
        .all<{ id: string; user_id: string }>();
      for (const { ws, to } of open)
        if (!results.some((s) => s.id === to.sessionId && s.user_id === to.userId)) ws.close(4401, "Signed out");
    } catch {
      console.error("Live sessions could not be checked");
      for (const { ws } of open) ws.close(1011, "Reconnect");
    }
  }

  async alarm() {
    this.sql.exec("DELETE FROM changes WHERE at <= ?", Date.now() - KEPT_MS);
    if (this.sql.exec("SELECT 1 FROM changes LIMIT 1").toArray().length) await this.ctx.storage.setAlarm(Date.now() + KEPT_MS);
  }
  /** The page only listens. */
  webSocketMessage() {}
  webSocketClose(ws: WebSocket, code: number, reason: string) {
    ws.close(code === 1000 || (code >= 3000 && code <= 4999) ? code : 1000, reason);
  }
}
