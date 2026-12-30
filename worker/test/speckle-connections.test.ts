/**
 * #1124: the Speckle import routes over their D1 stores and the scene's real
 * write path, with the synthetic fixture and a fake client. No network.
 */
import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import fixture from "../../docs/contracts/speckle-import.v1.fixture.json";
import { exchangeReceiptSchema, importPreviewSchema } from "../../shared/connect-contract";
import type { Scene } from "../../shared/scene";
import { appliedVersion, importedObjects, type SpeckleObject } from "../../shared/speckle-mapping";
import type { Env } from "../env";
import { createApp } from "../index";
import type { SpeckleReadClient, SpeckleVersionInfo } from "../services/speckle-import";
import { sweepPreviews } from "../services/speckle-store";
import { TEST_ORIGIN, json, registerUser, resetDatabase, setPlanValue, type TestUser } from "./helpers";
import { createScene, edit, getScene, primitive } from "./scene-fixtures";

type Version = { info: SpeckleVersionInfo; closure: SpeckleObject[] };
const V1 = fixture.versions.v1 as unknown as Version;
const V2 = fixture.versions.v2 as unknown as Version;
const MODEL = { host: fixture.host, projectId: fixture.projectId, modelId: fixture.modelId };
const KEY = btoa("k".repeat(32));
const TOKEN = "synthetic-read-token-0001";

const reads: string[] = [];
const tokens: (string | null)[] = [];
const fake: SpeckleReadClient = {
  async getVersion(ref) { reads.push(ref.versionId); return [V1, V2].find((v) => v.info.id === ref.versionId)?.info ?? null; },
  async getObjectClosure(_ref, id) { return structuredClone([V1, V2].find((v) => v.info.referencedObject === id)!.closure); },
};
/** A new app each time: nothing may depend on what an earlier one remembers. */
function call(user: TestUser, path: string, init: RequestInit = {}, over: Partial<Env> = {}) {
  const on = Object.create(env, Object.fromEntries(Object.entries({
    SPECKLE_IMPORT_ENABLED: "on", SPECKLE_ALLOWED_HOSTS: fixture.host, CONNECTOR_TOKEN_KEY: KEY, ...over,
  }).map(([k, value]) => [k, { value }]))) as Env;
  const headers = new Headers(init.headers);
  headers.set("Cookie", user.cookie);
  headers.set("cf-connecting-ip", crypto.randomUUID());
  return createApp(undefined, {}, undefined, (_env, token) => { tokens.push(token); return fake; })
    .fetch(new Request(TEST_ORIGIN + path, { ...init, headers }), on);
}
const body = async (res: Response, status: number) => {
  const text = await res.text();
  expect(res.status, text).toBe(status);
  return text ? JSON.parse(text) : null;
};
const select = (v: Version) => ({ projectId: MODEL.projectId, modelId: MODEL.modelId, versionId: v.info.id, originOffset: fixture.placement.originOffset });

let user: TestUser, other: TestUser, scene: Scene;
beforeEach(async () => {
  await resetDatabase();
  reads.length = tokens.length = 0;
  user = await registerUser("speckle-routes@example.com");
  other = await registerUser("speckle-routes-other@example.com");
  scene = await createScene(user, { bounds: fixture.scene.bounds });
});
const connect = async (over: object = {}) =>
  (await body(await call(user, "/api/connections", json("POST", { connector: "speckle", label: "Venue model", host: fixture.host, ...over })), 201)) as { connectionId: string };
const preview = (id: string, v: Version, over: object = {}, as = user) =>
  call(as, `/api/connections/${id}/previews`, json("POST", { sceneId: scene.id, ...select(v), ...over }));
const decide = (id: string, previewId: string, decision = "accept", as = user) =>
  call(as, `/api/connections/${id}/previews/${previewId}/decision`, json("POST", { decision }));
const count = async (table: string) => (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>())!.n;

describe("while SPECKLE_IMPORT_ENABLED is off", () => {
  it("every route answers 503 connector_disabled and reads nothing, but a connection can still be revoked", async () => {
    const { connectionId } = await connect({ token: TOKEN });
    for (const value of [undefined, "off", "true"]) {
      const off = { SPECKLE_IMPORT_ENABLED: value };
      for (const [path, init] of [
        ["/api/connections", {}],
        ["/api/connections", json("POST", { connector: "speckle", label: "x", host: fixture.host })],
        [`/api/connections/${connectionId}/previews`, json("POST", { sceneId: scene.id, ...select(V1) })],
        [`/api/connections/${connectionId}/previews/prv_x/decision`, json("POST", { decision: "accept" })],
      ] as [string, RequestInit][])
        expect((await body(await call(user, path, init, off), 503)).details, path).toEqual({ reason: "connector_disabled" });
    }
    expect(reads).toEqual([]);
    expect((await call(user, `/api/connections/${connectionId}`, { method: "DELETE" }, { SPECKLE_IMPORT_ENABLED: undefined })).status).toBe(204);
    expect(await env.DB.prepare("SELECT token_ciphertext FROM connector_connections").first()).toEqual({ token_ciphertext: null });
  });
});

describe("preview and accept", () => {
  it("writes the scene and a receipt only after accept, once, and imports a newer version as a diff", async () => {
    expect((await edit(user, scene.id, [{ type: "add", object: primitive("platform", "deck", { position: { x: -10, y: 0.5, z: 0 } }) }])).status).toBe(200);
    const { connectionId } = await connect();
    const p1 = await body(await preview(connectionId, V1), 201);
    importPreviewSchema.parse(p1.preview);
    expect(p1.preview).toMatchObject({ baseRevision: 2, summary: fixture.expected.v1.summary, alreadyApplied: false });
    expect(p1.skipped).toMatchObject({ count: 2, elements: fixture.expected.v1.skipped });
    expect((await getScene(user, scene.id)).revision).toBe(2);
    expect(await count("connector_receipts")).toBe(0);

    const a1 = await body(await decide(connectionId, p1.preview.previewId), 200);
    expect(a1).toMatchObject({ status: "applied", receipt: { status: "applied", revision: 3 } });
    let held = await getScene(user, scene.id);
    expect(importedObjects(held, MODEL).size).toBe(3);
    expect(held.objects.some((o) => o.id === "deck")).toBe(true);
    // Taken once.
    await body(await decide(connectionId, p1.preview.previewId), 404);
    expect((await getScene(user, scene.id)).revision).toBe(3);

    const again = await body(await preview(connectionId, V1), 201);
    expect(again.preview.alreadyApplied).toBe(true);
    expect(await body(await decide(connectionId, again.preview.previewId), 200)).toMatchObject({ status: "unchanged" });

    const p2 = await body(await preview(connectionId, V2), 201);
    expect(p2.preview.summary).toEqual(fixture.expected.v2AfterV1.summary);
    const a2 = await body(await decide(connectionId, p2.preview.previewId), 200);
    held = await getScene(user, scene.id);
    expect(held.revision).toBe(4);
    expect(appliedVersion(held, MODEL)).toMatchObject({ versionId: V2.info.id, exchangeId: a2.receipt.exchangeId });

    // Every call above used its own app, so the receipts and the last exchange come from D1.
    const { results } = await env.DB.prepare("SELECT status, receipt FROM connector_receipts ORDER BY at, rowid").all<{ status: string; receipt: string }>();
    expect(results.map((r) => r.status)).toEqual(["applied", "unchanged", "applied"]);
    for (const r of results) exchangeReceiptSchema.parse(JSON.parse(r.receipt));
    const list = await body(await call(user, "/api/connections"), 200);
    expect(list.connections).toMatchObject([{ connectionId, label: "Venue model", host: fixture.host, hasToken: false,
      lastSuccessfulExchange: { exchangeId: a2.receipt.exchangeId, source: { versionId: V2.info.id } } }]);
  });

  it("two answers at once to one preview apply it once", async () => {
    const { connectionId } = await connect();
    const { preview: p } = await body(await preview(connectionId, V1), 201);
    const statuses = (await Promise.all([decide(connectionId, p.previewId), decide(connectionId, p.previewId)])).map((r) => r.status);
    expect(statuses.sort()).toEqual([200, 404]);
    expect((await getScene(user, scene.id)).revision).toBe(2);
  });

  it("declining writes nothing; a scene that moved on refuses the preview and says its revision", async () => {
    const { connectionId } = await connect();
    const first = await body(await preview(connectionId, V1), 201);
    expect(await body(await decide(connectionId, first.preview.previewId, "decline"), 200)).toEqual({ status: "declined" });
    const second = await body(await preview(connectionId, V1), 201);
    expect((await edit(user, scene.id, [{ type: "add", object: primitive("platform", "deck") }])).status).toBe(200);
    const stale = await body(await decide(connectionId, second.preview.previewId), 409);
    expect(stale.details).toMatchObject({ reason: "preview_stale", currentRevision: 2 });
    expect((await getScene(user, scene.id)).objects.map((o) => o.id)).toEqual(["deck"]);
  });

  it("keeps one open preview per scene, and the sweep removes expired ones only", async () => {
    const { connectionId } = await connect();
    const first = await body(await preview(connectionId, V1), 201);
    await body(await preview(connectionId, V2), 201);
    expect(await count("connector_previews")).toBe(1);
    await body(await decide(connectionId, first.preview.previewId), 404);
    await sweepPreviews(env, Date.now());
    expect(await count("connector_previews")).toBe(1);
    await sweepPreviews(env, Date.now() + 16 * 60_000);
    expect(await count("connector_previews")).toBe(0);
  });

  it("refuses 'latest', a scene outside the connection and a server that is not approved, before any read", async () => {
    const project = await createScene(user, { title: "Another" });
    const { connectionId } = await connect({ sceneId: scene.id });
    expect((await body(await preview(connectionId, V1, { versionId: "latest" }), 400)).details.reason).toBe("version_not_selected");
    await body(await preview(connectionId, V1, { sceneId: project.id }), 404);
    const elsewhere = await call(user, "/api/connections", json("POST", { connector: "speckle", label: "x", host: "other.example.test" }));
    expect((await body(elsewhere, 503)).details.reason).toBe("host_not_allowed");
    const removed = await call(user, `/api/connections/${connectionId}/previews`, json("POST", { sceneId: scene.id, ...select(V1) }), { SPECKLE_ALLOWED_HOSTS: "" });
    expect((await body(removed, 503)).details.reason).toBe("host_not_allowed");
    expect(reads).toEqual([]);
  });
});

describe("ownership, tokens and revocation", () => {
  it("another account gets 404 for the connection, its previews and its scopes, and an empty list", async () => {
    const { connectionId } = await connect();
    const { preview: p } = await body(await preview(connectionId, V1), 201);
    await body(await preview(connectionId, V1, {}, other), 404);
    await body(await decide(connectionId, p.previewId, "accept", other), 404);
    // Nor can they use it for a scene of their own.
    const theirs = await createScene(other, { bounds: fixture.scene.bounds });
    reads.length = 0;
    await body(await preview(connectionId, V1, { sceneId: theirs.id }, other), 404);
    expect(reads).toEqual([]);
    expect((await call(other, `/api/connections/${connectionId}`, { method: "DELETE" })).status).toBe(404);
    for (const scope of [{ projectId: scene.projectId }, { sceneId: scene.id }])
      await body(await call(other, "/api/connections", json("POST", { connector: "speckle", label: "x", host: fixture.host, ...scope })), 404);
    // Their own connection cannot reach the scene or the preview either.
    const mine = await body(await call(other, "/api/connections", json("POST", { connector: "speckle", label: "mine", host: fixture.host })), 201);
    await body(await preview(mine.connectionId, V1, {}, other), 404);
    await body(await decide(mine.connectionId, p.previewId, "accept", other), 404);
    expect((await body(await call(other, "/api/connections"), 200)).connections).toHaveLength(1);
    expect(await body(await decide(connectionId, p.previewId), 200)).toMatchObject({ status: "applied" });
  });

  it("stores the token encrypted, sends it to the reader and never returns it", async () => {
    const created = await call(user, "/api/connections", json("POST", { connector: "speckle", label: "Private", host: fixture.host, token: TOKEN }));
    const text = await created.clone().text();
    const { connectionId } = await body(created, 201);
    const row = (await env.DB.prepare("SELECT * FROM connector_connections WHERE id = ?").bind(connectionId).first<{ token_ciphertext: string }>())!;
    expect(row.token_ciphertext).toMatch(/^v1\./);
    const answered = await preview(connectionId, V1);
    const shown = [text, JSON.stringify(row), await (await call(user, "/api/connections")).text(), await answered.text()].join("\n");
    expect(shown).not.toContain(TOKEN);
    expect(text).not.toContain(row.token_ciphertext);
    expect(text).toContain('"hasToken":true');
    expect(tokens).toEqual([TOKEN]);

    // Copied to another connection, or read with another key, it does not open.
    const second = await connect();
    await env.DB.prepare("UPDATE connector_connections SET token_ciphertext = ? WHERE id = ?").bind(row.token_ciphertext, second.connectionId).run();
    expect((await body(await preview(second.connectionId, V1), 503)).details.reason).toBe("token_unreadable");
    const rekeyed = await call(user, `/api/connections/${connectionId}/previews`, json("POST", { sceneId: scene.id, ...select(V1) }), { CONNECTOR_TOKEN_KEY: btoa("z".repeat(32)) });
    expect((await body(rekeyed, 503)).details.reason).toBe("token_unreadable");
    expect(tokens).toEqual([TOKEN]);
  });

  it("without a usable key, a token is refused with 503 and nothing is saved", async () => {
    for (const key of [undefined, "", "short", btoa("k".repeat(16)), "%%%"]) {
      const res = await call(user, "/api/connections", json("POST", { connector: "speckle", label: "x", host: fixture.host, token: TOKEN }), { CONNECTOR_TOKEN_KEY: key });
      expect((await body(res, 503)).details).toEqual({ reason: "token_storage_unavailable" });
    }
    expect(await count("connector_connections")).toBe(0);
  });

  it("a revoked connection forgets its token and previews, starts nothing, and keeps its receipts", async () => {
    const { connectionId } = await connect({ token: TOKEN });
    const applied = await body(await preview(connectionId, V1), 201);
    await body(await decide(connectionId, applied.preview.previewId), 200);
    const open = await body(await preview(connectionId, V2), 201);
    reads.length = 0;
    expect((await call(user, `/api/connections/${connectionId}`, { method: "DELETE" })).status).toBe(204);
    expect(await env.DB.prepare("SELECT token_ciphertext FROM connector_connections").first()).toEqual({ token_ciphertext: null });
    await body(await decide(connectionId, open.preview.previewId), 404);
    expect((await body(await preview(connectionId, V2), 401)).details.reason).toBe("connection_revoked");
    expect(reads).toEqual([]);
    const { connections } = await body(await call(user, "/api/connections"), 200);
    expect(connections[0]).toMatchObject({ hasToken: false, lastSuccessfulExchange: { source: { versionId: V1.info.id } } });
    expect(connections[0].revokedAt).toBeTruthy();
    expect((await getScene(user, scene.id)).revision).toBe(2);
  });
});

describe("a plan without other apps", () => {
  it("adds no connection and reads no version, but can finish or end what it has", async () => {
    const { connectionId } = await connect({ token: TOKEN });
    const open = await body(await preview(connectionId, V1), 201);
    reads.length = tokens.length = 0;
    const back = setPlanValue("concept", "connector.kinds", ["blender"]);
    try {
      const refusal = { reason: "not_included", entitlement: "connector.kinds", plan: "concept" };
      expect((await body(await call(user, "/api/connections", json("POST", { connector: "speckle", label: "Second", host: fixture.host })), 403)).details).toMatchObject(refusal);
      expect((await body(await preview(connectionId, V2), 403)).details).toMatchObject(refusal);
      expect([reads, tokens, await count("connector_connections"), await count("connector_previews")]).toEqual([[], [], 1, 1]);
      expect(await body(await decide(connectionId, open.preview.previewId), 200)).toMatchObject({ status: "applied" });
      expect((await call(user, `/api/connections/${connectionId}`, { method: "DELETE" })).status).toBe(204);
      setPlanValue("concept", "connector.kinds", ["other"]);
      await connect();
    } finally { back(); }
  });
});
