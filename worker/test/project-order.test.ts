import { env } from "cloudflare:test";
import { beforeEach, expect, it } from "vitest";
import { json, requestAs, resetDatabase } from "./helpers";
import { input, ops, sceneFor } from "./lens-helpers";
import type { Project } from "../../shared/schema";
import type { Scene } from "../../shared/scene";

beforeEach(resetDatabase);

type User = Parameters<typeof requestAs>[0];
const projects = async (user: User) => (await (await requestAs(user, "/api/projects")).json()) as Project[];
const create = async (user: User, title: string) =>
  (await (await requestAs(user, "/api/projects", json("POST", { title, category: "stage-design", chatType: "concept" }))).json()) as Project;
const backdate = (table: "projects" | "scenes", id: string, at: string) =>
  env.DB.prepare(`UPDATE ${table} SET updated_at = ? WHERE id = ?`).bind(at, id).run();

it("lists the project last worked in first, when only its scene changed (#353)", async () => {
  const { user, scene } = await sceneFor("order-a@example.test", "stage");
  const older = scene.projectId;
  const newer = await create(user, "Newer");
  await backdate("projects", older, "2026-01-01T00:00:00.000Z");
  await backdate("scenes", scene.id, "2026-01-02T00:00:00.000Z");
  await backdate("projects", newer.id, "2026-02-01T00:00:00.000Z");
  let listed = await projects(user);
  expect(listed.map((p) => p.id)).toEqual([newer.id, older]);
  // The scene is later than its project's own row, and the project says so.
  expect(listed[1].updatedAt).toBe("2026-01-02T00:00:00.000Z");

  expect((await ops(user, scene, [{ type: "add", object: input("box") }])).status).toBe(200);
  const edited = (await (await requestAs(user, `/api/scenes/${scene.id}`)).json()) as Scene;
  expect(edited.revision).toBe(scene.revision + 1);
  listed = await projects(user);
  expect(listed.map((p) => p.id)).toEqual([older, newer.id]);
  expect(Date.parse(listed[0].updatedAt)).toBeGreaterThan(Date.parse("2026-02-01T00:00:00.000Z"));
  const one = (await (await requestAs(user, `/api/projects/${older}`)).json()) as Project;
  expect(one.updatedAt).toBe(listed[0].updatedAt);

  // Renaming the other project is also work in it.
  await backdate("scenes", scene.id, "2026-03-01T00:00:00.000Z");
  expect((await requestAs(user, `/api/projects/${newer.id}`, json("PATCH", { title: "Renamed" }))).status).toBe(200);
  expect((await projects(user)).map((p) => p.title)[0]).toBe("Renamed");
});

it("reads only the owner's scenes, and writes nothing to the project", async () => {
  const a = await sceneFor("order-b@example.test", "stage");
  const b = await sceneFor("order-c@example.test", "stage");
  await backdate("projects", a.scene.projectId, "2026-01-01T00:00:00.000Z");
  // A row that names another owner's project never moves that project.
  await env.DB.prepare("UPDATE scenes SET project_id = ?, updated_at = ? WHERE id = ?").bind(a.scene.projectId, "2027-01-01T00:00:00.000Z", b.scene.id).run();
  await backdate("scenes", a.scene.id, "2026-01-05T00:00:00.000Z");
  const listed = await projects(a.user);
  expect(listed).toHaveLength(1);
  expect(listed[0].updatedAt).toBe("2026-01-05T00:00:00.000Z");
  const row = await env.DB.prepare("SELECT updated_at FROM projects WHERE id = ?").bind(a.scene.projectId).first<{ updated_at: string }>();
  expect(row?.updated_at).toBe("2026-01-01T00:00:00.000Z");
});
