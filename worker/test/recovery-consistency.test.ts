/** #131: read-only recovery measures over synthetic D1 rows and R2 objects. */
import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { json, makeSuperAdmin, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";
import { ownerOfKey, recoveryReport, recoverySection } from "../services/recovery/consistency";

let user: TestUser;
let sceneId: string;

beforeEach(async () => {
  await resetDatabase();
  const listed = await env.BUCKET.list({ prefix: "users/" });
  if (listed.objects.length) await env.BUCKET.delete(listed.objects.map((o) => o.key));
  user = await registerUser("recovery@example.test");
  const project = (await (await requestAs(user, "/api/projects", json("POST", { title: "Drill", category: "stage-design", chatType: "concept" }))).json()) as { id: string };
  const scene = await requestAs(user, `/api/projects/${project.id}/scenes`, json("POST", { title: "Drill scene" }));
  sceneId = ((await scene.json()) as { id: string }).id;
});

const job = (id: string, status: string, keys: string[], extra: { retryOf?: string; finishedAt?: string } = {}) =>
  env.DB.prepare(
    `INSERT INTO generation_jobs (id, user_id, kind, status, prompt, output_keys, retry_of, finished_at)
     VALUES (?, ?, 'prompt', ?, 'synthetic', ?, ?, ?)`,
  )
    .bind(id, user.id, status, JSON.stringify(keys), extra.retryOf ?? null, extra.finishedAt ?? null)
    .run();

it("maps only job- and package-owned keys to their rows", () => {
  expect(ownerOfKey("users/u/models/job-1.glb")).toEqual({ table: "generation_jobs", id: "job-1" });
  expect(ownerOfKey("users/u/models/job-1/preview.png")).toEqual({ table: "generation_jobs", id: "job-1" });
  expect(ownerOfKey("users/u/layouts/job-2/layout.json")).toEqual({ table: "generation_jobs", id: "job-2" });
  expect(ownerOfKey("users/u/worlds/obj/job-3/world.spz")).toEqual({ table: "generation_jobs", id: "job-3" });
  expect(ownerOfKey("users/u/exports/pkg-1/scene.glb")).toEqual({ table: "export_packages", id: "pkg-1" });
  // Uploads with no owning row are never orphans.
  expect(ownerOfKey("users/u/worlds/scans/scan_1.ply")).toBeNull();
  expect(ownerOfKey("users/u/2026-12-09/asset_1.png")).toBeNull();
  expect(ownerOfKey("shared/thing.glb")).toBeNull();
  const sha = "a".repeat(64);
  expect(ownerOfKey(`users/u/projects/p1/files/${sha}`)).toEqual({ table: "projects", id: "u/p1" });
  expect(ownerOfKey("users/u/projects/p1/other")).toBeNull();
});

it("reports missing objects, orphaned objects and retries without keys or prompts", async () => {
  const now = Date.now();
  const recent = new Date(now - 60_000).toISOString();
  await env.BUCKET.put(`users/${user.id}/models/job-ok.glb`, new Uint8Array([1]));
  await job("job-ok", "succeeded", [`users/${user.id}/models/job-ok.glb`], { finishedAt: recent });
  // Its row says succeeded, but the object was lost.
  await job("job-lost", "succeeded", [`users/${user.id}/models/job-lost.glb`], { finishedAt: recent });
  await job("job-failed", "failed", [], { finishedAt: recent });
  await job("job-retry", "queued", [], { retryOf: "job-failed" });
  // Objects left behind by a job whose row was removed.
  await env.BUCKET.put(`users/${user.id}/models/job-gone/a.glb`, new Uint8Array([1]));
  await env.BUCKET.put(`users/${user.id}/models/job-gone/b.png`, new Uint8Array([1]));
  // An upload with no owning row is not an orphan.
  await env.BUCKET.put(`users/${user.id}/worlds/scans/scan_1.ply`, new Uint8Array([1]));

  await env.DB.prepare(
    "INSERT INTO export_packages (id, user_id, scene_id, kind, snapshot, status, r2_prefix) VALUES ('pkg-1', ?, ?, 'previs', '{}', 'succeeded', ?)",
  )
    .bind(user.id, sceneId, `users/${user.id}/exports/pkg-1/`)
    .run();
  await env.DB.prepare(
    "INSERT INTO export_files (id, package_id, path, writer, fidelity, r2_key, status) VALUES ('file-1', 'pkg-1', 'scene.glb', 'glb', 'exact', ?, 'succeeded')",
  )
    .bind(`users/${user.id}/exports/pkg-1/scene.glb`)
    .run();

  const report = await recoveryReport(env, { nowMs: now });
  expect(report.retries).toEqual({ continuationsLast24h: 1, failedLast24h: 1 });
  expect(report.deadLetters).toMatchObject({ observable: true, last24h: 0 });
  expect(report.missing).toEqual([
    { source: "generation_jobs", rowsChecked: 2, rowsWithMissingObjects: 1, sample: ["job-lost"], truncated: false },
    { source: "export_files", rowsChecked: 1, rowsWithMissingObjects: 1, sample: ["file-1"], truncated: false },
  ]);
  expect(report.orphans).toEqual({ objectsListed: 4, orphanedObjects: 2, orphanedOwners: ["job-gone"], truncated: false });

  // Sanitized: no R2 key, user id or prompt anywhere in the report.
  const text = JSON.stringify(report);
  expect(text).not.toContain("users/");
  expect(text).not.toContain(user.id);
  expect(text).not.toContain("synthetic");
});

it("says when a bound cut the check short", async () => {
  for (let i = 0; i < 3; i++) {
    await env.BUCKET.put(`users/${user.id}/models/job-${i}.glb`, new Uint8Array([1]));
    await job(`job-${i}`, "succeeded", [`users/${user.id}/models/job-${i}.glb`]);
  }
  const report = await recoveryReport(env, { rowLimit: 2, listLimit: 2 });
  expect(report.missing[0]).toMatchObject({ rowsChecked: 2, rowsWithMissingObjects: 0, truncated: true });
  expect(report.orphans).toMatchObject({ objectsListed: 2, truncated: true });
});

it("reports project files whose project is gone or belongs to someone else (#152 layout)", async () => {
  const projects = (await (await requestAs(user, "/api/projects")).json()) as { id: string }[];
  const live = projects[0].id;
  const sha = "b".repeat(64);
  await env.BUCKET.put(`users/${user.id}/projects/${live}/files/${sha}`, new Uint8Array([1]));
  await env.BUCKET.put(`users/${user.id}/projects/deleted-project/files/${sha}`, new Uint8Array([1]));
  // A live project id under another user's prefix does not own the object.
  await env.BUCKET.put(`users/someone-else/projects/${live}/files/${sha}`, new Uint8Array([1]));
  const report = await recoveryReport(env);
  expect(report.orphans.orphanedObjects).toBe(2);
  expect(report.orphans.orphanedOwners.sort()).toEqual(["deleted-project", live].sort());
  expect(JSON.stringify(report)).not.toContain(user.id);
});

describe("admin read model: GET /api/admin/recovery", () => {
  it("is served to a super admin only, ok on a consistent store", async () => {
    const admin = await makeSuperAdmin(await registerUser("recovery-admin@example.test"), "sub-recovery-admin");
    await env.BUCKET.put(`users/${user.id}/models/job-ok.glb`, new Uint8Array([1]));
    await job("job-ok", "succeeded", [`users/${user.id}/models/job-ok.glb`], { finishedAt: new Date().toISOString() });
    expect((await requestAs(user, "/api/admin/recovery")).status).toBe(403);
    const res = await requestAs(admin, "/api/admin/recovery");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { status: string; reason: string | null; sourceAsOf: string; data: { missing: unknown[] } };
    expect(body).toMatchObject({ status: "ok", reason: null });
    expect(body.sourceAsOf).toEqual(expect.any(String));
    expect(body.data.missing).toHaveLength(2);
  });

  it("degrades on missing or orphaned objects and names them by id only", async () => {
    await job("job-lost", "succeeded", [`users/${user.id}/models/job-lost.glb`], { finishedAt: new Date().toISOString() });
    await env.BUCKET.put(`users/${user.id}/models/job-gone.glb`, new Uint8Array([1]));
    const section = await recoverySection(env);
    expect(section.status).toBe("degraded");
    expect(section.reason).toBe("1 row(s) name an object R2 no longer holds; 1 object(s) have no owning row");
    const text = JSON.stringify(section);
    for (const leak of ["users/", user.id, "synthetic", "recovery@example.test"]) expect(text).not.toContain(leak);
    expect(text).toContain("job-lost");
  });

  it("says a bound cut the check short instead of reporting a full pass", async () => {
    for (let i = 0; i < 3; i++) {
      await env.BUCKET.put(`users/${user.id}/models/job-${i}.glb`, new Uint8Array([1]));
      await job(`job-${i}`, "succeeded", [`users/${user.id}/models/job-${i}.glb`]);
    }
    const section = await recoverySection(env, { rowLimit: 2, listLimit: 2 });
    expect(section.status).toBe("ok");
    expect(section.reason).toBe("partial check: bound reached for generation_jobs, R2 listing");
  });

  it("is unavailable with no figures when the store cannot be read", async () => {
    const broken = { ...env, DB: { prepare: () => { throw new Error("synthetic D1 outage users/secret-key"); } } } as unknown as typeof env;
    const section = await recoverySection(broken);
    expect(section).toEqual({ status: "unavailable", asOf: expect.any(String), sourceAsOf: null, reason: "source query failed" });
  });
});
