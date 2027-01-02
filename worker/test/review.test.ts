import { env, runInDurableObject, runDurableObjectAlarm, evictDurableObject } from "cloudflare:test";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import app from "../index";
import type { AppEnv } from "../env";
import { requireAuth } from "../middleware/auth";
import { onError } from "../lib/errors";
import reviewRoutes from "../routes/review";
import { writeScene, sceneRequest } from "../services/scene";
import { signGrant } from "../review/grant";
import { MAX_REVIEWERS_PER_LINK } from "../durable/SceneGraph";
import {
  json,
  registerUser,
  request,
  requestAs,
  resetDatabase, setPlanValue,
  type TestUser,
} from "./helpers";
import type { Scene, SceneObjectInput } from "../../shared/scene";
import { hashToken } from "../auth/session";
import { EXPERIENCE_KEY, experienceOf, experienceOp } from "../../shared/lens/experience/saved";
import { PLAYBACK_SETTINGS_KEY, scoreOf, type Score } from "../../shared/playback/score";
import { seconds } from "../../shared/playback/ticks";
import { savedPreset } from "../../tests/fixtures/experience/saved-preset";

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

const vp = (name: string) => ({ name, position: { x: 0, y: 1.6, z: 10 }, target: { x: 0, y: 1, z: 0 } });
type StopList = { viewpoints: { id: string; name: string }[]; revision: string; error?: string };
const stops = async (takeId?: string) =>
  (await (await requestAs(owner, `/api/scenes/${scene.id}/viewpoints${takeId ? `?takeId=${takeId}` : ""}`)).json()) as StopList;
const putStops = async (body: { revision?: string; takeId?: string; viewpoints: object[] }) => {
  const res = await requestAs(owner, `/api/scenes/${scene.id}/viewpoints`, json("PUT", body));
  return { status: res.status, ...((await res.json()) as StopList) };
};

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

  it("answers a repeated request with the link it already made", async () => {
    const keyed = (body: Record<string, unknown>, key = "share-0123456789", user = owner, sceneId = scene.id) => {
      const init = json("POST", body);
      return requestAs(user, `/api/scenes/${sceneId}/review-links`, { ...init, headers: { ...init.headers, "Idempotency-Key": key } });
    };
    const body = { access: "comment", expiresInHours: 24, password: "stage-door" };
    const [first, second] = await Promise.all([keyed(body), keyed(body)]);
    const made = (await first.json()) as { path: string; link: { id: string } };
    expect(await second.json()).toMatchObject({ path: made.path, link: { id: made.link.id } });
    const again = await keyed(body);
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ path: made.path, link: { id: made.link.id } });
    const count = async () => (await env.DB.prepare("SELECT COUNT(*) AS n FROM review_links").first<{ n: number }>())!.n;
    expect(await count()).toBe(1);
    expect((await request(`/api${made.path}`)).status).toBe(401);
    // Other settings, another key and another account are other requests.
    const elsewhere = await newScene(other);
    const paths = await Promise.all([keyed({ ...body, access: "view" }), keyed(body, "share-9876543210"), keyed(body, undefined, other, elsewhere.id)]
      .map(async (res) => ((await (await res).json()) as { path: string }).path));
    expect(new Set([made.path, ...paths]).size).toBe(4);
    expect(await count()).toBe(4);
    expect((await keyed(body, undefined, other)).status).toBe(404);
    expect((await keyed(body, "short")).status).toBe(400);
    // An ended link is not handed out again as if it worked.
    await requestAs(owner, `/api/review-links/${made.link.id}`, { method: "DELETE" });
    expect((await keyed(body)).status).toBe(409);
    expect(await count()).toBe(4);
  });

  it("answers the repeat of a request that took the plan's last link, and refuses another one", async () => {
    const back = setPlanValue("concept", "review-link.count", 1);
    try {
      const keyed = (key: string) => { const init = json("POST", { access: "view" }); return requestAs(owner, `/api/scenes/${scene.id}/review-links`, { ...init, headers: { ...init.headers, "Idempotency-Key": key } }); };
      const answers = await Promise.all([keyed("share-0123456789"), keyed("share-0123456789"), keyed("share-0123456789")]);
      expect(answers.every((res) => res.ok)).toBe(true);
      expect(new Set(await Promise.all(answers.map(async (res) => ((await res.json()) as { path: string }).path))).size).toBe(1);
      const refused = await keyed("share-9876543210");
      expect(refused.status).toBeGreaterThanOrEqual(400);
      expect(await refused.json()).toMatchObject({ details: { entitlement: "review-link.count" } });
      expect((await keyed("share-0123456789")).status).toBe(200);
      expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM review_links").first("n")).toBe(1);
    } finally { back(); }
  });

  it("stores viewpoints in order and serves them to reviewers", async () => {
    const { viewpoints: saved, revision, status } = await putStops({ revision: (await stops()).revision, viewpoints: [vp("From the house"), vp("Upstage looking out")] });
    expect(status).toBe(200);
    const reordered = await putStops({ revision, viewpoints: [{ ...vp(saved[1].name), id: saved[1].id }, { ...vp(saved[0].name), id: saved[0].id }] });
    expect(reordered.viewpoints.map((v) => v.name)).toEqual(["Upstage looking out", "From the house"]);
    const { token } = await link();
    const snap = (await (await request(`/api/review/${token}`)).json()) as { viewpoints: { name: string }[] };
    expect(snap.viewpoints.map((v) => v.name)).toEqual(["Upstage looking out", "From the house"]);
    expect((await requestAs(other, `/api/scenes/${scene.id}/viewpoints`)).status).toBe(404);
  });

  it("refuses a list made from an older one, and leaves the stored stops alone", async () => {
    const empty = (await stops()).revision;
    const first = await putStops({ revision: empty, viewpoints: [vp("From the walk")] });
    expect([first.status, first.revision]).toEqual([200, (await stops()).revision]);
    // Another tab still has the empty list; an older page names no list at all.
    const late = await putStops({ revision: empty, viewpoints: [vp("From the editor")] });
    expect([late.status, late.error]).toEqual([409, "The list was changed somewhere else in the meantime."]);
    const old = await putStops({ viewpoints: [] });
    expect([old.status, old.error]).toEqual([409, "This page is out of date. Reload it, then save again."]);
    expect(await stops()).toMatchObject({ viewpoints: first.viewpoints, revision: first.revision });
    // A name, the order and an angle each make another list.
    const [stop] = first.viewpoints, seen = new Set([empty, first.revision]);
    let revision = first.revision;
    for (const viewpoints of [[{ ...stop, name: "Renamed" }], [stop, vp("Second")], [vp("Second"), stop], [{ ...stop, fov: 40 }]]) {
      const body = viewpoints.map((v: any) => ({ id: v.id, name: v.name, position: v.position, target: v.target, fov: v.fov }));
      const next = await putStops({ revision, viewpoints: body });
      expect(next.status).toBe(200);
      revision = next.revision;
      seen.add(revision);
    }
    expect(seen.size).toBe(6);
  });

  it("lets one of several saves at the same moment through", async () => {
    const { revision } = await stops();
    const answers = await Promise.all(["a", "b", "c", "d"].map((name) => putStops({ revision, viewpoints: [vp(name)] })));
    expect(answers.map((a) => a.status).sort()).toEqual([200, 409, 409, 409]);
    expect((await stops()).viewpoints.map((v) => v.name)).toEqual(answers.find((a) => a.status === 200)!.viewpoints.map((v) => v.name));
  });

  it("keeps the revision of a take's stops apart from the scene-wide ones", async () => {
    const take = await addObjects([object("a")]), mine = (await stops(take.id)).revision;
    expect((await putStops({ revision: (await stops()).revision, viewpoints: [vp("Everywhere")] })).status).toBe(200);
    expect((await stops(take.id)).revision).toBe(mine);
    expect((await putStops({ takeId: take.id, revision: mine, viewpoints: [vp("Only here")] })).status).toBe(200);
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
    await putStops({ revision: (await stops()).revision, viewpoints: [vp("Everywhere")] });
    expect((await putStops({ takeId: t1.id, revision: (await stops(t1.id)).revision, viewpoints: [vp("Only take one")] })).status).toBe(200);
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
    expect(body.ar.chair).toMatch(/^media-[a-f0-9]{64}\.usdz$/);
    expect(JSON.stringify(body)).not.toContain(`users/${owner.id}/`);
    expect((await request(`/api/review/${token}/assets/${body.ar.chair}`)).status).toBe(200);
    expect((await request(`/api/review/${before}/assets/${body.ar.chair}`)).status).toBe(404);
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
    const snapshot = await (await request(`/api/review/${token}`)).json() as { scene: { objects: { asset: string }[] } };
    const handle = snapshot.scene.objects[0].asset;
    expect(handle).toMatch(/^media-[a-f0-9]{64}\.glb$/);
    expect(JSON.stringify(snapshot)).not.toContain(mine);
    const ok = await request(`/api/review/${token}/assets/${handle}`);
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

  it("#480: a revoked link refuses a warm browser, a new profile and another account; a live link revalidates for a 304", async () => {
    const key = `users/${owner.id}/models/a.glb`;
    await env.BUCKET.put(key, "glb-v1");
    await addObjects([object("a", 0, 0, key)]);
    const { token, link: l } = await link({ access: "view" });
    const url = `/api/review/${token}/assets/${key}`;

    // First load: the browser may store the asset but must ask before reusing it.
    const first = await request(url);
    expect(first.status).toBe(200);
    expect(await first.text()).toBe("glb-v1");
    const etag = first.headers.get("etag")!;
    expect(etag).toMatch(/^"[^"]+"$/);
    expect(first.headers.get("Cache-Control")).toBe("private, no-cache");
    expect(first.headers.get("Cache-Control")).not.toMatch(/max-age|immutable|public/);

    // Reopening on a live link: a conditional request gets a 304 with no body,
    // including a weak or listed validator, and a changed asset is sent again.
    for (const validator of [etag, `W/${etag}`, `"other", ${etag}`, "*"]) {
      const again = await request(url, { headers: { "If-None-Match": validator } });
      expect(again.status, validator).toBe(304);
      expect(await again.text()).toBe("");
      expect(again.headers.get("etag")).toBe(etag);
      expect(again.headers.get("Cache-Control")).toBe("private, no-cache");
    }
    expect((await request(url, { headers: { "If-None-Match": '"stale"' } })).status).toBe(200);

    expect((await requestAs(owner, `/api/review-links/${l.id}`, { method: "DELETE" })).status).toBe(204);

    // After revocation, each way back in is refused and no asset bytes are sent:
    // the warm browser's conditional request, a new profile, and another signed-in account.
    const cases: [string, Promise<Response>][] = [
      ["warm browser", request(url, { headers: { "If-None-Match": etag } })],
      ["new profile", request(url)],
      ["other account", requestAs(other, url)],
      ["owner's own session on the token route", requestAs(owner, url, { headers: { "If-None-Match": etag } })],
    ];
    for (const [who, pending] of cases) {
      const res = await pending;
      expect(res.status, who).toBe(410);
      expect(res.headers.get("etag"), who).toBeNull();
      expect(await res.text(), who).not.toContain("glb-v1");
    }
  });

  it("#480: a conditional request still needs the password grant, and never confirms an asset outside the take", async () => {
    const key = `users/${owner.id}/models/p.glb`, unreferenced = `users/${owner.id}/models/q.glb`;
    await env.BUCKET.put(key, "glb");
    await env.BUCKET.put(unreferenced, "secret");
    await addObjects([object("p", 0, 0, key)]);
    const { token } = await link({ access: "view", password: "open-sesame" });
    const head = (await env.BUCKET.head(key))!;
    const locked = await request(`/api/review/${token}/assets/${key}`, { headers: { "If-None-Match": head.httpEtag } });
    expect(locked.status).toBe(401);
    const { grant } = (await (await request(`/api/review/${token}/unlock`, json("POST", { password: "open-sesame" }))).json()) as { grant: string };
    const opened = await request(`/api/review/${token}/assets/${key}`, { headers: { "If-None-Match": head.httpEtag, "X-Review-Grant": grant } });
    expect(opened.status).toBe(304);
    // Guessing a validator for an asset the take does not reference reveals nothing.
    const guess = (await env.BUCKET.head(unreferenced))!.httpEtag;
    const probe = await request(`/api/review/${token}/assets/${unreferenced}`, { headers: { "If-None-Match": guess, "X-Review-Grant": grant } });
    expect(probe.status).toBe(404);
  });

  it("tags generated objects visual only in the take", async () => {
    await addObjects([object("gen", 0)], "generated asset");
    const { token } = await link({ access: "view" });
    const body = (await (await request(`/api/review/${token}`)).json()) as { scene: Scene };
    expect(body.scene.objects[0].provenance).toBe("visual only");
  });
});

describe("stop notes and cue names", () => {
  const stops = ["stop-arrival", "stop-immersive", "stop-return"];
  const words = ["Eyes settle in low light", "Facing Opening A", "Ramp on the left"];
  /** Three cues that play, the second tied to its stop by its note only, and one after the end. */
  async function visitTake() {
    const plan = savedPreset(scene);
    plan.routes[0].beats = stops.map((stopId, i) => ({ stopId, intent: `${words[0]} ${i}`, viewpoint: `${words[1]} ${i}`, reveal: "hold", durationTicks: null,
      cueId: `cue-${i}`, skipToStopId: null, stepFreeAlternative: words[2] }));
    const score: Score = { version: 1, frameRate: { num: 25, den: 1 }, durationTicks: seconds(8), loop: null, tracks: [],
      cues: [0, 3, 6, 9].map((at, i) => ({ id: `cue-${i}`, label: `Named cue ${i}`, order: i, ...(i === 0 || i === 2 ? { stopId: stops[i] } : {}), trigger: { type: "time", at: seconds(at) }, changes: [] })) };
    return edit([experienceOp(plan), { type: "set scene setting", key: PLAYBACK_SETTINGS_KEY, value: score }]);
  }
  /** A link as the previous Worker stores it: it does not name the new column. */
  async function oldLink(access: "view" | "comment", takeId: string) {
    const token = `old-${access}-token`;
    await env.DB.prepare(
      `INSERT INTO review_links (id, user_id, scene_id, take_id, take_name, scene_revision,
         token_hash, access, expires_at, password_hash, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      // Later than any link made here: the date does not decide.
    ).bind(`rvw-old-${access}`, owner.id, scene.id, takeId, "Take", 1, await hashToken(token), access, null, null, "2099-01-01T00:00:00.000Z").run();
    return token;
  }
  const open = async (token: string) => {
    const res = await request(`/api/review/${token}`);
    expect(res.status).toBe(200);
    const text = await res.text();
    return { text, scene: (JSON.parse(text) as { scene: Scene }).scene };
  };
  const cuesOf = (shown: Scene) => {
    const read = scoreOf(shown);
    if (read.status !== "ok") throw new Error(read.status);
    return read.score.cues;
  };

  it.each(["view", "comment"] as const)("a new %s link sends them as the take has them", async (access) => {
    const take = await visitTake();
    const { token } = await link({ access, takeId: take.id });
    const { text, scene: shown } = await open(token);
    for (const word of words) expect(text).toContain(word);
    expect(cuesOf(shown).map((cue) => cue.label)).toEqual([0, 1, 2, 3].map((i) => `Named cue ${i}`));
  });

  it.each([["view", []], ["comment", [0, 1, 2]]] as const)("an old %s link does not, and its visit still plays and follows its stops", async (access, named) => {
    const take = await visitTake();
    const { text, scene: shown } = await open(await oldLink(access, take.id));
    for (const word of words) expect(text).not.toContain(word);
    // A comment link always named the cues it offers to comment on.
    expect(cuesOf(shown).flatMap((cue) => cue.label ?? [])).toEqual(named.map((i) => `Named cue ${i}`));
    expect(cuesOf(shown).map((cue) => [cue.stopId, cue.trigger])).toEqual([0, 3, 6, 9].map((at, i) => [stops[i], { type: "time", at: seconds(at) }]));
    expect(experienceOf(shown)?.routes[0]).toMatchObject({ stopIds: stops });
    // The stored take keeps every word, for its owner and for a new link.
    const { token } = await link({ access, takeId: take.id });
    expect((await open(token)).text).toContain(words[0]);
  });

  it("an old link still opens a take without a journey or cues, or with ones this version cannot read", async () => {
    const plain = await takeNow();
    const token = await oldLink("view", plain.id);
    expect((await open(token)).scene.settings).not.toHaveProperty(EXPERIENCE_KEY);
    const snapshot = { ...scene, settings: { [EXPERIENCE_KEY]: { version: 9, note: words[0] }, [PLAYBACK_SETTINGS_KEY]: { version: 9, note: words[1] } } };
    await env.DB.prepare("UPDATE takes SET snapshot = ? WHERE id = ?").bind(JSON.stringify(snapshot), plain.id).run();
    const { text } = await open(token);
    for (const word of words) expect(text).not.toContain(word);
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

  it("reopens a resolved thread through a comment link; resolve again stamps a fresh time", async () => {
    await addObjects([object("a")]);
    const { token } = await link();
    const { id } = (await (await request(`/api/review/${token}/comments`, pin())).json()) as { id: string };
    const owned = async () => ((await (await requestAs(owner, `/api/scenes/${scene.id}/review`)).json()) as any).threads;
    const resolve = () => request(`/api/review/${token}/comments/${id}/resolve`, { method: "POST" });
    const reopen = () => request(`/api/review/${token}/comments/${id}/reopen`, { method: "POST" });
    const before = (await owned())[0];
    expect(before.createdAt).toBeTruthy();
    expect(typeof before.pinNumber).toBe("number");
    expect((await resolve()).status).toBe(200);
    const first = (await owned())[0].resolvedAt as string;
    expect(first).toBeTruthy();
    const reopened = await reopen();
    expect(reopened.status).toBe(200);
    const body = (await reopened.json()) as any;
    expect(body.threads.find((t: any) => t.id === id).resolvedAt).toBeNull();
    expect((await owned())[0].resolvedAt).toBeNull();
    expect(((await (await requestAs(owner, "/api/dashboard/needs-you")).json()) as any).comments).toMatchObject({ count: 1 });
    await new Promise((r) => setTimeout(r, 5));
    expect((await resolve()).status).toBe(200);
    const threads = await owned();
    expect(threads).toHaveLength(1);
    expect(threads[0].id).toBe(id);
    expect(Date.parse(threads[0].resolvedAt)).toBeGreaterThan(Date.parse(first));
    // The cycle never touches when the thread was written or its pin.
    expect(threads[0].createdAt).toBe(before.createdAt);
    expect(threads[0].pinNumber).toBe(before.pinNumber);
    // Replies are not threads: reopen on a reply id is a 404.
    const reply = (await (
      await request(`/api/review/${token}/comments`, json("POST", { authorName: "Bo", body: "Agreed", parentId: id }))
    ).json()) as { id: string };
    expect((await request(`/api/review/${token}/comments/${reply.id}/reopen`, { method: "POST" })).status).toBe(404);
  });

  it("refuses reopen on a view link and leaves the thread resolved", async () => {
    await addObjects([object("a")]);
    const { token } = await link();
    const view = await link({ access: "view" });
    const { id } = (await (await request(`/api/review/${token}/comments`, pin())).json()) as { id: string };
    await request(`/api/review/${token}/comments/${id}/resolve`, { method: "POST" });
    expect((await request(`/api/review/${view.token}/comments/${id}/reopen`, { method: "POST" })).status).toBe(403);
    const owned = (await (await requestAs(owner, `/api/scenes/${scene.id}/review`)).json()) as any;
    expect(owned.threads.find((t: any) => t.id === id).resolvedAt).toBeTruthy();
  });

  it("refuses reopen on a revoked comment link and leaves the thread resolved", async () => {
    await addObjects([object("a")]);
    const { token, link: l } = await link();
    const { id } = (await (await request(`/api/review/${token}/comments`, pin())).json()) as { id: string };
    expect((await request(`/api/review/${token}/comments/${id}/resolve`, { method: "POST" })).status).toBe(200);
    expect((await requestAs(owner, `/api/review-links/${l.id}`, { method: "DELETE" })).status).toBe(204);
    const refused = await request(`/api/review/${token}/comments/${id}/reopen`, { method: "POST" });
    expect(refused.status).toBe(410);
    const owned = (await (await requestAs(owner, `/api/scenes/${scene.id}/review`)).json()) as any;
    expect(owned.threads.find((t: any) => t.id === id).resolvedAt).toBeTruthy();
  });

  it("returns 404 for reopen with an unknown token or another link's thread", async () => {
    await addObjects([object("a")]);
    const { token } = await link();
    const second = await link();
    const { id } = (await (await request(`/api/review/${token}/comments`, pin())).json()) as { id: string };
    await request(`/api/review/${token}/comments/${id}/resolve`, { method: "POST" });
    expect((await request(`/api/review/not-a-token/comments/${id}/reopen`, { method: "POST" })).status).toBe(404);
    expect((await request(`/api/review/${second.token}/comments/${id}/reopen`, { method: "POST" })).status).toBe(404);
    expect((await request(`/api/review/${token}/comments/cmt_missing/reopen`, { method: "POST" })).status).toBe(404);
    const owned = (await (await requestAs(owner, `/api/scenes/${scene.id}/review`)).json()) as any;
    expect(owned.threads.find((t: any) => t.id === id).resolvedAt).toBeTruthy();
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
    // One for the link, and one per request for the address (#1271).
    expect(calls.assets.filter((k) => k.includes(":link:"))).toHaveLength(1);
    expect(calls.assets.filter((k) => !k.includes(":link:"))).toEqual([
      "RL_REVIEW_ASSETS:address:ip:198.51.100.40", "RL_REVIEW_ASSETS:address-files:ip:198.51.100.40", "RL_REVIEW_ASSETS:address:ip:198.51.100.40",
    ]);
    expect(calls.strict).toHaveLength(1);
  });

  it("a 60-mesh take loads for three reviewers behind one address without a 429", async ({ onTestFailed }) => {
    // #461: seed, request and assertion time are reported apart, so a slow
    // host reads as a long phase and a refused read as a contract failure.
    const progress = newLoadProgress();
    onTestFailed(() => console.log(`[review 60-mesh] failed: ${describeLoad(progress)}`));
    await loadSixtyMeshTake(progress);
    progress.assertionStarted = performance.now();
    expectLoadContract(progress.responses);
    progress.assertionEnded = performance.now();
    console.log(`[review 60-mesh] ${describeLoad(progress)}`);
  }, LOAD_CASE_LIMIT_MS);

  it("a refused read in the 60-mesh load fails the contract by position and status, not by timeout", async () => {
    // Negative control: the asset limiter refuses exactly one read (the 100th).
    let assetReads = 0;
    const refuseOne = { limit: async ({ key }: { key: string }) => ({ success: !key.includes(":link:") || ++assetReads !== 100 }) };
    const progress = newLoadProgress();
    await loadSixtyMeshTake(progress, { ...env, RL_REVIEW_ASSETS: refuseOne } as typeof env);
    expect(progress.responses).toHaveLength(SIXTY_MESH_RESPONSES);
    let failure = "";
    try {
      expectLoadContract(progress.responses);
    } catch (error) {
      failure = String((error as Error).message);
    }
    // Reviewer 1 takes responses #0-#60 (scene, then 60 assets), so the 100th
    // asset read is reviewer 2's 40th asset: response 61 + 40 = #101 (0-based).
    expect(failure).toBe(
      "review load contract: 1 of 183 responses were not 200: #101 reviewer 2 asset 40 -> 429",
    );
  }, LOAD_CASE_LIMIT_MS);

  it("a short or empty response list fails the 183-response contract", () => {
    const ok = Array.from({ length: SIXTY_MESH_RESPONSES }, (_, i) => ({ label: `#${i}`, status: 200 }));
    expect(() => expectLoadContract(ok)).not.toThrow();
    expect(() => expectLoadContract(ok.slice(1))).toThrow("review load contract: expected 183 responses, saw 182");
    expect(() => expectLoadContract([])).toThrow("review load contract: expected 183 responses, saw 0");
  });

  it("an unfinished 60-mesh load is described by the phase it stopped in", () => {
    const progress = newLoadProgress();
    progress.seedStarted = 0;
    expect(describeLoad(progress, 40)).toBe("seed unfinished after 40 ms, request not started, assertion not started (0 of 183 responses)");
    progress.requestStarted = 100;
    progress.responses.push({ label: "#0 reviewer 1 scene", status: 200 });
    expect(describeLoad(progress, 4100)).toBe("seed 100 ms, request unfinished after 4000 ms, assertion not started (1 of 183 responses)");
    progress.requestEnded = 900;
    progress.assertionStarted = 900;
    progress.assertionEnded = 901;
    expect(describeLoad(progress, 4100)).toBe("seed 100 ms, request 800 ms, assertion 1 ms (1 of 183 responses)");
  });
});

// #461. Three reviewers each read the scene and its 60 assets: 3 x 61 = 183.
// What they check is every status, not speed. The limit comes from CI timings: docs/ci.md ("Worker test phases").
const LOAD_CASE_LIMIT_MS = 15_000;
const SIXTY_MESH_RESPONSES = 183;
type LoadResponse = { label: string; status: number };
type LoadProgress = {
  responses: LoadResponse[];
  seedStarted?: number;
  requestStarted?: number;
  requestEnded?: number;
  assertionStarted?: number;
  assertionEnded?: number;
};
const newLoadProgress = (): LoadProgress => ({ responses: [] });

/** The three phase durations, or where an unfinished load stopped. Counts and times only. */
function describeLoad(p: LoadProgress, now = performance.now()) {
  const phase = (from?: number, to?: number) =>
    from === undefined ? "not started" : to === undefined ? `unfinished after ${Math.round(now - from)} ms` : `${Math.round(to - from)} ms`;
  return (
    `seed ${phase(p.seedStarted, p.requestStarted)}, request ${phase(p.requestStarted, p.requestEnded)}, ` +
    `assertion ${phase(p.assertionStarted, p.assertionEnded)} (${p.responses.length} of ${SIXTY_MESH_RESPONSES} responses)`
  );
}

/** Seeds the 60-mesh take, then performs every read; `progress` is filled as it goes. */
async function loadSixtyMeshTake(progress: LoadProgress, testEnv: typeof env = env) {
  progress.seedStarted = performance.now();
  const objects = Array.from({ length: 60 }, (_, i) => {
    const key = `users/${owner.id}/models/m${i}.glb`;
    return object(`m${i}`, -9 + (i % 10) * 2, -6 + Math.floor(i / 10) * 2, key);
  });
  for (const o of objects) await env.BUCKET.put(o.asset!, "glb");
  await addObjects(objects);
  const { token } = await link({ access: "view" });
  progress.requestStarted = performance.now();
  const ip = "198.51.100.41";
  const read = async (path: string) =>
    (await app.fetch(new Request(`https://example.com${path}`, { headers: { "cf-connecting-ip": ip } }), testEnv)).status;
  const { responses } = progress;
  for (let reviewer = 1; reviewer <= 3; reviewer++) {
    responses.push({ label: `#${responses.length} reviewer ${reviewer} scene`, status: await read(`/api/review/${token}`) });
    for (const [i, o] of objects.entries())
      responses.push({
        label: `#${responses.length} reviewer ${reviewer} asset ${i + 1}`,
        status: await read(`/api/review/${token}/assets/${o.asset}`),
      });
  }
  progress.requestEnded = performance.now();
}

/** Every one of the 183 responses must be present and 200. Statuses only; no bodies. */
function expectLoadContract(responses: LoadResponse[]) {
  if (responses.length !== SIXTY_MESH_RESPONSES)
    throw new Error(`review load contract: expected ${SIXTY_MESH_RESPONSES} responses, saw ${responses.length}`);
  const refused = responses.filter((r) => r.status !== 200);
  if (refused.length)
    throw new Error(
      `review load contract: ${refused.length} of ${responses.length} responses were not 200: ` +
        refused.slice(0, 5).map((r) => `${r.label} -> ${r.status}`).join(", ") +
        (refused.length > 5 ? ", ..." : ""),
    );
}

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
  const connect = async (token: string, name: string, grant?: string) => {
    const res = await live.fetch(
      new Request(`https://example.com/api/review/${token}/live?name=${encodeURIComponent(name)}${grant ? `&grant=${encodeURIComponent(grant)}` : ""}`, { headers: { Upgrade: "websocket" } }),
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

  it("broadcasts a reopen to a second viewer", async () => {
    await addObjects([object("a")]);
    const { token } = await link();
    const { id } = (await (await request(`/api/review/${token}/comments`, pin2())).json()) as { id: string };
    await request(`/api/review/${token}/comments/${id}/resolve`, { method: "POST" });
    const ada = await connect(token, "Ada");
    expect(await ada.next()).toMatchObject({ type: "presence-state" });
    try {
      expect((await request(`/api/review/${token}/comments/${id}/reopen`, { method: "POST" })).status).toBe(200);
      expect(await ada.next()).toMatchObject({ type: "comments", threads: [expect.objectContaining({ id, resolvedAt: null })] });
    } finally { ada.ws.close(1000); }
  });

  it("refuses a live socket on a revoked, expired or unknown link with a 4403 close, not a failed handshake", async () => {
    // Browsers report a refused handshake as 1006, like a dropped connection,
    // so the page would reconnect forever; 4403 is the close it acts on.
    const revoked = await link({ access: "view" });
    expect((await requestAs(owner, `/api/review-links/${revoked.link.id}`, { method: "DELETE" })).status).toBe(204);
    const expired = await link({ access: "view", expiresInHours: 1 });
    await env.DB.prepare("UPDATE review_links SET expires_at = ? WHERE id = ?").bind(new Date(Date.now() - 1000).toISOString(), expired.link.id).run();
    for (const [token, reason] of [
      [revoked.token, "This review link has been revoked"],
      [expired.token, "This review link has expired"],
      ["no-such-review-token", "Review link not found"],
    ]) {
      const res = await live.fetch(new Request(`https://example.com/api/review/${token}/live?name=Ada`, { headers: { Upgrade: "websocket" } }), env);
      expect(res.status).toBe(101);
      const ws = res.webSocket!;
      const closed = new Promise<{ code: number; reason: string }>((resolve) => ws.addEventListener("close", (e) => resolve({ code: e.code, reason: e.reason }), { once: true }));
      const messages: unknown[] = [];
      ws.addEventListener("message", (e) => messages.push(e.data));
      ws.accept();
      expect(await closed).toEqual({ code: 4403, reason });
      expect(messages).toEqual([]);
    }
    // Plain requests on the same links are still 410 and 404 with no data.
    expect((await request(`/api/review/${revoked.token}/live`)).status).toBe(410);
    expect((await request(`/api/review/no-such-review-token/live`)).status).toBe(404);
  });

  it("closes a socket that was opening while its link was revoked", async () => {
    // The link was still good when the request was checked. The revocation found no socket to close.
    const { link: created } = await link({ access: "view" });
    await requestAs(owner, `/api/review-links/${created.id}`, { method: "DELETE" });
    const res = await env.SCENE_GRAPH.get(env.SCENE_GRAPH.idFromName(scene.id)).fetch(new Request("https://scene/live", { headers: {
      Upgrade: "websocket", "X-Scene-Id": scene.id, "X-User-Id": owner.id, "X-Scene-Role": "reviewer", "X-Review-Link": created.id, "X-Review-Expires-At": "", "X-Reviewer-Name": "Ada",
    } }));
    expect(res.status).toBe(101);
    const messages: unknown[] = [], ws = res.webSocket!;
    const closed = new Promise<number>((resolve) => ws.addEventListener("close", (e) => resolve(e.code), { once: true }));
    ws.addEventListener("message", (e) => messages.push(e.data));
    ws.accept();
    expect([await closed, messages]).toEqual([4403, []]);
  });

  it("refuses presence over an already-open expired review link", async () => {
    const { token, link: created } = await link({ access: "view", expiresInHours: 1 / 3600 });
    const ada = await connect(token, "Ada");
    await ada.next();
    const bo = await connect(token, "Bo");
    await bo.next();
    await ada.next();
    const closed = new Promise<{ code: number }>(resolve => ada.ws.addEventListener("close", e => resolve({ code: e.code }), { once: true }));
    try {
      const row = await env.DB.prepare("SELECT expires_at FROM review_links WHERE id=?").bind(created.id).first<{ expires_at: string }>();
      await new Promise(resolve => setTimeout(resolve, Math.max(0, Date.parse(row!.expires_at) - Date.now() + 20)));
      expect((await request(`/api/review/${token}`)).status).toBe(410);
      if (bo.ws.readyState === WebSocket.OPEN)
        bo.ws.send(JSON.stringify({ type: "presence", name: "Expired reviewer" }));
      expect(await Promise.race([ada.next(), closed])).toMatchObject({ code: 4403 });
    } finally { ada.ws.close(1000); bo.ws.close(1000); }
  }, 10000);

  it("expires idle hibernated reviewers in deadline order while preserving unbounded and owner sockets", async () => {
    const first = await link({ access: "view", expiresInHours: 1 });
    const second = await link({ access: "view", expiresInHours: 2 });
    const unlimited = await link({ access: "view" });
    const a = await connect(first.token, "First"); await a.next();
    const b = await connect(second.token, "Second"); await b.next();
    const u = await connect(unlimited.token, "Unlimited"); await u.next();
    const editor = (await requestAs(owner, `/api/scenes/${scene.id}/live`, { headers: { Upgrade: "websocket" } })).webSocket!;
    editor.accept();
    const aClosed = new Promise<number>(r => a.ws.addEventListener("close", e => r(e.code), { once: true }));
    const bClosed = new Promise<number>(r => b.ws.addEventListener("close", e => r(e.code), { once: true }));
    const stub = env.SCENE_GRAPH.get(env.SCENE_GRAPH.idFromName(scene.id));
    const deadlines = await env.DB.prepare("SELECT expires_at FROM review_links WHERE id IN (?,?) ORDER BY expires_at").bind(first.link.id, second.link.id).all<{expires_at: string}>();
    const [firstAt, secondAt] = deadlines.results.map(r => Date.parse(r.expires_at));
    expect(await runInDurableObject(stub, (_, state) => state.storage.getAlarm())).toBe(firstAt);
    await evictDurableObject(stub);
    const clock = vi.spyOn(Date, "now").mockReturnValue(firstAt + 1);
    try {
      expect(await runDurableObjectAlarm(stub)).toBe(true);
      expect(await aClosed).toBe(4403);
      expect(b.ws.readyState).toBe(WebSocket.OPEN);
      expect(await runInDurableObject(stub, (_, state) => state.storage.getAlarm())).toBe(secondAt);
      clock.mockReturnValue(secondAt + 1);
      expect(await runDurableObjectAlarm(stub)).toBe(true);
      expect(await bClosed).toBe(4403);
      expect(await runInDurableObject(stub, (_, state) => state.storage.getAlarm())).toBeNull();
      expect(u.ws.readyState).toBe(WebSocket.OPEN);
      expect(editor.readyState).toBe(WebSocket.OPEN);
    } finally { clock.mockRestore(); a.ws.close(1000); b.ws.close(1000); u.ws.close(1000); editor.close(1000); }
  });

  it.each([null, 1])("bounds password socket access by the earlier link/grant deadline (link hours: %s)", async (hours) => {
    const protectedLink = await link({ access: "view", password: "door", ...(hours === null ? {} : { expiresInHours: hours }) });
    const grant = await signGrant(env.SESSION_SECRET, protectedLink.link.id);
    const reviewer = await connect(protectedLink.token, "Password", grant.grant); await reviewer.next();
    const closed = new Promise<number>(r => reviewer.ws.addEventListener("close", e => r(e.code), { once: true }));
    const stub = env.SCENE_GRAPH.get(env.SCENE_GRAPH.idFromName(scene.id));
    const row = await env.DB.prepare("SELECT expires_at FROM review_links WHERE id=?").bind(protectedLink.link.id).first<{expires_at: string|null}>();
    const deadline = hours === null ? Date.parse(grant.expiresAt) : Date.parse(row!.expires_at!);
    expect(await runInDurableObject(stub, (_, state) => state.storage.getAlarm())).toBe(deadline);
    const clock = vi.spyOn(Date, "now").mockReturnValue(deadline + 1);
    try {
      expect((await request(`/api/review/${protectedLink.token}?grant=${grant.grant}`)).status).toBe(hours === null ? 401 : 410);
      expect(await runDurableObjectAlarm(stub)).toBe(true);
      expect(await closed).toBe(4403);
    } finally { clock.mockRestore(); reviewer.ws.close(1000); }
  });

  it("keeps an unlocked link open across a SESSION_SECRET rotation only while the previous secret is set", async () => {
    const protectedLink = await link({ access: "view", password: "door" });
    const old = await signGrant("the-secret-before-rotation", protectedLink.link.id);
    const forged = await signGrant("a-secret-never-configured", protectedLink.link.id);
    const open = async (grant: string) => (await request(`/api/review/${protectedLink.token}`, { headers: { "X-Review-Grant": grant } })).status;
    const rotating = env as unknown as { SESSION_SECRET_PREVIOUS?: string };
    expect(await open(old.grant)).toBe(401);
    rotating.SESSION_SECRET_PREVIOUS = "the-secret-before-rotation";
    try {
      expect(await open(old.grant)).toBe(200);
      expect(await open(forged.grant)).toBe(401);
      expect(await open((await signGrant(env.SESSION_SECRET, protectedLink.link.id)).grant)).toBe(200);
    } finally { delete rotating.SESSION_SECRET_PREVIOUS; }
    expect(await open(old.grant)).toBe(401);
  });

  it("refuses outgoing presence to an expired grant while a newer reviewer stays connected", async () => {
    const protectedLink = await link({ access: "view", password: "door" });
    const oldGrant = await signGrant(env.SESSION_SECRET, protectedLink.link.id, Date.now() - 12 * 3600_000 + 60_000);
    const newGrant = await signGrant(env.SESSION_SECRET, protectedLink.link.id);
    const old = await connect(protectedLink.token, "Old", oldGrant.grant); await old.next();
    const current = await connect(protectedLink.token, "Current", newGrant.grant); await current.next(); await old.next();
    const closed = new Promise<number>(r => old.ws.addEventListener("close", e => r(e.code), { once: true }));
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.parse(oldGrant.expiresAt) + 1);
    try {
      current.ws.send(JSON.stringify({ type: "presence", name: "Still authorized" }));
      expect(await closed).toBe(4403);
      expect(await current.next()).toMatchObject({ type: "leave" });
      expect(current.ws.readyState).toBe(WebSocket.OPEN);
    } finally { clock.mockRestore(); old.ws.close(1000); current.ws.close(1000); }
  });

  it("requires a legacy socket to reauthenticate while preserving a current unlimited lease", async () => {
    const unlimited = await link({ access: "view" });
    const legacy = await connect(unlimited.token, "Legacy"); await legacy.next();
    const current = await connect(unlimited.token, "Current"); await current.next(); await legacy.next();
    const closed = new Promise<number>(r => legacy.ws.addEventListener("close", e => r(e.code), { once: true }));
    const stub = env.SCENE_GRAPH.get(env.SCENE_GRAPH.idFromName(scene.id));
    await runInDurableObject(stub, (_, state) => {
      for (const socket of state.getWebSockets()) {
        const attachment = socket.deserializeAttachment();
        if (attachment.name === "Legacy") { delete attachment.reviewExpiresAt; socket.serializeAttachment(attachment); }
      }
    });
    await evictDurableObject(stub);
    try {
      expect((await requestAs(owner, `/api/scenes/${scene.id}`)).status).toBe(200);
      expect(await closed).toBe(4403);
      expect(current.ws.readyState).toBe(WebSocket.OPEN);
    } finally { legacy.ws.close(1000); current.ws.close(1000); }
  });

  it("cancels the deadline when its last reviewer leaves", async () => {
    const expiring = await link({ access: "view", expiresInHours: 1 });
    const reviewer = await connect(expiring.token, "Leaving"); await reviewer.next();
    const stub = env.SCENE_GRAPH.get(env.SCENE_GRAPH.idFromName(scene.id));
    expect(await runInDurableObject(stub, (_, state) => state.storage.getAlarm())).not.toBeNull();
    reviewer.ws.close(1000);
    await expect.poll(() => runInDurableObject(stub, (_, state) => state.storage.getAlarm())).toBeNull();
  });

  it.each(["revoke", "delete scene"])("clears a reviewer deadline on %s", async (action) => {
    const expiring = await link({ access: "view", expiresInHours: 1 });
    const reviewer = await connect(expiring.token, "Closing"); await reviewer.next();
    const closed = new Promise<number>(r => reviewer.ws.addEventListener("close", e => r(e.code), { once: true }));
    const stub = env.SCENE_GRAPH.get(env.SCENE_GRAPH.idFromName(scene.id));
    expect(await runInDurableObject(stub, (_, state) => state.storage.getAlarm())).not.toBeNull();
    try {
      const response = await requestAs(owner, action === "revoke" ? `/api/review-links/${expiring.link.id}` : `/api/scenes/${scene.id}`, { method: "DELETE" });
      expect(response.status).toBe(204);
      expect(await closed).toBe(4403);
      expect(await runInDurableObject(stub, (_, state) => state.storage.getAlarm())).toBeNull();
    } finally { reviewer.ws.close(1000); }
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
