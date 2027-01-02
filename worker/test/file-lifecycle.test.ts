/** #1083, #1084, #1101, #1102, #1103: attachments, origins, paging, uses, small pictures and unused images. */
import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import app from "../index";
import type { Env } from "../env";
import type { FileReference, ProjectFile } from "../../shared/files";
import { projectResourceSchema, type ProjectResource } from "../../shared/project-resources";
import { SEARCHES } from "../services/file-references";
import { priceTable, spendCeiling } from "../services/pricing";
import { reconcileProjectFiles, sweepProjectFileIndex } from "../services/project-file-index";
import { sweepUnusedAssets } from "../services/unused-assets";
import { json, registerUser, requestAs, resetDatabase, TEST_ORIGIN, type TestUser } from "./helpers";
import { createScene } from "./scene-fixtures";

const png = (marker: string) => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new TextEncoder().encode(marker)]);
const DAY = 86_400_000;
let owner: TestUser, other: TestUser, projectId: string, files: string;

const newProject = async (user: TestUser, title = "Hall") =>
  ((await (await requestAs(user, "/api/projects", json("POST", { title, category: "stage-design", chatType: "concept" }))).json()) as { id: string }).id;
const upload = async (marker: string, headers: Record<string, string> = {}, project = projectId, user = owner) => {
  const res = await requestAs(user, `/api/projects/${project}/files`, { method: "POST", body: png(marker), headers: { "Content-Type": "image/png", "X-Filename": `${marker}.png`, ...headers } });
  return { status: res.status, file: (await res.json()) as ProjectFile };
};
const list = async (query = "", user = owner, project = projectId) => {
  const res = await requestAs(user, `/api/projects/${project}/files${query}`);
  return { status: res.status, next: res.headers.get("X-Next-Cursor"), files: (res.status === 200 ? await res.json() : []) as ProjectFile[] };
};
const thumb = (file: ProjectFile, user = owner, body: BodyInit = png("small"), type = "image/png") =>
  requestAs(user, `${file.url}/thumbnail`, { method: "PUT", body, headers: { "Content-Type": type } });
const asset = async (user = owner) => ((await (await requestAs(user, "/api/assets", { method: "POST", body: png(crypto.randomUUID()), headers: { "Content-Type": "image/png" } })).json()) as { key: string }).key;
const removeAsset = (key: string, user = owner) => requestAs(user, `/api/assets/${key}`, { method: "DELETE", headers: { Origin: "https://example.com" } });
const breakdown = (user: TestUser, project: string, keys: string[]) => env.DB.prepare(
  "INSERT INTO breakdowns (id, user_id, project_id, brief, discipline, fixed_dimensions, reference_keys, header, rows, status, model_id, created_at, updated_at) VALUES (?, ?, ?, 'b', 'stage', '[]', ?, '{}', '[]', 'confirmed', 'synthetic', ?, ?)",
).bind(crypto.randomUUID(), user.id, project, JSON.stringify(keys), new Date().toISOString(), new Date().toISOString()).run();

beforeEach(async () => {
  await resetDatabase();
  for (let page = await env.BUCKET.list(); page.objects.length; page = await env.BUCKET.list()) await env.BUCKET.delete(page.objects.map((o) => o.key));
  owner = await registerUser("lifecycle@example.test");
  other = await registerUser("lifecycle-other@example.test");
  projectId = await newProject(owner);
  files = `/api/projects/${projectId}/files`;
});

describe("origin and listing", () => {
  it("lists a markup under its origin, with the photo it was made from", async () => {
    const photo = (await upload("photo")).file;
    const markup = await upload("markup", { "X-Origin": "markup", "X-Source-File": photo.id });
    expect(markup.file).toMatchObject({ origin: "markup", sourceFileId: photo.id });
    expect((await list("?origin=markup")).files).toEqual([markup.file]);
    expect((await list("?origin=upload")).files.map((f) => f.id)).toEqual([photo.id]);
    expect((await list("?origin=secret")).status).toBe(400);
  });

  it.each([["X-Origin", "import"], ["X-Origin", "generated"], ["X-Source-File", "0".repeat(64)]])("refuses %s: %s from a browser", async (name, value) => {
    expect((await upload("claimed", { [name]: value })).status).toBe(400);
    expect((await list()).files).toEqual([]);
  });

  it("pages without repeating or losing a file, also when two have the same time", async () => {
    for (const name of ["a", "b", "c", "d", "e"]) await upload(name);
    await env.DB.prepare("UPDATE project_files SET created_at = '2026-12-01T00:00:00.000Z'").run();
    const seen: string[] = [];
    let query = "?limit=2", pages = 0;
    for (;;) {
      const page = await list(query);
      expect(page.files.length).toBeLessThanOrEqual(2);
      seen.push(...page.files.map((f) => f.id));
      pages++;
      if (!page.next) break;
      query = `?limit=2&cursor=${encodeURIComponent(page.next)}`;
    }
    expect([pages, seen.length, new Set(seen).size]).toEqual([3, 5, 5]);
    for (const bad of ["?limit=0", "?limit=201", "?cursor=x"]) expect((await list(bad)).status).toBe(400);
  });

  it("finds files stored before the index, reads them as uploads, and drops rows whose file is gone", async () => {
    const id = "a".repeat(64);
    await env.BUCKET.put(`users/${owner.id}/projects/${projectId}/files/${id}`, png("old"), { httpMetadata: { contentType: "image/png" }, customMetadata: { filename: "old.png" } });
    expect((await list()).files).toMatchObject([{ id, name: "old.png", origin: "upload" }]);
    await env.BUCKET.delete(`users/${owner.id}/projects/${projectId}/files/${id}`);
    expect(await reconcileProjectFiles(env, owner.id, projectId)).toEqual({ added: 0, removed: 1 });
    expect(await reconcileProjectFiles(env, owner.id, projectId)).toEqual({ added: 0, removed: 0 });
    expect((await list()).files).toEqual([]);
  });

  it("rechecks an index only once it is a week old", async () => {
    await list();
    expect(await sweepProjectFileIndex(env, Date.now())).toBe(0);
    expect(await sweepProjectFileIndex(env, Date.now() + 8 * DAY)).toBe(1);
  });

  it("repairs the listing when an upload stopped after storing the bytes", async () => {
    const { file } = await upload("half");
    await env.DB.prepare("DELETE FROM project_files").run();
    expect((await upload("half")).status).toBe(200);
    expect((await list()).files.map((f) => f.id)).toEqual([file.id]);
  });
});

describe("deleting a file", () => {
  it("names what uses it, and deletes only after that is confirmed", async () => {
    const photo = (await upload("photo")).file;
    const key = `users/${owner.id}/projects/${projectId}/files/${photo.id}`;
    await upload("markup", { "X-Origin": "markup", "X-Source-File": photo.id });
    await breakdown(owner, projectId, [key]);
    expect((await requestAs(owner, `/api/projects/${projectId}/brief-draft`, json("PUT", {
      baseVersion: 0, mutationId: "lifecycle-1", brief: "Synthetic brief", discipline: "stage", references: [{ kind: "file", fileId: photo.id }], fields: {},
    }))).status).toBe(201);
    const refused = await requestAs(owner, photo.url, { method: "DELETE" });
    expect(refused.status).toBe(409);
    const { details } = (await refused.json()) as { details: { reason: string; usedBy: FileReference[] } };
    expect(details.reason).toBe("file_in_use");
    expect(details.usedBy.map((use) => use.kind).sort()).toEqual(["breakdown", "draft", "file"]);
    expect(JSON.stringify(details)).not.toContain("users/");
    expect(((await (await requestAs(owner, `${photo.url}/uses`)).json()) as { usedBy: FileReference[] }).usedBy).toHaveLength(3);
    expect((await requestAs(owner, photo.url)).status).toBe(200);

    expect((await requestAs(owner, `${photo.url}?confirm=used`, { method: "DELETE" })).status).toBe(204);
    expect((await requestAs(owner, photo.url)).status).toBe(404);
    expect((await list()).files.map((f) => f.origin)).toEqual(["markup"]);
  });

  it("does not count the same bytes in another project or another account", async () => {
    const { file } = await upload("same");
    const twin = await newProject(owner, "Hall");
    const copy = (await upload("same", {}, twin)).file;
    await breakdown(owner, twin, [`users/${owner.id}/projects/${twin}/files/${copy.id}`]);
    const theirs = await newProject(other, "Hall");
    await breakdown(other, theirs, [`users/${other.id}/projects/${theirs}/files/${file.id}`]);
    expect((await requestAs(owner, file.url, { method: "DELETE" })).status).toBe(204);
    expect((await requestAs(owner, copy.url)).status).toBe(200);
  });

  it("finishes a deletion that stopped after the bytes were gone", async () => {
    const { file } = await upload("cut");
    await thumb(file);
    await list();
    await env.BUCKET.delete(`users/${owner.id}/projects/${projectId}/files/${file.id}`);
    expect((await list()).files).toHaveLength(1);
    expect((await requestAs(owner, file.url, { method: "DELETE" })).status).toBe(404);
    expect((await list()).files).toEqual([]);
    expect((await env.BUCKET.list({ prefix: `users/${owner.id}/projects/` })).objects).toEqual([]);
  });
});

describe("small pictures", () => {
  it("are listed and served to the owner only, and go with the file", async () => {
    const { file } = await upload("photo");
    expect((await list()).files[0].thumbnailUrl).toBeUndefined();
    expect((await requestAs(owner, `${file.url}?variant=thumb`)).status).toBe(404);
    expect((await thumb(file, other)).status).toBe(404);
    expect((await thumb(file)).status).toBe(204);
    const [{ thumbnailUrl }] = (await list()).files;
    const served = await requestAs(owner, thumbnailUrl!);
    expect(new Uint8Array(await served.arrayBuffer())).toEqual(png("small"));
    expect(served.headers.get("Cache-Control")).toBe("private, no-store");
    expect((await requestAs(other, thumbnailUrl!)).status).toBe(404);
    expect((await requestAs(owner, file.url, { method: "DELETE" })).status).toBe(204);
    expect((await requestAs(owner, thumbnailUrl!)).status).toBe(404);
    expect((await env.BUCKET.list({ prefix: `users/${owner.id}/projects/` })).objects).toEqual([]);
  });

  it("refuses one that is too large, mislabelled or for a file that is not an image", async () => {
    const { file } = await upload("photo");
    const big = new Uint8Array(65 * 1024); big.set(png("big"));
    expect((await thumb(file, owner, big)).status).toBe(413);
    expect((await thumb(file, owner, new TextEncoder().encode("<svg/>"))).status).toBe(415);
    expect((await thumb(file, owner, "<svg/>", "image/svg+xml")).status).toBe(400);
    const pdf = (await (await requestAs(owner, files, { method: "POST", body: "%PDF-1.4", headers: { "Content-Type": "application/pdf", "X-Filename": "a.pdf" } })).json()) as ProjectFile;
    expect((await thumb(pdf)).status).toBe(400);
  });

  it("are refused, like the file, once its check is withdrawn", async () => {
    const { file } = await upload("photo");
    await thumb(file);
    await env.DB.prepare(`INSERT INTO project_media_versions (project_id,tenant_id,source_id,revision,digest,byte_length,policy_version,verifier,state,created_at,updated_at)
      VALUES (?,?,'project-file:synthetic:image/png',?,?,1,'v1','synthetic','revoked',1,1)`).bind(projectId, owner.id, file.id, file.id).run();
    expect((await requestAs(owner, `${file.url}?variant=thumb`)).status).toBe(404);
    const [listed] = (await list()).files;
    expect([listed.status, listed.thumbnailUrl]).toEqual(["withdrawn", undefined]);
  });

  it("does not come back when it arrives after its file was deleted", async () => {
    const { file } = await upload("photo");
    const key = `users/${owner.id}/projects/${projectId}/files/${file.id}`;
    const { default: app } = await import("../index");
    const BUCKET = new Proxy(env.BUCKET, { get: (target, name) => name === "put"
      ? async (...args: unknown[]) => { const done = await (target.put as Function).apply(target, args); await target.delete(key); return done; }
      : typeof target[name as keyof R2Bucket] === "function" ? (target[name as keyof R2Bucket] as Function).bind(target) : undefined });
    const late = Object.create(env, { BUCKET: { value: BUCKET, enumerable: true } }) as Env;
    const res = await app.fetch(new Request(`https://example.com${file.url}/thumbnail`, { method: "PUT", body: png("late"), headers: { Cookie: owner.cookie, "Content-Type": "image/png" } }), late);
    expect(res.status).toBe(404);
    expect((await env.BUCKET.list({ prefix: `users/${owner.id}/projects/` })).objects).toEqual([]);
  });
});

describe("chat attachments", () => {
  let chat: string;
  const send = (url: string, extra: Record<string, unknown> = {}) => requestAs(owner, `/api/chats/${chat}/messages`, json("POST", {
    content: "Synthetic", attachments: [{ id: "x", name: "lie.exe", type: "other", size: 1, url, ...extra }],
  }));
  const saved = async () => ((await (await requestAs(owner, `/api/chats/${chat}/messages`)).json()) as { attachments?: unknown[] }[]);
  beforeEach(async () => {
    chat = ((await (await requestAs(owner, `/api/projects/${projectId}/chats`, json("POST", { title: "Chat" }))).json()) as { id: string }).id;
  });

  it("refuses another project's or account's file, a data URL and a file that is gone, and saves nothing", async () => {
    const mine = await newProject(owner, "Second"), theirs = await newProject(other);
    const elsewhere = (await upload("one", {}, mine)).file, foreign = (await upload("two", {}, theirs, other)).file, gone = (await upload("three")).file;
    await requestAs(owner, gone.url, { method: "DELETE" });
    expect((await send(elsewhere.url)).status).toBe(403);
    expect((await send(foreign.url)).status).toBe(403);
    expect((await send(`users/${other.id}/2026-12-01/asset-1.png`)).status).toBe(403);
    expect((await send("data:image/png;base64,AAAA")).status).toBe(400);
    expect((await send("https://example.com/a.png")).status).toBe(400);
    expect((await send(gone.url)).status).toBe(400);
    expect(await saved()).toEqual([]);
  });

  it("is accepted with a picture, and the picture is there when the chat is opened again", async () => {
    const { file } = await upload("photo", { "X-Origin": "chat-attachment" });
    // Synthetic: no image price or spend ceiling is approved, and no model is reached.
    const price = { kind: "image", provider: "workersai", quality: "draft" as const, credits: 3, minutes: 1 };
    priceTable.push(price);
    spendCeiling.approved = { accountCredits: 100, totalCredits: 100, days: 30 };
    try {
      await env.DB.prepare("INSERT INTO workspace_credit_wallets (user_id, funded_microcredits) VALUES (?, 100000000)").bind(owner.id).run();
      const target = { ...env, EXECUTION_POLICY: "hosted-legacy", AI: { run: async (model: string) => (model.includes("flux") ? { image: btoa("synthetic") } : { response: "refined" }) } } as unknown as Env;
      const context = createExecutionContext();
      const sent = await app.fetch(new Request(`${TEST_ORIGIN}/api/chats/${chat}/messages`, {
        ...json("POST", { content: "Like this hall", attachments: [{ id: file.id, name: file.name, type: "image", size: file.size, url: file.url }], confirm: { credits: price.credits, operationId: crypto.randomUUID() } }),
        headers: { "Content-Type": "application/json", Origin: TEST_ORIGIN, Cookie: owner.cookie },
      }), target, context);
      await waitOnExecutionContext(context);
      expect(sent.status).toBe(201);
    } finally {
      priceTable.splice(priceTable.indexOf(price), 1);
      spendCeiling.approved = null;
    }
    expect((await saved()).flatMap((message) => message.attachments ?? [])).toEqual([{ id: file.id, name: "photo.png", type: "image", size: file.size, url: file.url }]);
  });

  it("keeps what the server knows about the file, not what the message says", async () => {
    const { checkedAttachments } = await import("../services/chat-attachments");
    const { file } = await upload("photo", { "X-Origin": "chat-attachment" });
    expect(await checkedAttachments(env, owner.id, projectId, [{ url: file.url }])).toEqual([
      { id: file.id, name: "photo.png", type: "image", size: file.size, url: file.url },
    ]);
    await expect(checkedAttachments(env, owner.id, projectId, [{ url: file.url }, { url: file.url }])).rejects.toMatchObject({ status: 400 });
  });
});

describe("unused reference images", () => {
  const sweep = (days: string | undefined, now: number) => sweepUnusedAssets(Object.create(env, { ASSET_RETENTION_DAYS: { value: days } }) as Env, now);

  it("are deleted by their owner, unless something still uses them", async () => {
    const free = await asset(), used = await asset();
    await breakdown(owner, projectId, [used]);
    expect((await removeAsset(free, other)).status).toBe(403);
    expect((await removeAsset(free)).status).toBe(204);
    expect(await env.BUCKET.head(free)).toBeNull();
    expect((await removeAsset(free)).status).toBe(404);
    const refused = await removeAsset(used);
    expect(refused.status).toBe(409);
    expect(await env.BUCKET.head(used)).not.toBeNull();
    // Only uploads: a project file or a scene's own media is never reached this way.
    const { file } = await upload("photo");
    expect((await removeAsset(`users/${owner.id}/projects/${projectId}/files/${file.id}`)).status).toBe(404);
  });

  it("are swept only after the retention the owner set, and never while used", async () => {
    const free = await asset(), used = await asset();
    await breakdown(owner, projectId, [used]);
    for (const off of [undefined, "", "0", "soon"]) expect(await sweep(off, Date.now() + 999 * DAY)).toBeNull();
    expect(await sweep("30", Date.now() + 29 * DAY)).toEqual({ removed: 0, kept: 0 });
    expect(await sweep("30", Date.now() + 31 * DAY)).toEqual({ removed: 1, kept: 1 });
    expect(await sweep("30", Date.now() + 31 * DAY)).toEqual({ removed: 0, kept: 1 });
    expect([await env.BUCKET.head(free), !!(await env.BUCKET.head(used))]).toEqual([null, true]);
  });

  it("reaches an unused image behind many that are used", async () => {
    const keys = [await asset(), await asset(), await asset()].sort(), start = Date.now() + 31 * DAY;
    await breakdown(owner, projectId, keys.slice(0, 2));
    const on = Object.create(env, { ASSET_RETENTION_DAYS: { value: "30" } }) as Env;
    for (let hour = 0; hour < 3; hour++) await sweepUnusedAssets(on, start + hour * 3_600_000, 1);
    expect(await Promise.all(keys.map(async (key) => !!(await env.BUCKET.head(key))))).toEqual([true, true, false]);
  });

  it("searches every table that could name a file", async () => {
    // A new table goes here only if it cannot hold a file ID or an image key.
    // Checks and receipts of packages (#1488, #1491) note digests of what was sent; they use no project file.
    // Dead-letter receipts are job/package IDs only; alert state is section, reason and time.
    const CANNOT = /^(_cf_|d1_|sqlite_|fleet_|admin_|alert_state$|dead_letters$|api_tokens$|auth_events$|build_dimension_checks$|build_parts$|connector_|credit_|export_dispatches$|export_files$|export_repairs$|export_validation|live_link_|notifications$|oauth_|package_|password_resets$|project_chats$|project_estimate_archives$|project_media_versions$|project_versions$|publication_acknowledgements$|request_|review_|scene_commands$|scene_links$|scheduled_runs$|service_|sessions$|sprints$|stripe_|tasks$|telemetry_control$|workspace_credit_)/;
    const { results } = await env.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all<{ name: string }>();
    const searched = new Set(SEARCHES.map((s) => s.table));
    expect(results.map((t) => t.name).filter((name) => !searched.has(name) && !CANNOT.test(name))).toEqual([]);
  });
});

describe("a saved plan", () => {
  it("counts as a use of the files its steps were given and made, in its own project", async () => {
    const [given, made, unused] = [(await upload("given")).file, (await upload("made")).file, (await upload("unused")).file];
    const time = new Date().toISOString(), scene = (await createScene(owner)).id;
    // The first plan has no project of its own, only a scene.
    for (const [id, project, onScene, json] of [["plan-a", null, scene, "{}"], ["plan-b", projectId, null, JSON.stringify({ inputs: [{ step: "still", sha256: given.id }] })]])
      await env.DB.prepare("INSERT INTO generation_plans (id, user_id, project_id, scene_id, request_id, request_sha256, plan_json, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?1, 'x', ?5, ?6, ?6)")
        .bind(id, owner.id, project, onScene, json, time).run();
    await env.DB.prepare("UPDATE scenes SET project_id = ? WHERE id = ?").bind(projectId, scene).run();
    await env.DB.prepare("INSERT INTO generation_plan_steps (plan_id, step_id, user_id, outputs_json, updated_at) VALUES ('plan-a', 'still', ?, ?, ?)").bind(owner.id, JSON.stringify([made.id]), time).run();
    const uses = async (file: ProjectFile) => ((await (await requestAs(owner, `${file.url}/uses`)).json()) as { usedBy: FileReference[] }).usedBy;
    expect(await uses(made)).toEqual([{ kind: "plan", id: "plan-a", name: null, deleted: false }]);
    expect(await uses(given)).toEqual([{ kind: "plan", id: "plan-b", name: null, deleted: false }]);
    expect(await uses(unused)).toEqual([]);
    expect((await requestAs(owner, made.url, { method: "DELETE" })).status).toBe(409);
  });
});

describe("one list of everything a project holds", () => {
  const resources = async (query = "", user = owner, project = projectId) => {
    const res = await requestAs(user, `/api/projects/${project}/resources${query}`);
    return { status: res.status, ...((await res.json()) as { resources: ProjectResource[]; next: string | null }) };
  };

  it("shows files and brief images with their origin, and pages through them", async () => {
    const { file } = await upload("photo");
    await thumb(file);
    const image = await asset();
    await breakdown(owner, projectId, [image, `users/${owner.id}/projects/${projectId}/files/${file.id}`]);
    const all = await resources();
    for (const item of all.resources) projectResourceSchema.parse(item);
    expect(all.resources.map((r) => [r.kind, r.origin]).sort()).toEqual([["file", "upload"], ["reference", "reference"]]);
    expect(all.resources.find((r) => r.kind === "file")).toMatchObject({
      digest: file.id, version: file.id, status: "ready", approvedUses: [], thumbnailUrl: `${file.url}?variant=thumb`, actions: ["open", "download", "uses", "delete"],
    });
    const first = await resources("?limit=1");
    const second = await resources(`?limit=1&cursor=${encodeURIComponent(first.next!)}`);
    expect([...first.resources, ...second.resources]).toEqual(all.resources);
    expect(second.next).toBeNull();
    expect((await resources("?kind=file")).resources).toHaveLength(1);
    expect((await resources("?kind=secret")).status).toBe(400);
  });

  it("keeps two projects with the same plan name apart, for the list, count and picture", async () => {
    const second = await newProject(owner, "Hall"), theirs = await newProject(other, "Hall");
    const a = (await upload("plan-a", { "X-Filename": "plan.png" })).file;
    const b = (await upload("plan-b", { "X-Filename": "plan.png" }, second)).file;
    const c = (await upload("plan-c", { "X-Filename": "plan.png" }, theirs, other)).file;
    await thumb(b);
    expect((await resources()).resources.map((r) => r.id)).toEqual([a.id]);
    expect((await resources("", owner, second)).resources.map((r) => r.id)).toEqual([b.id]);
    expect((await resources("", owner, theirs)).status).toBe(404);
    // One project's address with another's file.
    expect((await requestAs(owner, `/api/projects/${projectId}/files/${b.id}?variant=thumb`)).status).toBe(404);
    expect((await requestAs(owner, `/api/projects/${projectId}/files/${c.id}`)).status).toBe(404);
  });
});
