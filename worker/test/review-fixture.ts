/** One owner, one other account, a scene with two boxes and a saved take. Synthetic data only. */
import { env } from "cloudflare:test";
import { Hono } from "hono";
import type { AppEnv } from "../env";
import { onError } from "../lib/errors";
import { requireAuth } from "../middleware/auth";
import reviewRoutes from "../routes/review";
import { writeScene } from "../services/scene";
import type { Scene, SceneOp } from "../../shared/scene";
import { json, registerUser, request, requestAs, resetDatabase, type TestUser } from "./helpers";

async function good<T>(res: Response): Promise<T> {
  if (res.status >= 300) throw new Error(`${res.status} ${await res.text()}`);
  return (await res.json()) as T;
}
/** A signed-in GET, as JSON. */
export const api = async (user: TestUser, path: string) => good<any>(await requestAs(user, path));
/** A POST with an Idempotency-Key when one is given. */
export function keyed(body: unknown, key?: string): RequestInit {
  const init = json("POST", body);
  return key ? { ...init, headers: { ...(init.headers as Record<string, string>), "Idempotency-Key": key } } : init;
}
/** A new scene in a new project. */
export async function addTo(user: TestUser): Promise<Scene> {
  const project = await good<{ id: string }>(await requestAs(user, "/api/projects", json("POST", { title: "Synthetic", category: "stage-design", chatType: "concept" })));
  return good(await requestAs(user, `/api/projects/${project.id}/scenes`, json("POST", { title: "Hall" })));
}
export async function change(user: TestUser, sceneId: string, ops: unknown[]) {
  const { revision } = (await env.DB.prepare("SELECT revision FROM scenes WHERE id = ?").bind(sceneId).first<{ revision: number }>())!;
  await good(await writeScene(env, user.id, sceneId, { baseRevision: revision, ops: ops as SceneOp[] }, "test", "drawn"));
}
const box = (id: string, x: number) => ({
  type: "add",
  object: {
    id, parentId: null, name: id, group: "set", role: "platform", kind: "box", params: {},
    position: { x, y: 0.5, z: 0 }, size: { width: 1, height: 1, depth: 1 }, rotation: { x: 0, y: 0, z: 0 },
    status: "blockout", asset: null, material: null, notes: null, visible: true, locked: false,
  },
});

export type ReviewFixture = Awaited<ReturnType<typeof reviewFixture>>;
export async function reviewFixture() {
  await resetDatabase();
  const owner = await registerUser("owner@example.test"), other = await registerUser("other@example.test");
  const scene = await addTo(owner);
  await change(owner, scene.id, [box("a", 0), box("b", 3)]);
  const saveTake = async () => good<{ id: string; number: number; name: string }>(await requestAs(owner, `/api/scenes/${scene.id}/takes`, json("POST", {})));
  const take = await saveTake();
  return {
    owner, other, scene, take, saveTake,
    link: async (body: Record<string, unknown> = {}) =>
      good<{ token: string; link: { id: string } }>(await requestAs(owner, `/api/scenes/${scene.id}/review-links`, json("POST", { access: "comment", ...body }))),
    comment: async (token: string, extra: Record<string, unknown> = {}, key?: string) =>
      good<{ id: string }>(await request(`/api/review/${token}/comments`,
        keyed({ authorName: "Ada", body: "Lower the truss", objectId: "a", anchor: { x: 0, y: 1, z: 0 }, ...extra }, key))),
    decide: async (token: string, decision = "approved", reviewerName = "Ada") =>
      good<{ id: string }>(await request(`/api/review/${token}/decision`, json("POST", { decision, reviewerName, note: "Synthetic note" }))),
  };
}

function reader(ws: WebSocket) {
  const inbox: any[] = [], waiting: ((v: any) => void)[] = [];
  ws.addEventListener("message", (e) => {
    const data = JSON.parse(e.data as string), first = waiting.shift();
    if (first) first(data); else inbox.push(data);
  });
  ws.accept();
  return { ws, inbox, next: () => (inbox.length ? Promise.resolve(inbox.shift()) : new Promise<any>((r) => waiting.push(r))) };
}
/** worker/index.ts adds headers that a socket answer cannot take, so this app has only the gate and the routes. */
const live = new Hono<AppEnv>();
live.use("/api/*", requireAuth);
live.route("/", reviewRoutes);
live.onError(onError);
/** An open review page. */
export async function listen(token: string, name: string) {
  const res = await live.fetch(new Request(`https://example.com/api/review/${token}/live?name=${name}`, { headers: { Upgrade: "websocket" } }), env);
  return reader(res.webSocket!);
}
/** The owner's open Studio. */
export async function studio(user: TestUser, sceneId: string) {
  return reader((await requestAs(user, `/api/scenes/${sceneId}/live`, { headers: { Upgrade: "websocket" } })).webSocket!);
}
