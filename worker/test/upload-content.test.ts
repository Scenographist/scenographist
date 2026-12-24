import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { matchesUploadType, UPLOAD_TYPES } from "../lib/uploadContent";
import { MAX_PROJECT_FILE_BYTES } from "../../shared/files";
import { registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";

const latin1 = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0));
const glb = (declared = 12, version = 2) => {
  const bytes = new Uint8Array(12), view = new DataView(bytes.buffer);
  bytes.set(latin1("glTF"));
  view.setUint32(4, version, true);
  view.setUint32(8, declared, true);
  return bytes;
};
const stl = (triangles: number, stored = triangles) => {
  const bytes = new Uint8Array(84 + 50 * stored);
  new DataView(bytes.buffer).setUint32(80, triangles, true);
  return bytes;
};
const GOOD: Record<string, Uint8Array> = {
  "image/png": latin1("\x89PNG\r\n\x1a\nrest"),
  "image/jpeg": latin1("\xff\xd8\xff\xe0rest"),
  "image/webp": latin1("RIFF\0\0\0\0WEBPrest"),
  "image/gif": latin1("GIF89arest"),
  "application/pdf": latin1("%PDF-1.7\n"),
  "model/gltf-binary": glb(),
  "model/stl": stl(1),
};
const HTML = latin1("<!doctype html><script>alert(1)</script>".padEnd(200));

describe("matchesUploadType", () => {
  it("covers every accepted type, and each accepts only its own content", () => {
    expect([...Object.keys(GOOD), "application/octet-stream"].sort()).toEqual([...UPLOAD_TYPES.keys()].sort());
    for (const type of Object.keys(GOOD)) {
      for (const [actual, bytes] of Object.entries(GOOD))
        expect(matchesUploadType(bytes, type), `${actual} sent as ${type}`).toBe(actual === type);
      expect(matchesUploadType(HTML, type), `HTML sent as ${type}`).toBe(false);
      expect(matchesUploadType(new Uint8Array([1]), type), `one byte sent as ${type}`).toBe(false);
    }
  });
  it("accepts text STL, and refuses cut-short or outdated models and unknown types", () => {
    expect(matchesUploadType(latin1("solid stage\nendsolid"), "model/stl")).toBe(true);
    expect(matchesUploadType(stl(3, 2), "model/stl")).toBe(false);
    expect(matchesUploadType(glb(400), "model/gltf-binary")).toBe(false);
    expect(matchesUploadType(glb(12, 1), "model/gltf-binary")).toBe(false);
    expect(matchesUploadType(HTML, "text/html")).toBe(false);
  });
});

describe("upload routes", () => {
  let user: TestUser, projectId: string;
  beforeEach(async () => {
    await resetDatabase();
    user = await registerUser("upload-content@example.test");
    const made = await requestAs(user, "/api/projects", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Uploads", category: "stage-design", chatType: "concept" }),
    });
    projectId = ((await made.json()) as { id: string }).id;
  });
  const stored = async () => (await env.BUCKET.list({ prefix: `users/${user.id}/` })).objects.length;

  it("stores nothing when the content is not its declared type, and stores the real file", async () => {
    for (const path of ["/api/assets", `/api/projects/${projectId}/files`]) {
      const before = await stored();
      const send = (body: Uint8Array, type = "image/png") => requestAs(user, path, { method: "POST", headers: { "Content-Type": type }, body });
      const refused = await send(HTML);
      expect(refused.status, path).toBe(415);
      expect(await refused.json()).toMatchObject({ error: expect.stringMatching(/does not match its type/) });
      expect(await stored()).toBe(before);
      expect((await send(GOOD["image/png"])).status, path).toBe(201);
      expect((await send(HTML, "application/octet-stream")).status, path).toBe(201);
      expect(await stored()).toBe(before + 2);
    }
  });

  it("stops reading an oversized upload that declares no length", async () => {
    for (const path of ["/api/assets", `/api/projects/${projectId}/files`]) {
      let sent = 0;
      const chunk = new Uint8Array(1024 * 1024);
      const body = new ReadableStream<Uint8Array>({ pull(controller) {
        if (sent >= 3 * MAX_PROJECT_FILE_BYTES) return controller.close();
        sent += chunk.length;
        controller.enqueue(chunk);
      } });
      const res = await requestAs(user, path, { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body });
      expect(res.status, path).toBe(413);
      expect(sent, path).toBeLessThan(MAX_PROJECT_FILE_BYTES + 8 * chunk.length);
      expect(await stored()).toBe(0);
    }
  });
});
