/** #1263: one limit for every request that is not an upload. */
import { env } from "cloudflare:test";
import { beforeEach, expect, it } from "vitest";
import app from "../index";
import { MAX_REQUEST_BYTES } from "../middleware/bodyLimit";
import { TEST_ORIGIN, json, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";

let user: TestUser;
beforeEach(async () => { await resetDatabase(); user = await registerUser("request-size@example.test"); });
const project = { title: "Hall", category: "stage-design", chatType: "concept" };
const padded = (size: number) => `{"name":"Hall","x":"${"a".repeat(size - 22)}"}`;
const send = (path: string, method: string, body: BodyInit, headers: Record<string, string> = {}) =>
  app.fetch(new Request(TEST_ORIGIN + path, { method, body, headers: { Cookie: user.cookie, "Content-Type": "application/json", ...headers } }), env);
const parts = (text: string) => new ReadableStream({ start(out) {
  const bytes = new TextEncoder().encode(text);
  for (let i = 0; i < bytes.length; i += 65_536) out.enqueue(bytes.slice(i, i + 65_536));
  out.close();
} });

it("refuses a larger request on any ordinary route, whether or not it says how large it is", async () => {
  for (const path of ["/api/projects", "/api/auth/login", "/api/stripe/webhook", "/api/mcp"])
    for (const body of [padded(MAX_REQUEST_BYTES + 1), parts(padded(MAX_REQUEST_BYTES + 1))]) {
      const declared: Record<string, string> = typeof body === "string" ? { "Content-Length": String(MAX_REQUEST_BYTES + 1) } : {};
      const res = await send(path, "POST", body, declared);
      if (path === "/api/mcp" && res.status === 401) continue;
      expect([path, res.status]).toEqual([path, 413]);
      expect(await res.json()).toMatchObject({ details: { reason: "request_too_large", limitBytes: MAX_REQUEST_BYTES } });
    }
});

it("passes a request at the limit on unchanged, also one without a length", async () => {
  // The route's own rules answer: 400 for the unknown field, not 413.
  expect((await send("/api/projects", "POST", padded(MAX_REQUEST_BYTES))).status).not.toBe(413);
  const res = await send("/api/projects", "POST", parts(JSON.stringify(project)));
  expect([res.status, ((await res.json()) as { title: string }).title]).toEqual([201, "Hall"]);
});

it("asks who is there first", async () => {
  const res = await app.fetch(new Request(`${TEST_ORIGIN}/api/projects`, json("POST", { name: "x".repeat(MAX_REQUEST_BYTES) })), env);
  expect(res.status).toBe(401);
});

it("leaves uploads to their own limits", async () => {
  const { id } = (await (await requestAs(user, "/api/projects", json("POST", project))).json()) as { id: string };
  const bytes = new Uint8Array(MAX_REQUEST_BYTES + 1);
  const headers = { "Content-Type": "application/octet-stream", "Content-Length": String(bytes.length), "X-Filename": "plan.bin" };
  expect((await send(`/api/projects/${id}/files`, "POST", bytes, headers)).status).toBe(201);
  // Refused for other reasons, but not for their size.
  for (const [path, method] of [["/api/assets", "POST"], ["/api/worlds/scans/upload", "PUT"], ["/api/host-files/token/model.glb", "PUT"], ["/api/fleet/v1/attempts/a/b/outputs/still", "PUT"]])
    expect([path, (await send(path, method, bytes, headers)).status]).not.toEqual([path, 413]);
});
