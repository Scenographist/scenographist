/** #548: a coordinator that lost its data must not look like a scene nobody edited. */
import { env, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { json, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";
import { getScene, primitive } from "./scene-fixtures";
import { sweepRevocations } from "../services/withdrawals";
import { readRestoreRecords } from "../services/restore-records";
import { readRestoredState } from "../services/restored-state";
import { fromRecords } from "../../scripts/drills/recovery-records";
import maintenance, { type MaintenanceEnv } from "../maintenance";
import { sha256Hex } from "../../shared/export/take-publication";

let user: TestUser;
beforeEach(async () => {
  await resetDatabase();
  user = await registerUser("evidence@example.test");
  env.WITHDRAWAL_RECORD = "on";
  await sweepRevocations(env, Date.now());
});
afterEach(() => { env.WITHDRAWAL_RECORD = "off"; vi.restoreAllMocks(); });

/** Only created, never edited: at revision 0. The shared fixture's scenes have one edit. */
async function createScene(who: TestUser): Promise<{ id: string; projectId: string }> {
  const res = await requestAs(who, "/api/scenes/create", json("POST", {
    requestId: crypto.randomUUID(), project: { kind: "new", title: "Evidence", category: "stage-design" }, title: "Untouched", discipline: "stage",
  }));
  expect(res.status).toBe(201);
  return res.json();
}
const record = () => env.WITHDRAWAL_LOG.get(env.WITHDRAWAL_LOG.idFromName(user.id));
const coordinator = (scene: string) => env.SCENE_GRAPH.get(env.SCENE_GRAPH.idFromName(scene));
const PLACES: Record<string, number> = { one: -6, two: 0, three: 6 };
const edit = async (scene: string, id: string) => requestAs(user, `/api/scenes/${scene}/ops`, json("POST", {
  baseRevision: (await getScene(user, scene)).revision,
  ops: [{ type: "add", object: primitive("platform", id, { size: { width: 1, depth: 1, height: 1 }, position: { x: PLACES[id], y: 0.5, z: 0 } }) }],
}));
const forget = (stub: DurableObjectStub) => runInDurableObject(stub, (_, state) => state.storage.deleteAll());
/** Back up now, then `later`, close, and judge the records. */
async function judge(scene: { id: string; projectId: string }, later: () => Promise<unknown> = async () => {}, live?: D1Database) {
  const takenAt = new Date().toISOString(), { scenes } = await readRestoredState(env, user.id, scene.projectId);
  await later();
  const closedAt = new Date().toISOString();
  await sweepRevocations(env, Date.now());
  const out = fromRecords({ projectId: scene.projectId, revision: 0, sceneDigest: "", historyThrough: 0, media: [], grants: [] },
    { userId: user.id, takenAt, closedAt, revisionsKeptSince: takenAt }, await readRestoreRecords(env, user.id, scenes.map(s => s.id), live), scenes);
  return out.state === "read" ? out.sceneRevisions[scene.id] : out.missing;
}

describe("the list of edited scenes", () => {
  it("gets a scene once, at its first edit, and not when it is only created or read", async () => {
    const scene = await createScene(user), other = await createScene(user);
    await getScene(user, scene.id);
    expect(await record().editedScenes()).toEqual([]);
    expect((await edit(scene.id, "one")).status).toBe(200);
    expect(await record().editedScenes()).toEqual([scene.id]);
    const asked = vi.spyOn(env.WITHDRAWAL_LOG, "get");
    expect((await edit(scene.id, "two")).status).toBe(200);
    expect(asked).not.toHaveBeenCalled();
    expect((await readRestoreRecords(env, user.id, [scene.id, other.id])).registeredScenes).toEqual([scene.id]);
  });

  it("gets a scene that was first edited before recording was on, at its next edit", async () => {
    env.WITHDRAWAL_RECORD = "off";
    const scene = await createScene(user), asked = vi.spyOn(env.WITHDRAWAL_LOG, "get");
    expect((await edit(scene.id, "one")).status).toBe(200);
    expect(asked).not.toHaveBeenCalled();
    env.WITHDRAWAL_RECORD = "on";
    expect((await edit(scene.id, "two")).status).toBe(200);
    expect(await record().editedScenes()).toEqual([scene.id]);
  });

  it("refuses a first edit it cannot note, changes nothing, and takes the same edit later", async () => {
    const scene = await createScene(user);
    const down = vi.spyOn(env.WITHDRAWAL_LOG, "get").mockImplementation(() => { throw new Error("unavailable"); });
    vi.spyOn(console, "error").mockImplementation(() => {});
    const refused = await edit(scene.id, "one");
    expect([refused.status, await refused.json()]).toMatchObject([503, { error: expect.stringContaining("Nothing was changed") }]);
    down.mockRestore();
    expect((await getScene(user, scene.id)).revision).toBe(0);
    expect((await readRestoreRecords(env, user.id, [scene.id]))).toMatchObject({ issuedRevisions: { [scene.id]: null }, editedScenes: [], registeredScenes: [] });
    expect((await edit(scene.id, "one")).status).toBe(200);
    expect(await record().editedScenes()).toEqual([scene.id]);
  });
});

describe("a restore", () => {
  it("uses the backup's revision for a scene nobody edited", async () => {
    expect(await judge(await createScene(user))).toBe(0);
  });

  it("holds when the coordinator lost everything, for a scene edited before or only after the backup", async () => {
    const [before, after] = [await createScene(user), await createScene(user)];
    await edit(before.id, "one");
    const lost = (id: string) => `the highest revision of scene ${id}: it was edited while recording was on, and its coordinator has no number`;
    expect(await judge(before, () => forget(coordinator(before.id)))).toEqual([lost(before.id)]);
    // The backup has this one at 0, exactly as if it had never been edited.
    expect(await judge(after, async () => { await edit(after.id, "one"); await forget(coordinator(after.id)); })).toEqual([lost(after.id)]);
  });

  it("holds when a first edit was interrupted before its number was kept", async () => {
    const scene = await createScene(user);
    expect(await judge(scene, () => record().sceneEdited(scene.id))).toEqual([expect.stringContaining("its coordinator has no number")]);
    // The next edit settles it.
    await edit(scene.id, "one");
    expect(await judge(scene)).toBe(1);
  });

  it("holds when the account's record lost everything, even though it never held a deletion", async () => {
    const scene = await createScene(user);
    await edit(scene.id, "one");
    expect(await judge(scene, () => forget(record()))).toEqual([expect.stringContaining("a complete withdrawal record: its coordinator shows")]);
    expect(await judge(scene, async () => { await forget(record()); await forget(coordinator(scene.id)); }))
      .toEqual([expect.stringContaining("a complete withdrawal record: the backup shows")]);
  });

  it("holds when a coordinator went back in time but is still above the backup, while the replaced database can be read", async () => {
    const scene = await createScene(user);
    await edit(scene.id, "one");
    const back = async () => {
      for (const id of ["two", "three"]) expect((await edit(scene.id, id)).status).toBe(200);
      await runInDurableObject(coordinator(scene.id), (_, state) => { state.storage.sql.exec("UPDATE issued_revision SET revision = 2"); });
    };
    expect(await judge(scene, back, env.DB)).toEqual([`the highest revision of scene ${scene.id}: its coordinator says 2, below the replaced database's 3`]);
  });
});

describe("the maintenance Worker", () => {
  const token = "synthetic-maintenance-token-0123456789";
  const on = async (): Promise<MaintenanceEnv> => ({ WITHDRAWAL_LOG: env.WITHDRAWAL_LOG, SCENE_GRAPH: env.SCENE_GRAPH, LIVE_DB: env.DB,
    RESTORE_READS: "on", MAINTENANCE_TOKEN_SHA256: await sha256Hex(token) });
  const ask = (e: MaintenanceEnv, body: unknown, auth = `Bearer ${token}`, path = "/restore-records", method = "POST") =>
    maintenance.fetch(new Request(`https://maintenance${path}`, { method, headers: { Authorization: auth }, ...(method === "POST" ? { body: JSON.stringify(body) } : {}) }), e);

  it("answers nothing while off, without a token set, or with the wrong one, and touches no object", async () => {
    const e = await on(), get = vi.spyOn(env.WITHDRAWAL_LOG, "get"), scene = vi.spyOn(env.SCENE_GRAPH, "get"), body = { userId: user.id, sceneIds: [] };
    for (const RESTORE_READS of [undefined, "off", "ON", "true"]) expect((await ask({ ...e, RESTORE_READS }, body)).status).toBe(404);
    for (const MAINTENANCE_TOKEN_SHA256 of [undefined, "", token]) expect((await ask({ ...e, MAINTENANCE_TOKEN_SHA256 }, body)).status).toBe(401);
    for (const auth of ["", "Bearer ", `Bearer ${token}x`, `Basic ${token}`, "Bearer short"]) expect((await ask(e, body, auth)).status, auth).toBe(401);
    expect((await ask(e, body, undefined, "/other")).status).toBe(404);
    expect((await ask(e, body, undefined, undefined, "GET")).status).toBe(404);
    for (const bad of [null, {}, { userId: user.id }, { ...body, more: 1 }, { userId: "a/b", sceneIds: [] }, { userId: user.id, sceneIds: Array(501).fill("s") }])
      expect((await ask(e, bad)).status).toBe(400);
    expect(get).not.toHaveBeenCalled();
    expect(scene).not.toHaveBeenCalled();
  });

  it("raises a scene's highest revision only when that is switched on too, and never lowers it", async () => {
    const scene = await createScene(user), e = await on(), raise = (env: MaintenanceEnv, revision: unknown) => ask(env, { sceneRevisions: { [scene.id]: revision } }, undefined, "/raise-revisions");
    await edit(scene.id, "one");
    for (const RESTORE_RAISES of [undefined, "off", "true"]) expect((await raise({ ...e, RESTORE_RAISES }, 9)).status).toBe(404);
    expect((await raise({ ...e, RESTORE_READS: "off", RESTORE_RAISES: "on" }, 9)).status).toBe(404);
    const both = { ...e, RESTORE_RAISES: "on" };
    for (const bad of [-1, 1.5, "9", null]) expect((await raise(both, bad)).status).toBe(400);
    expect((await ask(both, { sceneRevisions: { [scene.id]: 9 } }, "Bearer wrong", "/raise-revisions")).status).toBe(401);
    const issued = async () => (await readRestoreRecords(env, user.id, [scene.id])).issuedRevisions[scene.id];
    expect(await issued()).toBe(1);
    expect((await raise(both, 9)).status).toBe(200);
    expect(await issued()).toBe(9);
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await raise(both, 8)).status).toBe(503);
    expect(await issued()).toBe(9);
  });

  it("answers with the live records, and with nothing when one part cannot be read", async () => {
    const scene = await createScene(user);
    await edit(scene.id, "one");
    const res = await ask(await on(), { userId: user.id, sceneIds: [scene.id] });
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.json()).toMatchObject({ issuedRevisions: { [scene.id]: 1 }, editedScenes: [scene.id], registeredScenes: [scene.id],
      liveRevisions: { [scene.id]: 1 }, coverage: { since: expect.any(String) }, history: { entries: [] } });
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(env.SCENE_GRAPH, "get").mockImplementation(() => ({ fetch: async () => new Response(null, { status: 500 }) }) as unknown as DurableObjectStub);
    const failed = await ask(await on(), { userId: user.id, sceneIds: [scene.id] });
    expect([failed.status, Object.keys(await failed.json() as object)]).toEqual([503, ["error"]]);
  });
});
