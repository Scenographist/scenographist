/** #363: with scanning on, no upload can be read before a scanner passes it. The scanner is a stub. */
import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import app from "../index";
import type { Env } from "../env";
import { projectFileSink } from "../services/drive-import";
import { revokeProjectFile } from "../services/file-scan";
import { TEST_ORIGIN, json, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";

const PDF = new TextEncoder().encode("%PDF-1.4 synthetic"), TYPE = "application/pdf", ID = "synthetic-scanner-1";
const clean = { contentValid: true, clean: true, verifier: ID, detectedMediaType: TYPE };
let user: TestUser, files: string, projectId: string, on: Env;
let scan: ReturnType<typeof vi.fn<(req: Request) => Promise<Response>>>;

const withSettings = (extra: Partial<Record<keyof Env, unknown>>): Env =>
  Object.create(env, Object.fromEntries(Object.entries(extra).map(([k, value]) => [k, { value, enumerable: true }])));
const scanning = (extra: Partial<Record<keyof Env, unknown>> = {}) => withSettings({ FILE_SCANNING: "required", FILE_SCANNER_ID: ID,
  FILE_SCANNER: { fetch: (url: string, init: RequestInit) => scan(new Request(url, init)) }, ...extra });
const answer = (body: unknown, status = 200) => async () => new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
const call = (path: string, method: string, body?: Uint8Array, as = on, type = TYPE) =>
  app.fetch(new Request(TEST_ORIGIN + path, { method, body, headers: { Cookie: user.cookie, "Content-Type": type, "X-Filename": "private-name.pdf",
    ...(body ? { "Content-Length": String(body.byteLength) } : {}) } }), as);
const upload = (as = on) => call(files, "POST", PDF, as);
const listed = async () => (await (await call(files, "GET")).json()) as { url: string }[];
const readable = async () => (await env.BUCKET.list({ prefix: "users/" })).objects.length;

beforeEach(async () => {
  await resetDatabase();
  for (const o of (await env.BUCKET.list()).objects) await env.BUCKET.delete(o.key);
  user = await registerUser("scan@example.com");
  projectId = ((await (await requestAs(user, "/api/projects", json("POST", { title: "A", category: "stage-design", chatType: "concept" }))).json()) as { id: string }).id;
  files = `/api/projects/${projectId}/files`;
  scan = vi.fn(answer(clean));
  on = scanning();
});

it("adds a clean file, once, and tells the scanner nothing but the bytes", async () => {
  let seen = "";
  scan.mockImplementation(async (req) => {
    // While the scanner works, the file is neither listed nor stored where it can be read.
    expect([await listed(), await readable()]).toEqual([[], 0]);
    seen = JSON.stringify([req.url, [...req.headers], await req.text()]);
    return Response.json(clean);
  });
  expect((await upload()).status).toBe(201);
  for (const secret of ["private-name", projectId, user.id]) expect(seen).not.toContain(secret);
  expect(seen).toContain("%PDF-1.4 synthetic");
  const [file] = await listed();
  expect(new Uint8Array(await (await call(file.url, "GET")).arrayBuffer())).toEqual(PDF);
  // The private copy is gone once the file is in the project.
  expect((await env.BUCKET.list({ prefix: "quarantine/" })).objects).toEqual([]);
  expect((await upload()).status).toBe(200);
  expect(scan).toHaveBeenCalledOnce();
});

it("refuses a file that does not fit before it is scanned or kept anywhere (#580)", async () => {
  expect((await upload(scanning({ ACCOUNT_STORAGE_LIMIT_BYTES: String(PDF.byteLength - 1) }))).status).toBe(413);
  expect(scan).not.toHaveBeenCalled();
  expect((await env.BUCKET.list()).objects).toEqual([]);
});

describe("holds the file", () => {
  it.each([
    ["it is not clean", { ...clean, clean: false }],
    ["its content is not valid", { ...clean, contentValid: false }],
    ["it is another type than declared", { ...clean, detectedMediaType: "text/html" }],
  ])("for good when %s", async (_name, body) => {
    scan.mockImplementation(answer(body));
    for (let i = 0; i < 2; i++) expect((await upload()).status).toBe(422);
    expect(scan).toHaveBeenCalledOnce();
    expect([await listed(), await readable()]).toEqual([[], 0]);
  });

  it.each([
    ["the scanner fails", answer(clean, 500)],
    ["the scanner cannot be reached", async () => { throw new Error("synthetic outage"); }],
    ["the answer is not JSON", answer("clean")],
    ["the answer is empty", answer("null")],
    ["yes is not a plain yes", answer({ ...clean, clean: "yes" })],
    ["the type is not reported", answer({ ...clean, detectedMediaType: undefined })],
    ["another scanner answers", answer({ ...clean, verifier: "other" })],
    ["the answer is far too long", answer({ ...clean, note: "x".repeat(5000) })],
  ])("but lets it be sent again when %s", async (_name, broken) => {
    scan.mockImplementation(broken);
    expect((await upload()).status).toBe(503);
    expect([await listed(), await readable()]).toEqual([[], 0]);
    scan.mockImplementation(answer(clean));
    expect((await upload()).status).toBe(201);
  });

  it.each([
    ["no scanner is bound", { FILE_SCANNER: undefined }],
    ["the scanner has no name", { FILE_SCANNER_ID: undefined }],
    ["the setting is mistyped", { FILE_SCANNING: "requierd", FILE_SCANNER: undefined }],
  ])("when %s", async (_name, missing) => {
    expect((await upload(scanning(missing))).status).toBe(503);
    expect(await env.BUCKET.list().then((l) => l.objects.length)).toBe(0);
  });
});

it("stops after three failed checks until the scanner changes", async () => {
  scan.mockImplementation(answer(clean, 500));
  const reasons = [];
  for (let i = 0; i < 4; i++) reasons.push(((await (await upload()).json()) as { details?: { reason: string } }).details?.reason);
  expect(reasons).toEqual([undefined, undefined, "scan_attempts_used", "scan_attempts_used"]);
  expect(scan).toHaveBeenCalledTimes(3);
  scan.mockImplementation(answer({ ...clean, verifier: "synthetic-scanner-2" }));
  expect((await upload(scanning({ FILE_SCANNER_ID: "synthetic-scanner-2" }))).status).toBe(201);
});

it("finishes an upload whose copy failed after a clean answer, without scanning again", async () => {
  const real = env.BUCKET;
  const BUCKET = new Proxy(real, { get: (target, key) => key === "put"
    ? (name: string, ...rest: unknown[]) => name.startsWith("users/") ? Promise.reject(new Error("synthetic storage failure")) : (target.put as Function).call(target, name, ...rest)
    : typeof target[key as keyof R2Bucket] === "function" ? (target[key as keyof R2Bucket] as Function).bind(target) : undefined });
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  expect((await upload(scanning({ BUCKET }))).status).toBe(500);
  logged.mockRestore();
  expect(await listed()).toEqual([]);
  expect((await upload()).status).toBe(201);
  expect(scan).toHaveBeenCalledOnce();
});

it("does not reuse one project's or one type's answer for another", async () => {
  expect((await upload()).status).toBe(201);
  const other = ((await (await requestAs(user, "/api/projects", json("POST", { title: "B", category: "stage-design", chatType: "concept" }))).json()) as { id: string }).id;
  expect((await call(`/api/projects/${other}/files`, "POST", PDF)).status).toBe(201);
  expect(scan).toHaveBeenCalledTimes(2);
  scan.mockImplementation(answer({ ...clean, detectedMediaType: "application/octet-stream" }));
  const third = ((await (await requestAs(user, "/api/projects", json("POST", { title: "C", category: "stage-design", chatType: "concept" }))).json()) as { id: string }).id;
  expect((await call(`/api/projects/${third}/files`, "POST", PDF)).status).toBe(422);
  expect((await call(`/api/projects/${third}/files`, "POST", PDF, on, "application/octet-stream")).status).toBe(201);
});

it("covers the Drive import, and closes the scan upload, which is too large to hold in memory", async () => {
  scan.mockImplementation(answer({ ...clean, clean: false }));
  await expect(projectFileSink(on, user.id).put({ ownerId: user.id, projectId, bytes: PDF, contentType: TYPE, name: "a.pdf" } as never)).rejects.toMatchObject({ status: 422 });
  expect((await call("/api/worlds/scans/upload?filename=a.ply", "PUT", PDF)).status).toBe(503);
  expect(await readable()).toBe(0);
});

it.each([undefined, "", "off"])("changes nothing when the setting is %j", async (value) => {
  const off = scanning({ FILE_SCANNING: value });
  expect((await upload(off)).status).toBe(201);
  expect((await call("/api/assets", "POST", PDF, off)).status).toBe(201);
  expect(scan).not.toHaveBeenCalled();
});

describe("an upload that belongs to no project", () => {
  const send = (as = on) => call("/api/assets", "POST", PDF, as);

  it("is stored only after a clean answer for those bytes", async () => {
    scan.mockImplementation(async (req) => {
      expect(new Uint8Array(await req.arrayBuffer())).toEqual(PDF);
      expect((await env.BUCKET.list()).objects).toEqual([]);
      return Response.json(clean);
    });
    expect((await send()).status).toBe(201);
    expect(await readable()).toBe(1);
  });

  it.each([
    ["it is not clean", { ...clean, clean: false }, 422],
    ["it is another type than declared", { ...clean, detectedMediaType: "text/html" }, 422],
    ["another scanner answers", { ...clean, verifier: "other" }, 503],
    ["the scanner fails", "down", 503],
  ])("is kept nowhere when %s", async (_name, body, status) => {
    scan.mockImplementation(answer(body, body === "down" ? 500 : 200));
    expect((await send()).status).toBe(status);
    expect((await env.BUCKET.list()).objects).toEqual([]);
  });

  it("is refused when no scanner is bound", async () => {
    expect((await send(scanning({ FILE_SCANNER: undefined }))).status).toBe(503);
    expect((await env.BUCKET.list()).objects).toEqual([]);
  });
});

describe("a file stored while scanning was off", () => {
  const before = async () => (await (await upload(scanning({ FILE_SCANNING: "off" }))).json()) as { url: string };

  it("is checked when it is added again, and only once", async () => {
    const { url } = await before();
    expect(scan).not.toHaveBeenCalled();
    for (let i = 0; i < 2; i++) expect((await upload()).status).toBe(200);
    expect(scan).toHaveBeenCalledOnce();
    expect((await call(url, "GET")).status).toBe(200);
    expect((await env.BUCKET.list({ prefix: "quarantine/" })).objects).toEqual([]);
  });

  it("is in the file index after the check, if an earlier try stopped before it", async () => {
    await before();
    await env.DB.prepare("DELETE FROM project_files").run();
    expect((await upload()).status).toBe(200);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM project_files").first("n")).toBe(1);
  });

  it.each([["fails the check", answer({ ...clean, clean: false }), 422, 404], ["cannot be checked", answer("down", 500), 503, 200]])(
    "that %s", async (_name, reply, status, read) => {
      const { url } = await before();
      scan.mockImplementation(reply);
      expect((await upload()).status).toBe(status);
      expect((await call(url, "GET")).status).toBe(read);
    });
});

it.each([["project", () => files], ["no project", () => "/api/assets"]])("does not wait for ever for a scanner that never answers (%s)", async (_name, path) => {
  let stopped = false;
  const real = globalThis.setTimeout;
  vi.spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, ms?: number) => real(run, ms === 20_000 ? 5 : ms)) as typeof setTimeout);
  const hung = scanning({ FILE_SCANNER: { fetch: (_url: string, init: RequestInit) => new Promise((_, no) => init.signal!.addEventListener("abort", () => { stopped = true; no(new Error("stopped")); })) } });
  try { expect((await call(path(), "POST", PDF, hung)).status).toBe(503); } finally { vi.restoreAllMocks(); }
  expect([stopped, await readable()]).toEqual([true, 0]);
});

it("sends the scanner every byte of a file that is also something else", async () => {
  // Passes our own check of the first bytes; only the scanner can see the rest.
  const both = new TextEncoder().encode("%PDF-1.4 synthetic<script>synthetic</script>");
  scan.mockImplementation(async (req) => Response.json({ ...clean, clean: !(await req.text()).includes("<script>") }));
  expect((await call(files, "POST", both)).status).toBe(422);
  expect((await call("/api/assets", "POST", both)).status).toBe(422);
  expect(await readable()).toBe(0);
});

it("does not keep a Drive file the scanner calls another type", async () => {
  scan.mockImplementation(answer({ ...clean, detectedMediaType: "text/html" }));
  await expect(projectFileSink(on, user.id).put({ ownerId: user.id, projectId, bytes: PDF, contentType: TYPE, name: "a.pdf" } as never)).rejects.toMatchObject({ status: 422 });
  expect(await readable()).toBe(0);
});

it("stops serving, reusing and re-adding a project file whose check is withdrawn", async () => {
  const saved = (await (await upload()).json()) as { id: string; url: string };
  const other = ((await (await requestAs(user, "/api/projects", json("POST", { title: "B", category: "stage-design", chatType: "concept" }))).json()) as { id: string }).id;
  const twin = (await (await call(`/api/projects/${other}/files`, "POST", PDF)).json()) as { url: string };
  const sink = projectFileSink(on, user.id), ref = { ownerId: user.id, projectId, fileId: saved.id };
  expect(await sink.has(ref as never)).toBe(true);

  const stranger = await registerUser("stranger@example.com");
  expect(await revokeProjectFile(env, stranger.id, projectId, saved.id)).toBe(0);
  expect(await revokeProjectFile(env, user.id, projectId, saved.id)).toBe(1);

  expect((await call(saved.url, "GET")).status).toBe(404);
  expect(await sink.has(ref as never)).toBe(false);
  // Also with scanning off, and without asking the scanner again.
  for (const as of [on, scanning({ FILE_SCANNING: "off" })]) expect((await upload(as)).status).toBe(422);
  expect(scan).toHaveBeenCalledTimes(2);
  // The same bytes in another project keep their own answer, and the owner can still delete the file.
  expect((await call(twin.url, "GET")).status).toBe(200);
  expect((await call(saved.url, "DELETE")).status).toBe(204);
});
