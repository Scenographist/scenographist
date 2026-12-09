/**
 * #131 drill: an upload cut off mid-stream leaves nothing behind. Stale scene
 * revisions are covered in scenes.test.ts and scene-recovery.test.ts;
 * duplicate delivery in duplicate-delivery.test.ts. Synthetic data only.
 */
import { env } from "cloudflare:test";
import { beforeEach, expect, it } from "vitest";
import { registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";

let user: TestUser;
beforeEach(async () => {
  await resetDatabase();
  user = await registerUser("interrupted@example.test");
});

const scans = async () => (await env.BUCKET.list({ prefix: `users/${user.id}/worlds/scans/` })).objects;

it("stores no object when a streamed upload ends before its declared length", async () => {
  // The client declared 1024 bytes, then the connection dropped after 512.
  const half = new Uint8Array(512).fill(7);
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(half);
      controller.close();
    },
  });
  const res = await requestAs(user, "/api/worlds/scans/upload?filename=cut.splat", {
    method: "PUT",
    headers: { "Content-Length": "1024", "Content-Type": "application/octet-stream" },
    body: stream,
    // @ts-expect-error -- required by the Request constructor for a stream body
    duplex: "half",
  });
  expect(res).toBeInstanceOf(Response);
  expect((res as Response).status).toBe(400);
  expect(((await (res as Response).json()) as { error: string }).error).toMatch(/ended before its declared length/);
  expect(await scans()).toEqual([]);

  // A retry of the whole upload succeeds and stores exactly one object.
  const full = await requestAs(user, "/api/worlds/scans/upload?filename=cut.splat", {
    method: "PUT",
    headers: { "Content-Length": "1024" },
    body: new Uint8Array(1024).fill(7),
  });
  expect(full.status).toBe(201);
  expect((await scans()).map((o) => o.size)).toEqual([1024]);
});
