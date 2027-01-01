/**
 * #1126: the Live link exchange through the real MCP endpoint, routes, D1 and
 * the scene's write path. Synthetic scenes; the "tool" is this test, so nothing
 * here shows that Blender, Unreal Engine or Unity does any of it.
 */
import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SceneLog } from "../../shared/scene";
import { handleExportMessage } from "../services/export/handler";
import * as sceneService from "../services/scene";
import { json, registerUser, requestAs, requestWithBearer, resetDatabase, type TestUser } from "./helpers";
import { createScene, edit, getScene, primitive } from "./scene-fixtures";

let user: TestUser, other: TestUser, sceneId: string, token: { id: string; token: string };

const read = async (res: Response, status = 200) => {
  const text = await res.text();
  expect(res.status, text).toBe(status);
  return JSON.parse(text);
};
const makeToken = async (over: object = {}, as = user) =>
  (await read(await requestAs(as, "/api/tokens", json("POST", { label: "Synthetic tool", clientKind: "blender", ...over })), 201)) as { id: string; token: string };
async function tool(name: string, args: object, secret = token.token) {
  const res = await requestWithBearer(secret, "/api/mcp", json("POST", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }));
  const { result, error } = await read(res);
  return { failed: !!result?.isError || !!error, value: (result?.structuredContent ?? error) as any };
}
const link = async (id = token.id) =>
  (await read(await requestAs(user, `/api/live-links?sceneId=${sceneId}`))).clients.find((c: { id: string }) => c.id === id);
const push = (id = token.id, as = user) => requestAs(as, `/api/live-links/${id}/push`, json("POST", { sceneId }));
const pull = async (id = token.id) => read(await requestAs(user, `/api/live-links/${id}/pull`, json("POST", { sceneId })));
const accept = (id: string, body: object, as = user) => requestAs(as, `/api/live-links/changes/${id}/accept`, json("POST", body));
const reject = (id: string, as = user) => requestAs(as, `/api/live-links/changes/${id}/reject`, json("POST", {}));
const move = (id: string, x: number) => ({ type: "move", id, position: { x, y: 0.5, z: 0 } });
const revision = async () => (await getScene(user, sceneId)).revision;
const at = async (id: string) => (await getScene(user, sceneId)).objects.find((o) => o.id === id);

beforeEach(async () => {
  vi.restoreAllMocks();
  await resetDatabase();
  user = await registerUser("live-exchange@example.test");
  other = await registerUser("live-exchange-other@example.test");
  sceneId = (await createScene(user, { title: "Main stage" })).id;
  expect((await edit(user, sceneId, [
    { type: "add", object: primitive("platform", "deck", { name: "Deck", position: { x: 0, y: 0.5, z: 0 } }) },
    { type: "add", object: primitive("platform", "riser", { name: "Riser", position: { x: 5, y: 0.5, z: 0 } }) },
  ])).status).toBe(200);
  token = await makeToken();
});

/** Publish the scene as it is now, the way the app does, and return the digest a tool would hold. */
async function publish() {
  const { id: takeId } = await read(await requestAs(user, `/api/scenes/${sceneId}/takes`, json("POST", { name: "Sent" })), 201);
  const { id: packageId } = await read(await requestAs(user, `/api/scenes/${sceneId}/exports`, json("POST", { kind: "engine", options: { takeId } })), 202);
  const { results } = await env.DB.prepare("SELECT id FROM export_files WHERE package_id = ?").bind(packageId).all<{ id: string }>();
  for (const f of results) await handleExportMessage({ kind: "export", packageId, fileId: f.id }, env);
  await handleExportMessage({ kind: "export", packageId, final: true }, env);
  return (await read(await requestAs(user, `/api/takes/${takeId}/publication`, json("POST", {})), 201)).digest as string;
}
const observe = (id: string, properties: object) => ({ sourceId: id, occurrenceId: id, action: "observe", properties });
const document = (sentDigest: string, objects: object[]) => ({
  format: "scenographist.external-return/1", sentDigest, mode: "editable", frame: "metres-y-up-right-xyz", objects,
});
const ready = (change: any) => change.findings.filter((f: any) => f.ready).map((f: any) => ({ id: f.occurrenceId, field: f.field }));

describe("changes going out", () => {
  it("counts what the link has not read from the scene's log, and reading them clears it", async () => {
    await tool("get_scene", { sceneId });
    expect(await link()).toMatchObject({ pendingOut: 0, state: "connected" });
    expect((await edit(user, sceneId, [move("deck", 1)])).status).toBe(200);
    expect((await edit(user, sceneId, [move("riser", 6)])).status).toBe(200);
    expect(await link()).toMatchObject({ pendingOut: 2, resync: false, state: "out of sync", receiver: null });

    const offered = await read(await push());
    expect(offered).toMatchObject({ status: "waiting", pending: 2, revision: await revision(), resync: false });
    expect(offered.objects).toEqual([{ objectId: "deck", objectName: "Deck", inScene: true }, { objectId: "riser", objectName: "Riser", inScene: true }]);
    // Offering is not delivering.
    expect(await link()).toMatchObject({ pendingOut: 2, receiver: { offeredRevision: offered.revision, read: false, reportedResult: null } });
    expect((await tool("list_scenes", {})).value.scenes[0].pushedRevision).toBe(offered.revision);

    // Without `since`, the feed starts at this link's last read.
    const { value } = await tool("changes_since", { sceneId });
    expect(value.batches.map((b: SceneLog) => b.ops[0])).toMatchObject([{ type: "move", id: "deck" }, { type: "move", id: "riser" }]);
    expect(await link()).toMatchObject({ pendingOut: 0, receiver: { read: true } });
    expect((await tool("list_scenes", {})).value.scenes[0]).not.toHaveProperty("pushedRevision");
    expect(await read(await push())).toMatchObject({ status: "up_to_date", pending: 0 });
  });

  it("says when the log no longer reaches back to the last read", async () => {
    await tool("get_scene", { sceneId });
    for (const x of [1, 2, 3]) expect((await edit(user, sceneId, [move("deck", x)])).status).toBe(200);
    await env.DB.prepare("DELETE FROM scene_operations WHERE scene_id = ? AND revision < ?").bind(sceneId, await revision()).run();
    expect(await link()).toMatchObject({ pendingOut: 3, resync: true });
    expect(await read(await push())).toMatchObject({ status: "waiting", pending: 3, resync: true, objects: [] });
  });

  it("needs a connection of this account that has read the scene and still has access", async () => {
    expect((await read(await push(), 409)).details).toEqual({ reason: "not_linked" });
    await tool("get_scene", { sceneId });
    expect((await push()).status).toBe(200);
    // Another tool has read nothing, and is not offered the changes in this one's place.
    const second = await makeToken();
    expect((await push(second.id)).status).toBe(409);
    expect((await push("tok_none")).status).toBe(404);
    expect((await push((await makeToken({}, other)).id)).status).toBe(404);
    expect((await push(token.id, other)).status).toBe(404);
    expect((await requestAs(user, `/api/tokens/${token.id}`, { method: "DELETE" })).status).toBe(204);
    expect((await push()).status).toBe(409);
  });

  it("keeps one record per receiver of what the tool reported, only about a revision it has read", async () => {
    const report = { sceneId, application: "Blender", version: "5.3.1", result: "partly" };
    const now = await revision();
    expect(await tool("report_changes", { ...report, revision: now })).toMatchObject({ failed: true, value: { details: { status: 409 } } });
    await tool("get_scene", { sceneId });
    expect((await tool("report_changes", { ...report, revision: now + 1 })).failed).toBe(true);
    expect((await tool("report_changes", { ...report, revision: now, result: "verified" })).failed).toBe(true);
    expect((await tool("report_changes", { ...report, revision: now })).value).toEqual({ recorded: true });
    expect((await link()).receiver).toMatchObject({ application: "Blender", applicationVersion: "5.3.1", reportedRevision: now, reportedResult: "partly", offeredRevision: null, read: false });
    // A second tool has its own record; a second report replaces the first.
    const unity = await makeToken({ clientKind: "unity" });
    await tool("get_scene", { sceneId }, unity.token);
    expect((await link(unity.id)).receiver).toBeNull();
    await tool("report_changes", { ...report, revision: now, result: "applied" });
    expect(await env.DB.prepare("SELECT COUNT(*) AS n, MAX(reported_result) AS r FROM live_link_receivers").first()).toEqual({ n: 1, r: "applied" });
    expect(await revision()).toBe(now);
  });
});

describe("changes coming back", () => {
  it("waits in the inbox, changes the scene only after accept, and is never stored or applied twice", async () => {
    const digest = await publish();
    const before = await getScene(user, sceneId);
    const returned = document(digest, [observe("deck", { position_m: { x: 2, y: 0.5, z: 1 }, name: "Deck B" })]);
    const first = (await tool("return_changes", { sceneId, document: returned })).value;
    expect(first).toMatchObject({ status: "waiting", repeated: false, applied: false });
    expect((await tool("return_changes", { sceneId, document: returned })).value).toMatchObject({ id: first.id, status: "waiting", repeated: true });
    expect(await getScene(user, sceneId)).toEqual(before);
    expect(await link()).toMatchObject({ pendingIn: 1, state: "out of sync" });
    const unity = await makeToken({ clientKind: "unity" });
    expect(await link(unity.id)).toMatchObject({ id: unity.id, pendingIn: 0 });
    expect((await pull(unity.id)).changes).toEqual([]);

    const view = await pull();
    expect(view).toMatchObject({ revision: before.revision, waiting: 1, changes: [{ id: first.id, takeName: "Sent", problem: null }] });
    expect(await getScene(user, sceneId)).toEqual(before);
    expect(ready(view.changes[0])).toEqual([{ id: "deck", field: "name" }, { id: "deck", field: "position_m" }]);
    // The riser was left out. That is not a deletion.
    expect(view.changes[0].findings).toContainEqual(expect.objectContaining({ occurrenceId: "riser", objectName: "Riser", ready: false, reason: "omitted_from_return" }));

    // The owner takes the position and keeps the name.
    const approval = { revision: view.revision, returnDigest: view.changes[0].returnDigest, changes: [{ id: "deck", field: "position_m" }] };
    const done = await read(await accept(first.id, approval));
    expect(done).toEqual({ status: "accepted", revision: before.revision + 1, repeated: false });
    expect(await at("deck")).toMatchObject({ name: "Deck", position: { x: 2, y: 0.5, z: 1 } });
    expect(await at("riser")).toBeDefined();
    const log = (await read(await requestAs(user, `/api/scenes/${sceneId}/ops?since=${before.revision}`))) as SceneLog[];
    expect(log).toMatchObject([{ source: "live-link", commandId: first.id }]);

    expect(await read(await accept(first.id, approval))).toEqual({ ...done, repeated: true });
    expect((await tool("return_changes", { sceneId, document: returned })).value).toMatchObject({ id: first.id, status: "accepted", repeated: true });
    expect(await revision()).toBe(before.revision + 1);
    expect(await link()).toMatchObject({ pendingIn: 0 });
    expect((await reject(first.id)).status).toBe(409);
  });

  it("recognises an accept whose answer was lost, and applies two accepts at once only once", async () => {
    const digest = await publish();
    const start = await revision();
    const { id } = (await tool("return_changes", { sceneId, document: document(digest, [observe("deck", { name: "Deck B" })]) })).value;
    const view = await pull();
    const approval = { revision: view.revision, returnDigest: view.changes[0].returnDigest, changes: ready(view.changes[0]) };
    const both = await Promise.all([accept(id, approval), accept(id, approval)]);
    for (const res of both) expect(await read(res)).toMatchObject({ status: "accepted", revision: start + 1 });
    // The edit landed; the row did not.
    await env.DB.prepare("UPDATE live_link_inbox SET status = 'waiting', applied_revision = NULL").run();
    expect(await read(await accept(id, approval))).toEqual({ status: "accepted", revision: start + 1, repeated: true });
    expect(await revision()).toBe(start + 1);
  });

  it("shows both sides of a conflict and cannot overwrite the scene with it", async () => {
    const digest = await publish();
    expect((await edit(user, sceneId, [move("deck", 3)])).status).toBe(200);
    const { id } = (await tool("return_changes", { sceneId, document: document(digest, [
      observe("deck", { position_m: { x: -3, y: 0.5, z: 0 } }), observe("riser", { name: "Riser B" }),
    ]) })).value;
    const view = await pull();
    expect(view.changes[0].findings).toContainEqual(expect.objectContaining({
      occurrenceId: "deck", objectName: "Deck", field: "position_m", state: "conflict", ready: false,
      before: { x: 0, y: 0.5, z: 0 }, current: { x: 3, y: 0.5, z: 0 }, returned: { x: -3, y: 0.5, z: 0 },
    }));
    const base = { revision: view.revision, returnDigest: view.changes[0].returnDigest };
    expect((await accept(id, { ...base, changes: [{ id: "deck", field: "position_m" }] })).status).toBe(422);
    expect((await accept(id, { ...base, changes: [{ id: "riser", field: "name" }, { id: "deck", field: "position_m" }] })).status).toBe(422);
    expect(await at("riser")).toMatchObject({ name: "Riser" });
    expect((await read(await accept(id, { ...base, changes: [{ id: "riser", field: "name" }] }))).status).toBe("accepted");
    expect(await at("deck")).toMatchObject({ position: { x: 3 } });
    expect(await at("riser")).toMatchObject({ name: "Riser B" });
  });

  it("refuses an answer given about an older scene, and an older return after a newer one was accepted", async () => {
    const digest = await publish();
    const older = (await tool("return_changes", { sceneId, document: document(digest, [observe("deck", { name: "First idea" })]) })).value.id;
    const newer = (await tool("return_changes", { sceneId, document: document(digest, [observe("deck", { name: "Second idea" })]) })).value.id;
    const seen = await pull();
    const approve = (view: any, id: string) => {
      const change = view.changes.find((c: any) => c.id === id);
      return { revision: view.revision, returnDigest: change.returnDigest, changes: [{ id: "deck", field: "name" }] };
    };
    expect((await accept(newer, approve(seen, newer))).status).toBe(200);
    // Compared before the newer one was accepted.
    expect((await read(await accept(older, approve(seen, older)), 409)).details).toEqual({ currentRevision: seen.revision + 1 });
    // Compared again, it is a conflict.
    const again = await pull();
    expect(again.changes[0]).toMatchObject({ id: older });
    expect((await accept(older, approve(again, older))).status).toBe(422);
    expect((await accept(older, { ...approve(again, older), returnDigest: "a".repeat(64) })).status).toBe(422);
    expect(await at("deck")).toMatchObject({ name: "Second idea" });
  });

  it("keeps the scene's revision check when an edit lands between the comparison and the write", async () => {
    const digest = await publish();
    const { id } = (await tool("return_changes", { sceneId, document: document(digest, [observe("deck", { name: "Deck B" })]) })).value;
    const view = await pull();
    const real = sceneService.writeScene;
    const raced = vi.spyOn(sceneService, "writeScene").mockImplementationOnce(async (...args) => {
      await real(env, user.id, sceneId, { baseRevision: view.revision, ops: [{ type: "rename", id: "deck", name: "Mine" }] }, "http", "drawn");
      return real(...args);
    });
    const res = await accept(id, { revision: view.revision, returnDigest: view.changes[0].returnDigest, changes: ready(view.changes[0]) });
    expect(raced).toHaveBeenCalled();
    expect((await read(res, 409)).details).toEqual({ currentRevision: view.revision + 1 });
    expect(await at("deck")).toMatchObject({ name: "Mine" });
    expect((await pull()).waiting).toBe(1);
  });

  it("holds an explicit deletion, and a rejected change stays rejected when it is sent again", async () => {
    const digest = await publish();
    const returned = document(digest, [{ sourceId: "deck", occurrenceId: "deck", action: "delete", properties: {} }]);
    const { id } = (await tool("return_changes", { sceneId, document: returned })).value;
    expect(ready((await pull()).changes[0])).toEqual([]);
    expect(await read(await reject(id))).toEqual({ status: "rejected" });
    expect(await read(await reject(id))).toEqual({ status: "rejected" });
    expect((await tool("return_changes", { sceneId, document: returned })).value).toMatchObject({ id, status: "rejected", repeated: true });
    expect(await link()).toMatchObject({ pendingIn: 0 });
    const approval = { revision: await revision(), returnDigest: "a".repeat(64), changes: [{ id: "deck", field: "name" }] };
    expect((await accept(id, approval)).status).toBe(409);
    expect(await at("deck")).toBeDefined();
  });

  it("takes only a document about a published take of that scene, from a token that may write there", async () => {
    const digest = await publish();
    const good = document(digest, [observe("deck", { name: "Deck B" })]);
    const send = (doc: unknown, secret?: string, scene = sceneId) => tool("return_changes", { sceneId: scene, document: doc }, secret);
    expect((await send({ ...good, sentDigest: "b".repeat(64) })).value.details.status).toBe(404);
    expect((await send({ ...good, frame: "z-up" })).value.details.status).toBe(400);
    expect((await send({ ...good, padding: "x".repeat(600_000) })).value.details.status).toBe(413);
    const second = await createScene(user, { title: "Other scene" });
    expect((await send(good, undefined, second.id)).value.details.status).toBe(404);
    expect((await send(good, (await makeToken({ sceneId: second.id })).token)).value.details.status).toBe(404);
    expect((await send(good, (await makeToken({ access: "read" })).token)).failed).toBe(true);
    expect((await send(good, (await makeToken({}, other)).token)).value.details.status).toBe(404);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM live_link_inbox").first()).toEqual({ n: 0 });

    // Another account cannot answer it; the owner still can after the token is revoked.
    const { id } = (await send(good)).value;
    const view = await pull();
    const approval = { revision: view.revision, returnDigest: view.changes[0].returnDigest, changes: ready(view.changes[0]) };
    expect((await accept(id, approval, other)).status).toBe(404);
    expect((await reject(id, other)).status).toBe(404);
    expect((await requestAs(other, `/api/live-links/${token.id}/pull`, json("POST", { sceneId }))).status).toBe(404);
    expect((await requestAs(user, `/api/tokens/${token.id}`, { method: "DELETE" })).status).toBe(204);
    expect(await link()).toMatchObject({ id: token.id, ended: true, pendingIn: 1, pendingOut: 0 });
    expect((await pull()).waiting).toBe(1);
    expect((await accept(id, approval)).status).toBe(200);
    // Nothing is left to answer, so the ended connection goes from the list.
    expect(await link()).toBeUndefined();
  });

  it("stops at 20 waiting changes, and a repeat of one of them is still recognised", async () => {
    const digest = await publish();
    const nth = (i: number) => document(digest, [observe("deck", { name: `Idea ${i}` })]);
    for (let i = 0; i < 20; i++) expect((await tool("return_changes", { sceneId, document: nth(i) })).failed).toBe(false);
    expect((await tool("return_changes", { sceneId, document: nth(20) })).value.details.status).toBe(409);
    expect((await tool("return_changes", { sceneId, document: nth(3) })).value).toMatchObject({ repeated: true });
    const view = await pull();
    expect(view.waiting).toBe(20);
    expect(view.changes).toHaveLength(10);
  });
});

it("a refused write keeps both sides for the owner, and tells the tool only which objects", async () => {
  await tool("get_scene", { sceneId });
  const base = await revision();
  expect((await edit(user, sceneId, [move("deck", 2)])).status).toBe(200);
  const refused = await tool("submit_ops", { sceneId, baseRevision: base, calls: [{ tool: "move", input: { id: "deck", position: { x: -2, y: 0.5, z: 0 } } }] });
  expect(refused.value.details.conflict).toEqual([{ objectId: "deck", objectName: "Deck" }]);
  expect((await link()).conflicts).toEqual([{ objectId: "deck", objectName: "Deck", fields: [
    { field: "position", scene: { x: 2, y: 0.5, z: 0 }, tool: { x: -2, y: 0.5, z: 0 } },
  ] }]);
});
