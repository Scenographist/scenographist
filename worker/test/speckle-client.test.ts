/**
 * #1125: the production Speckle reader against a stubbed fetch. It shows what
 * the reader sends and refuses, not that a real server answers this way.
 */
import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fixture from "../../docs/contracts/speckle-import.v1.fixture.json";
import type { SpeckleObject } from "../../shared/speckle-mapping";
import { readSourceVersion } from "../../shared/speckle-mapping";
import type { Env } from "../env";
import { createApp } from "../index";
import { createSpeckleClient } from "../services/speckle-client";
import type { SpeckleVersionInfo } from "../services/speckle-import";
import { TEST_ORIGIN, json, registerUser, resetDatabase } from "./helpers";
import { createScene, getScene } from "./scene-fixtures";

type Version = { info: SpeckleVersionInfo; closure: SpeckleObject[] };
const V1 = fixture.versions.v1 as unknown as Version;
const V2 = fixture.versions.v2 as unknown as Version;
const TOKEN = "synthetic-read-token-0002";
const ref = { host: fixture.host, projectId: fixture.projectId, modelId: fixture.modelId, versionId: V1.info.id };

const answer = (v: Version) => {
  const { projectId, modelId, ...version } = v.info;
  return { data: { project: { id: projectId, model: { id: modelId, version } } } };
};
/** A Speckle-shaped server for the fixture. */
const server = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input));
  if (url.pathname === "/graphql") {
    const { variables } = JSON.parse(String(init!.body)) as { variables: { versionId: string } };
    const v = [V1, V2].find((x) => x.info.id === variables.versionId);
    return Response.json(v ? answer(v) : { data: { project: { id: ref.projectId, model: { id: ref.modelId, version: null } } } });
  }
  return Response.json([V1, V2].find((v) => url.pathname.endsWith(`/${v.info.referencedObject}`))!.closure);
});
const client = (send: unknown, over = {}) =>
  createSpeckleClient({ allowedHosts: [fixture.host], token: TOKEN, fetch: send as typeof fetch, ...over });

beforeEach(() => { server.mockClear(); });
afterEach(() => { vi.unstubAllGlobals(); });

describe("what it sends", () => {
  it("makes two requests by exact id, over https to the approved host, with the token in one header", async () => {
    const c = client(server);
    expect(await c.getVersion(ref)).toEqual(V1.info);
    expect(await c.getObjectClosure(ref, V1.info.referencedObject)).toEqual(V1.closure);
    expect(server.mock.calls.map(([url]) => String(url))).toEqual([
      `https://${fixture.host}/graphql`, `https://${fixture.host}/objects/${fixture.projectId}/${V1.info.referencedObject}`,
    ]);
    for (const [url, init] of server.mock.calls) {
      expect(init).toMatchObject({ redirect: "manual", headers: { Authorization: `Bearer ${TOKEN}` } });
      expect(String(url) + String(init!.body ?? "")).not.toContain(TOKEN);
    }
    expect(JSON.parse(String(server.mock.calls[0][1]!.body)).variables).toEqual({ projectId: ref.projectId, modelId: ref.modelId, versionId: ref.versionId });
  });

  it("sends no Authorization header for a public model, and answers null for a version that is not there", async () => {
    expect(await client(server, { token: null }).getVersion({ ...ref, versionId: "9999999999" })).toBeNull();
    expect(server.mock.calls[0][1]!.headers).not.toHaveProperty("Authorization");
  });

  it("puts chunked vertices back together", async () => {
    const mesh = { id: "m1", speckle_type: "Objects.Geometry.Mesh", vertices: [{ speckle_type: "reference", referencedId: "c1" }, { speckle_type: "reference", referencedId: "c2" }] };
    const closure = [
      { id: "root", speckle_type: "Collection", units: "m", elements: [{ referencedId: "e1" }] },
      { id: "e1", speckle_type: "Wall", applicationId: "wall-1", name: "Wall", displayValue: [{ referencedId: "m1" }] }, mesh,
      { id: "c1", speckle_type: "DataChunk", data: [0, 0, 0, 4] }, { id: "c2", speckle_type: "DataChunk", data: [1, 3] },
    ];
    const read = readSourceVersion("root", await client(async () => Response.json(closure)).getObjectClosure(ref, "root"));
    expect(read).toMatchObject({ ok: true, read: { elements: [{ sourceId: "wall-1", max: { x: 4, y: 1, z: 3 } }] } });
    const lost = client(async () => Response.json([mesh]));
    await expect(lost.getObjectClosure(ref, "m1")).rejects.toMatchObject({ cause: "unreadable" });
  });
});

describe("what it refuses", () => {
  it("never contacts a host that is not on the list, or an id that is not one", async () => {
    const c = client(server);
    for (const host of ["evil.example.test", `${fixture.host}.evil.test`, `${fixture.host}:8443`, `x@${fixture.host}`, fixture.host.toUpperCase(), ""])
      await expect(c.getVersion({ ...ref, host })).rejects.toMatchObject({ cause: "host_not_allowed" });
    await expect(client(server, { allowedHosts: [] }).getVersion(ref)).rejects.toMatchObject({ cause: "host_not_allowed" });
    await expect(c.getVersion({ ...ref, versionId: "latest" })).rejects.toMatchObject({ cause: "unreadable" });
    for (const id of ["../secrets", "a/b", "a?b", ""]) await expect(c.getObjectClosure(ref, id)).rejects.toMatchObject({ cause: "unreadable" });
    expect(server).not.toHaveBeenCalled();
  });

  it("does not follow a redirect, to another host or its own", async () => {
    for (const to of ["https://evil.example.test/graphql", `https://${fixture.host}/login`]) {
      const send = vi.fn(async () => new Response(null, { status: 302, headers: { Location: to } }));
      await expect(client(send).getVersion(ref)).rejects.toMatchObject({ cause: "redirected" });
      expect(send).toHaveBeenCalledTimes(1);
    }
  });

  it("stops at the size limit, declared or not", async () => {
    let sent = 0;
    const endless = () => new ReadableStream<Uint8Array>({ pull(s) { sent += 1000; s.enqueue(new Uint8Array(1000).fill(32)); } });
    const c = (res: () => Response) => client(async () => res(), { maxObjectsBytes: 5000 }).getObjectClosure(ref, "root");
    await expect(c(() => new Response(endless()))).rejects.toMatchObject({ cause: "too_large", max: 5000 });
    expect(sent).toBeLessThan(10_000);
    await expect(c(() => new Response("[]", { headers: { "Content-Length": "5001" } }))).rejects.toMatchObject({ cause: "too_large" });
  });

  it("stops at the time limit, before an answer and in the middle of one", async () => {
    const never = client(() => new Promise(() => undefined), { timeoutMs: 20 });
    await expect(never.getVersion(ref)).rejects.toMatchObject({ cause: "timeout" });
    const stalled = client(async () => new Response(new ReadableStream({ start(s) { s.enqueue(new TextEncoder().encode("[")); } })), { timeoutMs: 20 });
    await expect(stalled.getObjectClosure(ref, "root")).rejects.toMatchObject({ cause: "timeout" });
  });

  it("tells refused access from other failures, and never repeats the server's text or the token", async () => {
    const cases: [() => Response, string][] = [
      [() => new Response(`no ${TOKEN}`, { status: 401 }), "access_refused"],
      [() => new Response(null, { status: 403 }), "access_refused"],
      [() => Response.json({ errors: [{ message: TOKEN, extensions: { code: "FORBIDDEN" } }], data: null }), "access_refused"],
      [() => Response.json({ errors: [{ message: "x", extensions: { code: "INTERNAL_SERVER_ERROR" } }], data: null }), "unavailable"],
      [() => new Response(TOKEN, { status: 500 }), "unavailable"],
      [() => new Response("<html>"), "unreadable"],
      [() => Response.json({ data: { project: 3 } }), "unreadable"],
    ];
    for (const [res, cause] of cases) {
      const error = await client(async () => res()).getVersion(ref).then(() => null, (e: Error) => e);
      expect(error).toMatchObject({ cause });
      expect(`${error!.message}${error!.stack}`).not.toContain(TOKEN);
    }
    const thrown = await client(async () => { throw new Error(`connect ${TOKEN}`); }).getVersion(ref).catch((e: Error) => e);
    expect(String((thrown as Error).message)).not.toContain(TOKEN);
  });
});

describe("through the routes", () => {
  it("imports version 1, then version 2 as a diff; a token revoked at Speckle changes nothing and says so", async () => {
    await resetDatabase();
    const user = await registerUser("speckle-client@example.com");
    const scene = await createScene(user, { bounds: fixture.scene.bounds });
    vi.stubGlobal("fetch", server);
    const logged = [vi.spyOn(console, "error"), vi.spyOn(console, "warn"), vi.spyOn(console, "log")];
    const on = Object.create(env, {
      SPECKLE_IMPORT_ENABLED: { value: "on" }, SPECKLE_ALLOWED_HOSTS: { value: fixture.host }, CONNECTOR_TOKEN_KEY: { value: btoa("k".repeat(32)) },
    }) as Env;
    const post = async (path: string, value: unknown, status: number) => {
      const init = json("POST", value), headers = new Headers(init.headers);
      headers.set("Cookie", user.cookie);
      const res = await createApp().fetch(new Request(TEST_ORIGIN + path, { ...init, headers }), on);
      const text = await res.text();
      expect(res.status, text).toBe(status);
      expect(text).not.toContain(TOKEN);
      return JSON.parse(text);
    };
    const { connectionId } = await post("/api/connections", { connector: "speckle", label: "Venue", host: fixture.host, token: TOKEN }, 201);
    const base = `/api/connections/${connectionId}/previews`;
    const pick = (v: Version) => ({ sceneId: scene.id, projectId: ref.projectId, modelId: ref.modelId, versionId: v.info.id, originOffset: fixture.placement.originOffset });
    for (const [v, expected] of [[V1, fixture.expected.v1], [V2, fixture.expected.v2AfterV1]] as const) {
      const { preview } = await post(base, pick(v), 201);
      expect(preview.summary).toEqual(expected.summary);
      expect(await post(`${base}/${preview.previewId}/decision`, { decision: "accept" }, 200)).toMatchObject({ status: "applied" });
    }
    expect(server.mock.calls.every(([url]) => new URL(String(url)).host === fixture.host)).toBe(true);
    const before = await getScene(user, scene.id);
    server.mockImplementationOnce(async () => new Response(null, { status: 401 }));
    const refused = await post(base, pick(V1), 502);
    expect(refused).toMatchObject({ error: expect.stringContaining("may have been revoked"), details: { error: "source_unavailable", detail: { cause: "access_refused" } } });
    expect(await getScene(user, scene.id)).toEqual(before);
    expect(JSON.stringify(logged.map((l) => l.mock.calls))).not.toContain(TOKEN);
    logged.forEach((l) => l.mockRestore());
  });
});
