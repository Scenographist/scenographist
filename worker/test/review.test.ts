import { env } from "cloudflare:test";
import { Hono } from "hono";
import { beforeEach, describe, expect, it } from "vitest";
import app from "../index";
import type { AppEnv } from "../env";
import { requireAuth } from "../middleware/auth";
import { onError } from "../lib/errors";
import reviewRoutes from "../routes/review";
import { writeScene } from "../services/scene";
import { MAX_REVIEWERS_PER_LINK } from "../durable/SceneGraph";
import {
  json,
  registerUser,
  request,
  requestAs,
  resetDatabase,
  type TestUser,
} from "./helpers";
import type { Scene, SceneObjectInput } from "../../shared/scene";

const object = (id: string, x = 0, z = 0, asset: string | null = null): SceneObjectInput => ({
  id,
  parentId: null,
  name: id,
  group: "set",
  role: "platform",
  kind: "box",
  params: {},
  position: { x, y: 0.5, z },
  size: { width: 1, height: 1, depth: 1 },
  rotation: { x: 0, y: 0, z: 0 },
  status: "blockout",
  asset,
  material: null,
  notes: null,
  visible: true,
  locked: false,
});

let owner: TestUser, other: TestUser, scene: Scene;

async function newScene(user: TestUser) {
  const p = await requestAs(
    user,
    "/api/projects",
    json("POST", { title: "Orbital Opera", category: "stage-design", chatType: "concept" }),
  );
  const projectId = ((await p.json()) as { id: string }).id;
  const s = await requestAs(user, `/api/projects/${projectId}/scenes`, json("POST", { title: "Main stage" }));
  return (await s.json()) as Scene;
}

async function revisionOf(sceneId = scene.id) {
  return (await env.DB.prepare("SELECT revision FROM scenes WHERE id = ?").bind(sceneId).first<{ revision: number }>())!.revision;
}

/** Saves a take (#10) of the scene as it stands; review links pin takes. */
async function takeNow(name?: string) {
  const res = await requestAs(owner, `/api/scenes/${scene.id}/takes`, json("POST", name ? { name } : {}));
  expect(res.status).toBe(201);
  return (await res.json()) as { id: string; name: string };
}

/** Edits the scene, then saves a take so the edit is the latest take. */
async function edit(ops: unknown[], origin: "drawn" | "generated asset" = "drawn") {
  const res = await writeScene(env, owner.id, scene.id, { baseRevision: await revisionOf(), ops } as any, "test", origin);
  expect(res.status).toBe(200);
  return takeNow();
}
const addObjects = (objects: SceneObjectInput[], origin: "drawn" | "generated asset" = "drawn") =>
  edit(objects.map((o) => ({ type: "add", object: o })), origin);

async function createLink(body: Record<string, unknown> = { access: "comment" }, user = owner, sceneId = scene.id) {
  return requestAs(user, `/api/scenes/${sceneId}/review-links`, json("POST", body));
}
async function link(body?: Record<string, unknown>) {
  const res = await createLink(body);
  expect(res.status).toBe(201);
  return (await res.json()) as { token: string; link: { id: string } };
}

beforeEach(async () => {
  await resetDatabase();
  owner = await registerUser("owner@example.test");
  other = await registerUser("other@example.test");
  scene = await newScene(owner);
});

describe("owner routes", () => {
  it("only the owner can create, list and revoke links", async () => {
    expect((await request(`/api/scenes/${scene.id}/review-links`, json("POST", { access: "view" }))).status).toBe(401);
    expect((await createLink({ access: "view" }, other)).status).toBe(404);
    const { link: l, token } = await link({ access: "view" });
    expect(token.length).toBeGreaterThan(30);
    const stored = await env.DB.prepare("SELECT token_hash FROM review_links WHERE id = ?").bind(l.id).first<{ token_hash: string }>();
    expect(stored?.token_hash).not.toBe(token);
    expect((await requestAs(other, `/api/scenes/${scene.id}/review-links`)).status).toBe(404);
    expect((await requestAs(other, `/api/review-links/${l.id}`, { method: "DELETE" })).status).toBe(404);
    expect((await createLink({ access: "edit" })).status).toBe(400);
  });

  it("stores viewpoints in order and serves them to reviewers", async () => {
    const vp = (name: string) => ({ name, position: { x: 0, y: 1.6, z: 10 }, target: { x: 0, y: 1, z: 0 } });
    const res = await requestAs(
      owner,
      `/api/scenes/${scene.id}/viewpoints`,
      json("PUT", { viewpoints: [vp("From the house"), vp("Upstage looking out")] }),
    );
    expect(res.status).toBe(200);
    const saved = ((await res.json()) as { viewpoints: { id: string; name: string }[] }).viewpoints;
    const reordered = await requestAs(
      owner,
      `/api/scenes/${scene.id}/viewpoints`,
      json("PUT", { viewpoints: [{ ...vp(saved[1].name), id: saved[1].id }, { ...vp(saved[0].name), id: saved[0].id }] }),
    );
    expect(((await reordered.json()) as { viewpoints: { name: string }[] }).viewpoints.map((v) => v.name)).toEqual([
      "Upstage looking out",
      "From the house",
    ]);
    const { token } = await link();
    const snap = (await (await request(`/api/review/${token}`)).json()) as { viewpoints: { name: string }[] };
    expect(snap.viewpoints.map((v) => v.name)).toEqual(["Upstage looking out", "From the house"]);
    expect((await requestAs(other, `/api/scenes/${scene.id}/viewpoints`)).status).toBe(404);
  });

  it("pins the chosen take, defaulting to the latest", async () => {
    const first = await addObjects([object("a")]);
    const second = await addObjects([object("b", 3)]);
    const latest = (await link()).link as any;
    expect(latest).toMatchObject({ takeId: second.id, takeName: second.name });
    const chosen = await createLink({ access: "view", takeId: first.id });
    expect(chosen.status).toBe(201);
    const { token } = (await chosen.json()) as { token: string };
    const body = (await (await request(`/api/review/${token}`)).json()) as { scene: Scene; link: any };
    expect(body.link).toMatchObject({ takeId: first.id, takeName: first.name });
    expect(body.scene.objects.map((o) => o.id)).toEqual(["a"]);
    // Another owner's take, or an unknown one, is refused.
    const theirs = await newScene(other);
    const theirTake = ((await (await requestAs(other, `/api/scenes/${theirs.id}/takes`)).json()) as { takes: { id: string }[] }).takes[0];
    expect((await createLink({ access: "view", takeId: theirTake.id })).status).toBe(404);
    expect((await createLink({ access: "view", takeId: "take-nope" })).status).toBe(404);
  });

  it("keeps stops per take and offers the take's cameras as stops", async () => {
    const camera: SceneObjectInput = {
      ...object("cam"),
      name: "A camera",
      kind: "camera",
      group: "cameras",
      role: "camera",
      params: {
        sensorFormat: "Full frame 3:2",
        sensorWidth: 36,
        sensorHeight: 24,
        focalLength: 50,
        focusDistance: 4,
        aperture: 2.8,
        aspect: "16:9",
      },
      position: { x: 0, y: 1.6, z: 8 },
    } as SceneObjectInput;
    const t1 = await addObjects([camera]);
    const t2 = await addObjects([object("a")]);
    const vp = (name: string) => ({ name, position: { x: 0, y: 1.6, z: 10 }, target: { x: 0, y: 1, z: 0 } });
    await requestAs(owner, `/api/scenes/${scene.id}/viewpoints`, json("PUT", { viewpoints: [vp("Everywhere")] }));
    const put = await requestAs(
      owner,
      `/api/scenes/${scene.id}/viewpoints`,
      json("PUT", { takeId: t1.id, viewpoints: [vp("Only take one")] }),
    );
    expect(put.status).toBe(200);
    const listed = (await (await requestAs(owner, `/api/scenes/${scene.id}/viewpoints?takeId=${t1.id}`)).json()) as any;
    expect(listed.viewpoints.map((v: any) => v.name)).toEqual(["Only take one", "Everywhere"]);
    expect(listed.cameras).toHaveLength(1);
    const one = (await (await createLink({ access: "view", takeId: t1.id })).json()) as { token: string };
    const snap1 = (await (await request(`/api/review/${one.token}`)).json()) as any;
    expect(snap1.viewpoints.map((v: any) => v.name)).toEqual(["Only take one", "Everywhere", "A camera, 50 mm"]);
    const cam = snap1.viewpoints[2];
    expect(cam.position).toEqual({ x: 0, y: 1.6, z: 8 });
    // Looking down -Z to the focus distance.
    expect(cam.target.z).toBeCloseTo(4);
    expect(cam.fov).toBeGreaterThan(10);
    const two = (await (await createLink({ access: "view", takeId: t2.id })).json()) as { token: string };
    const snap2 = (await (await request(`/api/review/${two.token}`)).json()) as any;
    // Take two still has the camera (takes accumulate), but not take one's stop.
    expect(snap2.viewpoints.map((v: any) => v.name)).toEqual(["Everywhere", "A camera, 50 mm"]);
  });

  it("offers View in your space only when dress stored a USDZ for an object in the take", async () => {
    const glb = `users/${owner.id}/models/chair.glb`;
    const usdz = `users/${owner.id}/models/chair.usdz`;
    for (const k of [glb, usdz]) await env.BUCKET.put(k, "bytes");
    await addObjects([object("plain")]);
    const before = (await link({ access: "view" })).token;
    expect(((await (await request(`/api/review/${before}`)).json()) as any).ar).toEqual({});
    await env.DB.prepare(
      `INSERT INTO generation_jobs (id, user_id, scene_id, kind, prompt, status, r2_key, output_keys)
       VALUES ('job-ar', ?, ?, 'dress', 'chair', 'succeeded', ?, ?)`,
    )
      .bind(owner.id, scene.id, glb, JSON.stringify([glb, usdz]))
      .run();
    await addObjects([object("chair", 2, 0, glb)]);
    const { token } = await link({ access: "view" });
    const body = (await (await request(`/api/review/${token}`)).json()) as any;
    expect(body.ar).toEqual({ chair: usdz });
    expect((await request(`/api/review/${token}/assets/${usdz}`)).status).toBe(200);
    expect((await request(`/api/review/${before}/assets/${usdz}`)).status).toBe(404);
  });
});

describe("anonymous access", () => {
  it("reads the take with a valid token and counts the visit", async () => {
    const take = await addObjects([object("a")]);
    const { token, link: l } = await link();
    // Later edits and takes do not change what the link shows.
    await addObjects([object("b", 3)]);
    const res = await request(`/api/review/${token}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { scene: Scene; link: { sceneName: string; takeName: string } };
    expect(body.scene.objects.map((o) => o.id)).toEqual(["a"]);
    expect(body.scene.objects[0].provenance).toBe("exact");
    expect(body.link).toMatchObject({ sceneName: "Main stage", takeName: take.name });
    await request(`/api/review/${token}`);
    const list = (await (await requestAs(owner, `/api/scenes/${scene.id}/review-links`)).json()) as any[];
    expect(list.find((x) => x.id === l.id)).toMatchObject({ visitCount: 2 });
    expect(list[0].lastOpenedAt).toBeTruthy();
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM generation_jobs").first<{ n: number }>())?.n).toBe(0);
  });

  it("refuses unknown, expired, revoked and wrong-password links with no data", async () => {
    expect((await request("/api/review/not-a-token")).status).toBe(404);
    const { token, link: l } = await link();
    expect((await requestAs(owner, `/api/review-links/${l.id}`, { method: "DELETE" })).status).toBe(204);
    const revoked = await request(`/api/review/${token}`);
    expect(revoked.status).toBe(410);
    expect(await revoked.json()).not.toHaveProperty("scene");
    const expired = await link({ access: "view", expiresInHours: 1 });
    await env.DB.prepare("UPDATE review_links SET expires_at = ? WHERE id = ?")
      .bind(new Date(Date.now() - 1000).toISOString(), expired.link.id)
      .run();
    expect((await request(`/api/review/${expired.token}`)).status).toBe(410);
    expect((await request(`/api/review/${expired.token}/comments`)).status).toBe(410);
  });

  it("requires the password once and then a grant", async () => {
    const { token } = await link({ access: "comment", password: "opening-night" });
    const locked = await request(`/api/review/${token}`);
    expect(locked.status).toBe(401);
    expect(((await locked.json()) as any).details.passwordRequired).toBe(true);
    const wrong = await request(`/api/review/${token}/unlock`, json("POST", { password: "nope" }));
    expect(wrong.status).toBe(401);
    const ok = await request(`/api/review/${token}/unlock`, json("POST", { password: "opening-night" }));
    expect(ok.status).toBe(200);
    const { grant } = (await ok.json()) as { grant: string };
    expect((await request(`/api/review/${token}`, { headers: { "X-Review-Grant": grant } })).status).toBe(200);
    expect((await request(`/api/review/${token}?grant=${encodeURIComponent(grant)}`)).status).toBe(200);
    // A grant for one link does not open another.
    const second = await link({ access: "view", password: "other-pass" });
    expect((await request(`/api/review/${second.token}`, { headers: { "X-Review-Grant": grant } })).status).toBe(401);
  });

  it("serves only the assets of its own take", async () => {
    const mine = `users/${owner.id}/models/a.glb`;
    const unreferenced = `users/${owner.id}/models/secret.glb`;
    const theirs = `users/${other.id}/models/x.glb`;
    for (const key of [mine, unreferenced, theirs]) await env.BUCKET.put(key, "glb");
    await addObjects([object("a", 0, 0, mine)]);
    const { token } = await link({ access: "view" });
    const ok = await request(`/api/review/${token}/assets/${mine}`);
    expect(ok.status).toBe(200);
    expect(ok.headers.get("Cache-Control")).toContain("private");
    expect(await ok.text()).toBe("glb");
    expect((await request(`/api/review/${token}/assets/${unreferenced}`)).status).toBe(404);
    expect((await request(`/api/review/${token}/assets/${theirs}`)).status).toBe(404);
    // A token for another take cannot read this one's assets.
    const otherScene = await newScene(other);
    const otherLink = (await (await createLink({ access: "view" }, other, otherScene.id)).json()) as { token: string };
    expect((await request(`/api/review/${otherLink.token}/assets/${mine}`)).status).toBe(404);
    // The session asset route still refuses anonymous callers.
    expect((await request(`/api/assets/${mine}`)).status).toBe(401);
  });

  it("tags generated objects visual only in the take", async () => {
    await addObjects([object("gen", 0)], "generated asset");
    const { token } = await link({ access: "view" });
    const body = (await (await request(`/api/review/${token}`)).json()) as { scene: Scene };
    expect(body.scene.objects[0].provenance).toBe("visual only");
  });
});

describe("comments and decisions", () => {
  const pin = (extra: Record<string, unknown> = {}) =>
    json("POST", { authorName: "Ada", body: "Lower this", objectId: "a", anchor: { x: 0.1, y: 0.5, z: 0 }, ...extra });

  it("view links cannot comment or decide", async () => {
    await addObjects([object("a")]);
    const { token } = await link({ access: "view" });
    expect((await request(`/api/review/${token}/comments`, pin())).status).toBe(403);
    expect(
      (await request(`/api/review/${token}/decision`, json("POST", { decision: "approved", reviewerName: "Ada" }))).status,
    ).toBe(403);
  });

  it("numbers pins, replies, resolves and marks out-of-date pins", async () => {
    await addObjects([object("a"), object("b", 3)]);
    const { token } = await link();
    const first = await request(`/api/review/${token}/comments`, pin());
    expect(first.status).toBe(201);
    const { id, pinNumber } = (await first.json()) as { id: string; pinNumber: number };
    expect(pinNumber).toBe(1);
    const second = (await (await request(`/api/review/${token}/comments`, pin({ objectId: "b" }))).json()) as any;
    expect(second.pinNumber).toBe(2);
    expect((await request(`/api/review/${token}/comments`, pin({ objectId: "missing" }))).status).toBe(400);
    expect(
      (await request(`/api/review/${token}/comments`, json("POST", { authorName: "Bo", body: "Agreed", parentId: id }))).status,
    ).toBe(201);
    // Move object a and take again: its pin goes out of date, b's does not.
    await edit([{ type: "move", id: "a", position: { x: -3, y: 0.5, z: 0 } }]);
    const read = (await (await request(`/api/review/${token}/comments`)).json()) as any;
    const byPin = Object.fromEntries(read.threads.map((t: any) => [t.pinNumber, t]));
    expect(byPin[1].outOfDate).toBe(true);
    expect(byPin[1].replies).toHaveLength(1);
    expect(byPin[2].outOfDate).toBe(false);
    expect((await request(`/api/review/${token}/comments/${id}/resolve`, { method: "POST" })).status).toBe(200);
    const owned = (await (await requestAs(owner, `/api/scenes/${scene.id}/review`)).json()) as any;
    expect(owned.threads.find((t: any) => t.id === id).resolvedAt).toBeTruthy();
    expect((await requestAs(other, `/api/scenes/${scene.id}/review`)).status).toBe(404);
  });

  it("requires a note to request changes and reports decisions to the dashboard", async () => {
    await addObjects([object("a")]);
    const needsYou = async () => (await (await requestAs(owner, "/api/dashboard/needs-you")).json()) as any;
    const sceneRow = async () =>
      ((await (await requestAs(owner, "/api/dashboard/scenes")).json()) as any[]).find((x: any) => x.id === scene.id);
    expect((await needsYou()).reviews).toMatchObject({ count: 0 });
    const { token } = await link();
    await request(`/api/review/${token}/comments`, pin());
    expect((await needsYou()).reviews).toMatchObject({ count: 1 });
    expect((await needsYou()).comments).toMatchObject({ count: 1 });
    const noNote = await request(`/api/review/${token}/decision`, json("POST", { decision: "changes_requested", reviewerName: "Ada" }));
    expect(noNote.status).toBe(400);
    const blank = await request(`/api/review/${token}/decision`, json("POST", { decision: "changes_requested", note: "  ", reviewerName: "Ada" }));
    expect(blank.status).toBe(400);
    const ok = await request(
      `/api/review/${token}/decision`,
      json("POST", { decision: "changes_requested", note: "Truss is too low", reviewerName: "Ada" }),
    );
    expect(ok.status).toBe(201);
    expect((await sceneRow()).latestReview).toBe("changes_requested");
    expect((await needsYou()).reviews).toMatchObject({ count: 0 });
    const decisions = (await (await requestAs(owner, `/api/scenes/${scene.id}/review`)).json()) as any;
    expect(decisions.decisions[0]).toMatchObject({ note: "Truss is too low", reviewerName: "Ada" });
    // The dashboard covers what /api/review-status returned; the route is gone.
    expect((await requestAs(owner, "/api/review-status")).status).toBe(404);
  });
});

describe("rate limits", () => {
  it("review requests never spend RL_DEFAULT; asset reads use their own limiter", async () => {
    const calls: Record<string, string[]> = {};
    const spy = (name: string) => ({
      limit: async ({ key }: { key: string }) => {
        (calls[name] ??= []).push(key);
        return { success: true };
      },
    });
    const key = `users/${owner.id}/models/a.glb`;
    await env.BUCKET.put(key, "glb");
    await addObjects([object("a", 0, 0, key)]);
    const { token, link: l } = await link();
    const spied = { ...env, RL_DEFAULT: spy("default"), RL_REVIEW: spy("review"), RL_REVIEW_ASSETS: spy("assets"), RL_REVIEW_STRICT: spy("strict") };
    const call = (path: string, init: RequestInit = {}) =>
      app.fetch(new Request(`https://example.com${path}`, { ...init, headers: { ...(init.headers as any), "cf-connecting-ip": "198.51.100.40" } }), spied);
    expect((await call(`/api/review/${token}`)).status).toBe(200);
    expect((await call(`/api/review/${token}/assets/${key}`)).status).toBe(200);
    expect((await call(`/api/review/${token}/comments`, pin2())).status).toBe(201);
    expect(calls.default).toBeUndefined();
    expect(calls.review).toEqual([`RL_REVIEW:link:${l.id}:ip:198.51.100.40`]);
    expect(calls.assets).toHaveLength(1);
    expect(calls.strict).toHaveLength(1);
  });

  it("a 60-mesh take loads for three reviewers behind one address without a 429", async () => {
    const objects = Array.from({ length: 60 }, (_, i) => {
      const key = `users/${owner.id}/models/m${i}.glb`;
      return object(`m${i}`, -9 + (i % 10) * 2, -6 + Math.floor(i / 10) * 2, key);
    });
    for (const o of objects) await env.BUCKET.put(o.asset!, "glb");
    await addObjects(objects);
    const { token } = await link({ access: "view" });
    const ip = "198.51.100.41";
    const statuses: number[] = [];
    for (let reviewer = 0; reviewer < 3; reviewer++) {
      statuses.push((await request(`/api/review/${token}`, { headers: { "cf-connecting-ip": ip } })).status);
      for (const o of objects)
        statuses.push((await request(`/api/review/${token}/assets/${o.asset}`, { headers: { "cf-connecting-ip": ip } })).status);
    }
    expect(statuses.filter((s) => s !== 200)).toEqual([]);
  });
});

function pin2() {
  return json("POST", { authorName: "Ada", body: "Here", objectId: "a", anchor: { x: 0, y: 0, z: 0 } });
}

describe("reviewer sockets", () => {
  // worker/index.ts applies secureHeaders to every non-scene upgrade; this app
  // mounts only the auth gate and the review routes, as index.ts does.
  const live = new Hono<AppEnv>();
  live.use("/api/*", requireAuth);
  live.route("/", reviewRoutes);
  live.onError(onError);
  const connect = async (token: string, name: string) => {
    const res = await live.fetch(
      new Request(`https://example.com/api/review/${token}/live?name=${name}`, { headers: { Upgrade: "websocket" } }),
      env,
    );
    expect(res.status).toBe(101);
    const ws = res.webSocket!;
    const inbox: any[] = [];
    const waiters: ((v: any) => void)[] = [];
    ws.addEventListener("message", (e) => {
      const data = JSON.parse(e.data as string);
      const w = waiters.shift();
      if (w) w(data);
      else inbox.push(data);
    });
    ws.accept();
    const next = () => (inbox.length ? Promise.resolve(inbox.shift()) : new Promise<any>((r) => waiters.push(r)));
    return { ws, next };
  };

  it("shares presence, broadcasts comments, refuses scene operations and announces leaves", async () => {
    await addObjects([object("a")]);
    const revision = await revisionOf();
    const { token } = await link();
    const ada = await connect(token, "Ada");
    expect(await ada.next()).toMatchObject({ type: "presence-state", peers: [] });
    const bo = await connect(token, "Bo");
    const boState = await bo.next();
    expect(boState.peers).toEqual([expect.objectContaining({ name: "Ada" })]);
    expect(await ada.next()).toMatchObject({ type: "presence", name: "Bo" });
    bo.ws.send(JSON.stringify({ type: "presence", camera: { position: { x: 1, y: 2, z: 3 }, target: { x: 0, y: 0, z: 0 } } }));
    expect(await ada.next()).toMatchObject({ type: "presence", name: "Bo", camera: { position: { x: 1, y: 2, z: 3 } } });
    // A scene operation over a reviewer socket is refused and changes nothing.
    bo.ws.send(JSON.stringify({ baseRevision: revision, ops: [{ type: "remove", id: "a" }] }));
    expect(await bo.next()).toMatchObject({ status: 403 });
    const after = (await (await requestAs(owner, `/api/scenes/${scene.id}`)).json()) as Scene;
    expect(after.revision).toBe(revision);
    expect(after.objects).toHaveLength(1);
    await request(`/api/review/${token}/comments`, pin2());
    expect(await ada.next()).toMatchObject({ type: "comments", threads: [expect.objectContaining({ pinNumber: 1 })] });
    bo.ws.close(1000);
    expect(await ada.next()).toMatchObject({ type: "leave", sid: boState.self });
    ada.ws.close(1000);
  });

  it("caps reviewers per link", async () => {
    const { token } = await link({ access: "view" });
    const sockets = [];
    for (let i = 0; i < MAX_REVIEWERS_PER_LINK; i++) sockets.push(await connect(token, `R${i}`));
    const refused = await live.fetch(
      new Request(`https://example.com/api/review/${token}/live`, { headers: { Upgrade: "websocket" } }),
      env,
    );
    expect(refused.status).toBe(503);
    expect(((await refused.json()) as any).error).toContain("reviewers connected");
    for (const s of sockets) s.ws.close(1000);
  });
});
