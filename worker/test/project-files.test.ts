import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { expireDeleted, json, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";
import type { ProjectFile } from "../../shared/files";
import { isOwnerSceneMedia } from "../lib/scene-media-access";

it("limits project-scoped scene media to the owner's generated CAD mesh paths", () => {
  const digest = "a".repeat(64);
  const mesh = `users/fabricator/projects/gallery/cad/${digest}.glb`;
  expect(isOwnerSceneMedia("fabricator", mesh, "gallery")).toBe(true);
  expect(isOwnerSceneMedia("fabricator", mesh)).toBe(true);
  expect(isOwnerSceneMedia("fabricator", mesh, "another-project")).toBe(false);
  expect(isOwnerSceneMedia("another-owner", mesh, "gallery")).toBe(false);
  expect(isOwnerSceneMedia("fabricator", `users/fabricator/projects/gallery/files/${digest}`, "gallery")).toBe(false);
  expect(isOwnerSceneMedia("fabricator", "users/fabricator/projects/gallery/cad/draft.glb", "gallery")).toBe(false);
});

// Synthetic bytes only: a 1x1 PNG header plus a marker, never a real asset.
const png = (marker: string) => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new TextEncoder().encode(marker)]);

let owner: TestUser, other: TestUser, projectId: string;

async function createProject(user: TestUser, title = "Site visit") {
  const res = await requestAs(user, "/api/projects", json("POST", { title, category: "stage-design", chatType: "concept" }));
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: string }).id;
}

const upload = (user: TestUser, project: string, body: BodyInit, name = "site photo.png", type = "image/png") =>
  requestAs(user, `/api/projects/${project}/files`, {
    method: "POST", body, headers: { "Content-Type": type, "X-Filename": encodeURIComponent(name) },
  });

const list = async (user: TestUser, project: string) => {
  const res = await requestAs(user, `/api/projects/${project}/files`);
  expect(res.status).toBe(200);
  return (await res.json()) as ProjectFile[];
};

beforeEach(async () => {
  await resetDatabase();
  const stale = await env.BUCKET.list({ prefix: "users/" });
  if (stale.objects.length) await env.BUCKET.delete(stale.objects.map((o) => o.key));
  owner = await registerUser("files-owner@example.test");
  other = await registerUser("files-other@example.test");
  projectId = await createProject(owner);
});

describe("project files (#152)", () => {
  it("starts empty, lists an upload after reopening, and serves its bytes", async () => {
    expect(await list(owner, projectId)).toEqual([]);
    const res = await upload(owner, projectId, png("one"), "Façade/plan 01.png");
    expect(res.status).toBe(201);
    const file = (await res.json()) as ProjectFile;
    expect(file).toMatchObject({ projectId, name: "Façadeplan 01.png", contentType: "image/png", size: png("one").byteLength });
    expect(file.id).toMatch(/^[0-9a-f]{64}$/);
    // A fresh request stands in for reopening the project.
    expect(await list(owner, projectId)).toEqual([file]);
    const got = await requestAs(owner, file.url);
    expect(got.status).toBe(200);
    expect(got.headers.get("content-type")).toBe("image/png");
    expect(got.headers.get("x-content-type-options")).toBe("nosniff");
    // Opened in a tab, it can neither run script nor be framed (#1266).
    expect(got.headers.get("content-security-policy")).toMatch(/^script-src 'none';.*frame-ancestors 'none'$/);
    expect(got.headers.get("cache-control")).toBe("private, no-store");
    expect(new Uint8Array(await got.arrayBuffer())).toEqual(png("one"));
    expect((await requestAs(owner, `${file.url}?download=1`)).headers.get("content-disposition")).toMatch(/^attachment; filename\*=UTF-8''Fa%C3%A7adeplan%2001\.png$/);
  });

  it("keeps one file when the same upload is retried", async () => {
    const first = await upload(owner, projectId, png("retry"));
    expect(first.status).toBe(201);
    const second = await upload(owner, projectId, png("retry"), "site photo (retry).png");
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual(await first.json());
    expect(await list(owner, projectId)).toHaveLength(1);
    // Different bytes are a different file.
    expect((await upload(owner, projectId, png("other"))).status).toBe(201);
    expect(await list(owner, projectId)).toHaveLength(2);
  });

  it("stores nothing when the transfer is interrupted, and the retry succeeds once", async () => {
    const broken = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(png("interrupted").slice(0, 6));
        controller.error(new Error("connection reset"));
      },
    });
    const interrupted = await upload(owner, projectId, broken).catch(() => null);
    expect(interrupted === null || interrupted.status >= 400).toBe(true);
    expect(await list(owner, projectId)).toEqual([]);
    expect((await upload(owner, projectId, png("interrupted"))).status).toBe(201);
    expect((await upload(owner, projectId, png("interrupted"))).status).toBe(200);
    expect(await list(owner, projectId)).toHaveLength(1);
  });

  it("isolates accounts: another user gets 404 for the list, the file, upload and delete", async () => {
    const file = (await (await upload(owner, projectId, png("private"))).json()) as ProjectFile;
    expect((await requestAs(other, `/api/projects/${projectId}/files`)).status).toBe(404);
    expect((await requestAs(other, file.url)).status).toBe(404);
    expect((await upload(other, projectId, png("intruder"))).status).toBe(404);
    expect((await requestAs(other, file.url, { method: "DELETE" })).status).toBe(404);
    // The same bytes in another user's own project are that user's own file.
    const theirs = await createProject(other, "Their project");
    expect((await upload(other, theirs, png("private"))).status).toBe(201);
    expect(await list(owner, projectId)).toEqual([file]);
    expect(await list(other, theirs)).toHaveLength(1);
    // A malformed id is 404, never a path into another prefix.
    expect((await requestAs(owner, `/api/projects/${projectId}/files/..%2F..%2Fother`)).status).toBe(404);
  });

  it("rejects unsupported types, empty and oversized uploads", async () => {
    expect((await upload(owner, projectId, "<script>", "x.html", "text/html")).status).toBe(400);
    expect((await upload(owner, projectId, new Uint8Array(0))).status).toBe(400);
    const big = await requestAs(owner, `/api/projects/${projectId}/files`, {
      method: "POST", body: png("x"), headers: { "Content-Type": "image/png", "Content-Length": String(26 * 1024 * 1024) },
    });
    expect(big.status).toBe(413);
    expect(await list(owner, projectId)).toEqual([]);
  });

  it("deletes one file, and deleting the project removes its files", async () => {
    const a = (await (await upload(owner, projectId, png("a"))).json()) as ProjectFile;
    await upload(owner, projectId, png("b"));
    expect((await requestAs(owner, a.url, { method: "DELETE" })).status).toBe(204);
    expect((await requestAs(owner, a.url)).status).toBe(404);
    expect(await list(owner, projectId)).toHaveLength(1);
    expect((await requestAs(owner, `/api/projects/${projectId}`, { method: "DELETE" })).status).toBe(204);
    expect((await env.BUCKET.list({ prefix: `users/${owner.id}/projects/${projectId}/` })).objects).toHaveLength(1);
    await expireDeleted();
    expect((await env.BUCKET.list({ prefix: `users/${owner.id}/projects/${projectId}/` })).objects).toEqual([]);
  });
});

it('refuses a cleanly truncated photo before storing a second hash on retry',async()=>{
  const bytes=png('clean-truncation');
  const response=await requestAs(owner,`/api/projects/${projectId}/files`,{
    method:'POST',body:bytes.slice(0,8),headers:{'Content-Type':'image/png','Content-Length':String(bytes.length)},
  });
  expect(response.status).toBe(400);
  expect(await list(owner,projectId)).toEqual([]);
  expect((await upload(owner,projectId,bytes)).status).toBe(201);
  expect((await upload(owner,projectId,bytes)).status).toBe(200);
  expect(await list(owner,projectId)).toHaveLength(1);
});

it('cancels an unsized stream as soon as the byte cap is exceeded',async()=>{
  let reads=0,cancelled=false;
  const chunk=new Uint8Array(1024*1024);
  const stream=new ReadableStream<Uint8Array>({pull(controller){reads++;controller.enqueue(chunk);if(reads===28)controller.close();},cancel(){cancelled=true;}});
  const response=await upload(owner,projectId,stream);
  expect(response.status).toBe(413);expect(cancelled).toBe(true);expect(reads).toBeLessThan(28);
  expect(await list(owner,projectId)).toEqual([]);
});

it.each(['-1', '1.5', 'invalid', '9007199254740992'])('refuses invalid declared length %s before storage', async length => {
  const response = await requestAs(owner, `/api/projects/${projectId}/files`, {
    method: 'POST', body: png('invalid-length'), headers: { 'Content-Type': 'image/png', 'Content-Length': length },
  });
  expect(response.status).toBe(400);
  expect(await list(owner, projectId)).toEqual([]);
});

it('refuses a body longer than its declared length before storage', async () => {
  const response = await requestAs(owner, `/api/projects/${projectId}/files`, {
    method: 'POST', body: png('extra-bytes'), headers: { 'Content-Type': 'image/png', 'Content-Length': '8' },
  });
  expect(response.status).toBe(400);
  expect(await list(owner, projectId)).toEqual([]);
});

it("keeps private project data and package storage out of the generic media reader", async () => {
  const file = await (await upload(owner, projectId, png("fixture"))).json() as ProjectFile;
  const paths = [`projects/${projectId}/files/${file.id}`, `projects/${projectId}/brief-draft.json`,
    `projects/${projectId}/cad/not-a-digest.glb`,
    "exports/fixture/manifest.json", "publications/fixture/model.glb", "quarantine/fixture.glb"];
  for (const path of paths.slice(1)) await env.BUCKET.put(`users/${owner.id}/${path}`, "internal-fixture");
  for (const path of paths) {
    const response = await requestAs(owner, `/api/assets/users/${owner.id}/${path}`, { headers: { Range: "bytes=0-3" } });
    expect(response.status).toBe(404);
    expect(response.headers.get("Content-Range")).toBeNull();
    expect(await response.text()).not.toContain("internal-fixture");
  }
  expect((await requestAs(owner, file.url)).status).toBe(200);
});

it("rechecks ownership and existence before returning range metadata for identical project bytes", async () => {
  const bytes = png("two scopes");
  const own = await (await upload(owner, projectId, bytes)).json() as ProjectFile;
  const otherProject = await createProject(other, "Independent copy");
  const independent = await (await upload(other, otherProject, bytes)).json() as ProjectFile;
  expect(independent.id).toBe(own.id);
  const range = { headers: { Range: "bytes=0-3" } };
  const result = await requestAs(owner, own.url, range);
  expect(result.status).toBe(206);
  expect(result.headers.get("Content-Range")).toBe(`bytes 0-3/${bytes.length}`);
  expect(result.headers.get("Cache-Control")).toBe("private, no-store");
  expect(new Uint8Array(await result.arrayBuffer())).toEqual(bytes.subarray(0, 4));
  const denied = await requestAs(other, own.url, range);
  expect(denied.status).toBe(404);
  expect(denied.headers.get("Content-Range")).toBeNull();
  expect((await requestAs(owner, own.url, { method: "DELETE" })).status).toBe(204);
  expect((await requestAs(owner, own.url, range)).status).toBe(404);
  expect((await requestAs(other, independent.url, range)).status).toBe(206);
});

it("revalidates a scene asset without sending the body again", async () => {
  const uploaded = await requestAs(owner, "/api/assets", { method: "POST", body: png("scene"), headers: { "Content-Type": "image/png" } });
  expect(uploaded.status).toBe(201);
  const { key } = (await uploaded.json()) as { key: string };
  const first = await requestAs(owner, `/api/assets/${key}`);
  expect(first.status).toBe(200);
  expect(first.headers.get("Cache-Control")).toBe("private, no-cache");
  const etag = first.headers.get("etag");
  expect(etag).toBeTruthy();
  expect(new Uint8Array(await first.arrayBuffer())).toEqual(png("scene"));
  const again = await requestAs(owner, `/api/assets/${key}`, { headers: { "If-None-Match": etag! } });
  expect(again.status).toBe(304);
  expect(again.headers.get("Cache-Control")).toBe("private, no-cache");
  expect(await again.arrayBuffer()).toEqual(new ArrayBuffer(0));
  const ranged = await requestAs(owner, `/api/assets/${key}`, { headers: { Range: "bytes=0-3", "If-None-Match": etag! } });
  expect(ranged.status).toBe(206);
  expect((await requestAs(other, `/api/assets/${key}`, { headers: { "If-None-Match": etag! } })).status).toBe(403);
});
