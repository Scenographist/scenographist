/**
 * #138: a reviewer's Retry after a lost acknowledgement. The page sends an
 * Idempotency-Key per submission; a repeat answers with the stored comment
 * (200, replayed) instead of storing a second one. Synthetic data only.
 */
import { env } from "cloudflare:test";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppEnv } from "../env";
import { requireAuth } from "../middleware/auth";
import { onError } from "../lib/errors";
import reviewRoutes from "../routes/review";
import { writeScene } from "../services/scene";
import { json, registerUser, request, requestAs, resetDatabase, type TestUser } from "./helpers";
import type { Scene } from "../../shared/scene";

let owner: TestUser, scene: Scene;

beforeEach(async () => {
  await resetDatabase();
  owner = await registerUser("owner@example.test");
  const p = await requestAs(owner, "/api/projects", json("POST", { title: "Synthetic", category: "stage-design", chatType: "concept" }));
  const projectId = ((await p.json()) as { id: string }).id;
  scene = (await (await requestAs(owner, `/api/projects/${projectId}/scenes`, json("POST", { title: "Hall" }))).json()) as Scene;
  const { revision } = (await env.DB.prepare("SELECT revision FROM scenes WHERE id = ?").bind(scene.id).first<{ revision: number }>())!;
  const ops = ["a", "b"].map((id) => ({
    type: "add",
    object: {
      id, parentId: null, name: id, group: "set", role: "platform", kind: "box", params: {},
      position: { x: id === "a" ? 0 : 3, y: 0.5, z: 0 }, size: { width: 1, height: 1, depth: 1 }, rotation: { x: 0, y: 0, z: 0 },
      status: "blockout", asset: null, material: null, notes: null, visible: true, locked: false,
    },
  }));
  const written = await writeScene(env, owner.id, scene.id, { baseRevision: revision, ops } as any, "test", "drawn");
  if (written.status !== 200) throw new Error(await written.text());
  expect((await requestAs(owner, `/api/scenes/${scene.id}/takes`, json("POST", {}))).status).toBe(201);
});

async function link(access: "comment" | "view" = "comment") {
  const res = await requestAs(owner, `/api/scenes/${scene.id}/review-links`, json("POST", { access }));
  expect(res.status).toBe(201);
  return (await res.json()) as { token: string; link: { id: string } };
}
const pin = (extra: Record<string, unknown> = {}) => ({ authorName: "Ada", body: "Lower the truss", objectId: "a", anchor: { x: 0, y: 1, z: 0 }, ...extra });
function post(token: string, body: unknown, key?: string) {
  const init = json("POST", body);
  if (key) init.headers = { ...(init.headers as Record<string, string>), "Idempotency-Key": key };
  return request(`/api/review/${token}/comments`, init);
}
const rows = async (linkId: string) =>
  (await env.DB.prepare("SELECT id, pin_number, parent_id, operation_id FROM review_comments WHERE link_id = ? ORDER BY created_at").bind(linkId).all()).results;

describe("comment retries (#138)", () => {
  it("without a key, each post is a new comment as before", async () => {
    const { token, link: l } = await link();
    expect((await post(token, pin())).status).toBe(201);
    expect((await post(token, pin())).status).toBe(201);
    expect((await rows(l.id)).map((r) => r.operation_id)).toEqual([null, null]);
  });

  it("an unchanged retry answers with the stored comment and stores nothing", async () => {
    const { token, link: l } = await link();
    const first = await post(token, pin(), "op-first-0001");
    expect(first.status).toBe(201);
    const stored = (await first.json()) as { id: string; pinNumber: number };
    const again = await post(token, pin(), "op-first-0001");
    expect(again.status).toBe(200);
    const replayed = (await again.json()) as { id: string; pinNumber: number; replayed: boolean; threads: { id: string }[] };
    expect(replayed).toMatchObject({ id: stored.id, pinNumber: 1, replayed: true });
    expect(replayed.threads.map((t) => t.id)).toEqual([stored.id]);
    // A new submission of the same text is a second comment with the next pin.
    const second = await post(token, pin(), "op-second-002");
    expect(second.status).toBe(201);
    expect(((await second.json()) as { pinNumber: number }).pinNumber).toBe(2);
    expect((await rows(l.id)).map((r) => [r.pin_number, r.operation_id])).toEqual([[1, "op-first-0001"], [2, "op-second-002"]]);
  });

  it("refuses a retry whose content differs from the comment it repeats", async () => {
    const { token, link: l } = await link();
    const { id } = (await (await post(token, pin(), "op-edited-001")).json()) as { id: string };
    for (const changed of [
      pin({ body: "Raise the truss" }),
      pin({ authorName: "Bo" }),
      pin({ objectId: "b" }),
      pin({ anchor: { x: 0, y: 2, z: 0 } }),
      { authorName: "Ada", body: "Lower the truss", parentId: id },
    ]) {
      const res = await post(token, changed, "op-edited-001");
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ details: { id } });
    }
    expect(await rows(l.id)).toHaveLength(1);
  });

  it("replays a reply, and keys are per link", async () => {
    const { token, link: l } = await link();
    const { id: thread } = (await (await post(token, pin())).json()) as { id: string };
    const reply = { authorName: "Bo", body: "Agreed", parentId: thread };
    const made = await post(token, reply, "op-reply-0001");
    expect(made.status).toBe(201);
    const again = await post(token, reply, "op-reply-0001");
    expect(again.status).toBe(200);
    expect(((await again.json()) as { pinNumber: number | null }).pinNumber).toBeNull();
    expect((await rows(l.id)).filter((r) => r.parent_id === thread)).toHaveLength(1);
    // The same key on another link names another submission.
    const other = await link();
    expect((await post(other.token, pin(), "op-reply-0001")).status).toBe(201);
  });

  it("two identical retries in flight store one comment", async () => {
    const { token, link: l } = await link();
    const statuses = (await Promise.all([post(token, pin(), "op-race-00001"), post(token, pin(), "op-race-00001")])).map((r) => r.status);
    expect(statuses.sort()).toEqual([200, 201]);
    expect(await rows(l.id)).toHaveLength(1);
  });

  it("a repeat that loses the insert race answers as a replay of the winner", async () => {
    const { token, link: l } = await link();
    expect((await post(token, pin(), "op-lost-race1")).status).toBe(201);
    // Hide the stored row from the first lookup, as if both requests looked
    // before either inserted: the insert then conflicts and reads the winner.
    const prepare = env.DB.prepare.bind(env.DB);
    let hidden = false;
    const spy = vi.spyOn(env.DB, "prepare").mockImplementation((sql: string) => {
      if (!hidden && sql.includes("operation_id = ?")) {
        hidden = true;
        return { bind: () => ({ first: async () => null }) } as unknown as D1PreparedStatement;
      }
      return prepare(sql);
    });
    try {
      const res = await post(token, pin(), "op-lost-race1");
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ replayed: true, pinNumber: 1 });
    } finally {
      spy.mockRestore();
    }
    expect(hidden).toBe(true);
    expect(await rows(l.id)).toHaveLength(1);
  });

  it("refuses a malformed key and stores nothing", async () => {
    const { token, link: l } = await link();
    for (const key of ["short", "has space here", "x".repeat(101)]) expect((await post(token, pin(), key)).status).toBe(400);
    expect(await rows(l.id)).toHaveLength(0);
  });

  it("checks access and the link before looking up a key", async () => {
    const view = await link("view");
    expect((await post(view.token, pin(), "op-access-001")).status).toBe(403);
    const { token, link: l } = await link();
    expect((await post(token, pin(), "op-revoked-01")).status).toBe(201);
    expect((await requestAs(owner, `/api/review-links/${l.id}`, { method: "DELETE" })).status).toBe(204);
    const refused = await post(token, pin(), "op-revoked-01");
    expect(refused.status).toBe(410);
    expect(await refused.json()).not.toHaveProperty("threads");
  });

  it("broadcasts the threads again on a replay", async () => {
    const live = new Hono<AppEnv>();
    live.use("/api/*", requireAuth);
    live.route("/", reviewRoutes);
    live.onError(onError);
    const { token } = await link();
    const res = await live.fetch(new Request(`https://example.com/api/review/${token}/live?name=Bo`, { headers: { Upgrade: "websocket" } }), env);
    expect(res.status).toBe(101);
    const ws = res.webSocket!;
    const inbox: any[] = [];
    ws.addEventListener("message", (e) => inbox.push(JSON.parse(e.data as string)));
    ws.accept();
    try {
      expect((await post(token, pin(), "op-broadcast1")).status).toBe(201);
      expect((await post(token, pin(), "op-broadcast1")).status).toBe(200);
      await vi.waitFor(() => expect(inbox.filter((m) => m.type === "comments")).toHaveLength(2));
      const [a, b] = inbox.filter((m) => m.type === "comments");
      expect(b.threads).toEqual(a.threads);
    } finally {
      ws.close(1000);
    }
  });
});
