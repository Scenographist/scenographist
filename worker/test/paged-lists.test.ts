/** Projects and scenes in pages, searched on the server (#1089), and a project's status (#1087). */
import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it, onTestFinished } from "vitest";
import type { DashboardScene, DashboardScenePage, Project, ProjectListItem } from "../../shared/schema";
import type { Take } from "../../shared/takes";
import { PAGE_LIMIT, readCursor, writeCursor, type Page } from "../../shared/paging";
import { priceTable, spendCeiling } from "../services/pricing";
import { json, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";

let user: TestUser, other: TestUser;
beforeEach(async () => {
  await resetDatabase();
  user = await registerUser("pages@example.test");
  other = await registerUser("pages-other@example.test");
});
const get = async <T>(path: string, as = user) => {
  const res = await requestAs(as, path);
  expect(res.status, path).toBe(200);
  return (await res.json()) as T;
};
const at = (n: number) => `2026-01-01T00:00:${String(n).padStart(2, "0")}.000Z`;
async function project(title: string, n: number, as = user, category = "stage-design") {
  const { id } = (await (await requestAs(as, "/api/projects", json("POST", { title, category, chatType: "concept" }))).json()) as Project;
  await env.DB.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").bind(at(n), id).run();
  return id;
}
async function scene(projectId: string, title: string, n: number, as = user, columns: { discipline?: string; stage?: string; objects?: number } = {}) {
  const id = `scene-${title.toLowerCase().replace(/\W+/g, "-")}-${n}`;
  const box = { id: "b", name: "Box", kind: "box", visible: true, position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, size: { width: 1, depth: 1, height: 1 } };
  await env.DB.prepare("INSERT INTO scenes (id,project_id,user_id,title,discipline,bounds,graph,revision,stage,created_at,updated_at) VALUES (?1,?2,?3,?4,?5,?6,?7,1,?8,?9,?9)")
    .bind(id, projectId, as.id, title, columns.discipline ?? "stage", '{"width":4,"depth":3,"height":2}',
      JSON.stringify({ objects: Array.from({ length: columns.objects ?? 0 }, (_, i) => ({ ...box, id: `b${i}` })) }), columns.stage ?? "brief", at(n)).run();
  return id;
}
async function walk<T extends { id: string }>(path: string, limit: number, between = async (_page: number) => {}) {
  const pages: T[][] = [];
  let next: string | null = "", total = 0;
  while (next !== null) {
    const page: Page<T> = await get<Page<T>>(`${path}${path.includes("?") ? "&" : "?"}limit=${limit}${next && `&cursor=${encodeURIComponent(next)}`}`);
    pages.push(page.items);
    ({ next, total } = page);
    await between(pages.length);
  }
  return { pages, all: pages.flat(), total };
}

describe("scenes", () => {
  it("gives the same scenes in pages as in one list, and only the person's own", async () => {
    const mine = await project("Mine", 1), theirs = await project("Theirs", 1, other);
    for (let n = 0; n < 7; n++) await scene(mine, `Room ${n}`, n < 4 ? 5 : n, user, { objects: n }); // five share a time
    await scene(theirs, "Room secret", 9, other);
    const whole = await get<DashboardScene[]>("/api/dashboard/scenes");
    expect(whole.map((s) => [s.title, s.objectCount])).toEqual([6, 0, 1, 2, 3, 5, 4].map((n) => [`Room ${n}`, n]));
    const { pages, all, total } = await walk<DashboardScene>("/api/dashboard/scenes", 3);
    expect(pages.map((p) => p.length)).toEqual([3, 3, 1]);
    expect(all).toEqual(whole);
    expect(total).toBe(7);
    // Only the newest scene carries its plan.
    expect(all.map((s) => !!s.plan)).toEqual([true, false, false, false, false, false, false]);
    expect(all[0].plan).toHaveLength(6);
  });

  it("repeats nothing and skips no unedited scene when scenes change between pages", async () => {
    const mine = await project("Mine", 1), ids: string[] = [];
    for (let n = 0; n < 9; n++) ids.push(await scene(mine, `Room ${n}`, n));
    const { all } = await walk<DashboardScene>("/api/dashboard/scenes", 3, async (page) => {
      if (page !== 1) return;
      await env.DB.batch([
        env.DB.prepare("UPDATE scenes SET updated_at = ? WHERE id IN (?, ?)").bind(at(50), ids[8], ids[4]),
        env.DB.prepare("DELETE FROM scenes WHERE id = ?").bind(ids[6]), // the row the cursor stands on
      ]);
    });
    expect(all.map((s) => s.id)).toEqual([8, 7, 6, 5, 3, 2, 1, 0].map((n) => ids[n]));
    expect((await get<DashboardScenePage>("/api/dashboard/scenes?limit=1")).items[0].id).toBe(ids[4]);
  });

  it("filters as the page does", async () => {
    const mine = await project("Mine", 1);
    await scene(mine, "ÉCLAIR hall", 1, user, { stage: "lit" });
    await scene(mine, "Éclair 100% _x", 2, user, { discipline: "film", stage: "lit" });
    const packed = await scene(mine, "Hall", 3);
    await env.DB.prepare("INSERT INTO export_packages (id,user_id,scene_id,kind,status,snapshot,options,r2_prefix) VALUES ('p1',?,?,'bim','succeeded','{}','{}','')").bind(user.id, packed).run();
    const whole = await get<DashboardScene[]>("/api/dashboard/scenes");
    const same = async (query: string, keep: (s: DashboardScene) => boolean, count: number) => {
      const page = await get<DashboardScenePage>(`/api/dashboard/scenes?limit=50&${query}`);
      expect(page.items.map((s) => s.id), query).toEqual(whole.filter(keep).map((s) => s.id));
      expect([page.items.length, page.total], query).toEqual([count, count]);
      expect(page.formats).toEqual(["bim"]);
    };
    const has = (text: string) => (s: DashboardScene) => s.title.toLowerCase().includes(text);
    await same(`q=${encodeURIComponent(" éclair ")}`, has("éclair"), 2);
    await same("q=%25", has("%"), 1);
    await same("q=_", has("_"), 1);
    await same("discipline=film&stage=lit", (s) => s.discipline === "film" && s.stage === "lit", 1);
    await same("format=bim", (s) => s.handoffFormats.includes("bim"), 1);
    await same("q=nothing", () => false, 0);
  });

  it("lists the scenes of one project, in pages and with the other filters", async () => {
    const mine = await project("Mine", 1), second = await project("Second", 2), empty = await project("Empty", 3);
    for (let n = 0; n < 5; n++) await scene(mine, `Room ${n}`, n, user, { objects: 1, stage: n < 2 ? "lit" : "brief" });
    const elsewhere = await scene(second, "Room elsewhere", 9);
    const packed = env.DB.prepare("INSERT INTO export_packages (id,user_id,scene_id,kind,status,snapshot,options,r2_prefix) VALUES (?,?,?,?,'succeeded','{}','{}','')");
    await env.DB.batch([packed.bind("p1", user.id, elsewhere, "bim"), packed.bind("p2", user.id, "scene-room-0-0", "stage")]);
    const path = `/api/dashboard/scenes?project=${mine}`;
    const whole = await get<DashboardScene[]>(path);
    expect(whole.map((s) => [s.title, s.projectId])).toEqual([4, 3, 2, 1, 0].map((n) => [`Room ${n}`, mine]));
    const { all, pages, total } = await walk<DashboardScene>(path, 2);
    expect(pages.map((p) => p.length)).toEqual([2, 2, 1]);
    expect(all).toEqual(whole);
    expect(total).toBe(5);
    expect(all.map((s) => !!s.plan)).toEqual([true, false, false, false, false]); // its own newest scene
    const lit = await get<DashboardScenePage>(`${path}&limit=50&stage=lit&q=room`);
    expect([lit.items.map((s) => s.title), lit.total, lit.formats]).toEqual([["Room 1", "Room 0"], 2, ["stage"]]);
    expect(await get(`/api/dashboard/scenes?project=${empty}&limit=5`)).toEqual({ items: [], next: null, total: 0, formats: [] });
    // Without a project the list is as before.
    expect(await get<DashboardScenePage>("/api/dashboard/scenes?limit=50")).toMatchObject({ total: 6, formats: ["bim", "stage"] });
  });

  it("answers 404 for a project of another account, a deleted one and one that never was", async () => {
    const theirs = await project("Theirs", 1, other), gone = await project("Gone", 1);
    await scene(theirs, "Secret", 1, other);
    await scene(gone, "Old", 1);
    expect((await requestAs(user, `/api/projects/${gone}`, { method: "DELETE" })).ok).toBe(true);
    for (const id of [theirs, gone, "never", ""])
      for (const paged of ["", "&limit=5"]) {
        const res = await requestAs(user, `/api/dashboard/scenes?project=${id}${paged}`);
        expect([res.status, await res.json()], id + paged).toMatchObject([404, { error: "Project not found" }]);
      }
    expect((await get<DashboardScene[]>(`/api/dashboard/scenes?project=${theirs}`, other)).map((s) => s.title)).toEqual(["Secret"]);
  });

  it("gives each scene's revision, current take and approved take", async () => {
    const mine = await project("Mine", 1);
    const made = async (title: string, as = user, projectId = mine) =>
      (await (await requestAs(as, `/api/projects/${projectId}/scenes`, json("POST", { title, discipline: "stage" }))).json()) as { id: string };
    const { id } = await made("Hall");
    const card = async () => (await get<DashboardScene[]>(`/api/dashboard/scenes?project=${mine}`)).find((s) => s.id === id)!;
    const { takes: [first] } = await get<{ takes: Take[] }>(`/api/scenes/${id}/takes`);
    expect(await card()).toMatchObject({ currentTake: { id: first.id, name: "Take 1", thumbnailUrl: null }, approvedTake: null });
    expect((await requestAs(user, `/api/takes/${first.id}/approve`, json("POST", {}))).status).toBe(200);
    const key = `users/${user.id}/takes/one.png`;
    const second = (await (await requestAs(user, `/api/scenes/${id}/takes`, json("POST", { name: "Wider" }))).json()) as Take;
    await env.DB.prepare("UPDATE takes SET thumbnail_r2_key = ? WHERE id = ?").bind(key, second.id).run();
    const now = await card();
    expect(now).toMatchObject({ currentTake: { id: second.id, name: "Wider", thumbnailUrl: `/api/assets/${key}` }, approvedTake: { id: first.id, name: "Take 1", thumbnailUrl: null } });
    expect(now.revision).toBe((await get<{ revision: number }>(`/api/scenes/${id}`)).revision);
    // The current take can be an older one than the newest.
    expect((await requestAs(user, `/api/takes/${first.id}/restore`, json("POST", {}))).status).toBe(200);
    expect(await card()).toMatchObject({ latestTake: "Wider", currentTake: { id: first.id } });

    // Pointers at takes of another account or another scene, or at none, name nothing.
    const { id: foreign } = await made("Secret", other, await project("Theirs", 1, other)), { id: sibling } = await made("Sibling");
    const point = (currentTakeId: string, approvedTakeId: string) => env.DB.prepare("UPDATE scenes SET graph = json_set(graph, '$.settings.takes.currentTakeId', ?, '$.settings.takes.approvedTakeId', ?) WHERE id = ?").bind(currentTakeId, approvedTakeId, id).run();
    const takeOf = async (sceneId: string, as = user) => (await get<{ takes: Take[] }>(`/api/scenes/${sceneId}/takes`, as)).takes[0].id;
    await point(await takeOf(foreign, other), await takeOf(sibling));
    expect(await card()).toMatchObject({ currentTake: null, approvedTake: null });
    for (const change of ["json_set(graph, '$.settings.takes', 'not pointers')", "json_remove(graph, '$.settings.takes')"]) {
      await env.DB.prepare(`UPDATE scenes SET graph = ${change} WHERE id = ?`).bind(id).run();
      expect(await card(), change).toMatchObject({ currentTake: null, approvedTake: null });
    }
  });

  it("lists every title for the palette, and nothing else", async () => {
    const mine = await project("Mine", 1), a = await scene(mine, "First", 1), b = await scene(mine, "Second", 2);
    await scene(await project("Theirs", 1, other), "Secret", 9, other);
    expect(await get("/api/dashboard/scene-titles")).toEqual([{ id: b, title: "Second" }, { id: a, title: "First" }]);
    await env.DB.prepare("UPDATE scenes SET deleted_at = ? WHERE id = ?").bind(at(1), b).run();
    expect(await get("/api/dashboard/scene-titles")).toEqual([{ id: a, title: "First" }]);
  });
});

describe("projects", () => {
  it("gives the same projects in pages as in one list, in the order of their scenes' work", async () => {
    const ids = [] as string[];
    for (let n = 0; n < 5; n++) ids.push(await project(`Hall ${n}`, n));
    await scene(ids[1], "Late work", 30);
    await project("Secret", 40, other);
    const whole = await get<ProjectListItem[]>("/api/projects");
    expect(whole.map((p) => p.id)).toEqual([1, 4, 3, 2, 0].map((n) => ids[n]));
    const { all, pages, total } = await walk<ProjectListItem>("/api/projects", 2);
    expect(pages.map((p) => p.length)).toEqual([2, 2, 1]);
    expect(all).toEqual(whole);
    expect(total).toBe(5);
    expect(all[0]).toMatchObject({ sceneCount: 1, lastScene: { title: "Late work", footprint: { width: 4 } }, updatedAt: at(30) });
  });

  it("reads active once it has a scene, and completed only by hand", async () => {
    const empty = await project("Empty", 1), worked = await project("Worked", 2), done = await project("Done", 3, user, "set-design");
    await scene(worked, "A", 4);
    await scene(done, "B", 5);
    const set = (id: string, status: string) => requestAs(user, `/api/projects/${id}`, json("PATCH", { status }));
    expect((await set(done, "completed")).status).toBe(200);
    const listed = async (status: string) => (await get<Page<ProjectListItem>>(`/api/projects?limit=50&status=${status}`)).items.map((p) => p.id);
    expect([await listed("draft"), await listed("active"), await listed("completed")]).toEqual([[empty], [worked], [done]]);
    expect((await get<Project>(`/api/projects/${worked}`)).status).toBe("active");
    expect((await get<Page<Project>>("/api/projects?limit=50&category=set-design&q=don")).items.map((p) => p.id)).toEqual([done]);
    // A chat message is work too, and does not undo "completed". It needs a price, a spend limit and credits.
    const price = { kind: "image", provider: "workersai", quality: "draft" as const, credits: 1, minutes: 1 };
    priceTable.push(price);
    spendCeiling.approved = { accountCredits: 100, totalCredits: 100, days: 30 };
    onTestFinished(() => { priceTable.splice(priceTable.indexOf(price), 1); spendCeiling.approved = null; });
    await env.DB.prepare("INSERT INTO workspace_credit_wallets (user_id, funded_microcredits) VALUES (?, 100000000)").bind(user.id).run();
    for (const [id, status] of [[empty, "active"], [done, "completed"]]) {
      const chat = (await (await requestAs(user, `/api/projects/${id}/chats`, json("POST", { title: "Chat" }))).json()) as { id: string };
      expect((await requestAs(user, `/api/chats/${chat.id}/messages`, json("POST", { content: "Hello", confirm: { credits: 1, operationId: crypto.randomUUID() } }))).status).toBe(201);
      expect((await get<Project>(`/api/projects/${id}`)).status).toBe(status);
    }
    await set(done, "active");
    expect(await listed("completed")).toEqual([]);
    expect(await listed("active")).toHaveLength(3);
  });

  it("answers a save with the project as it then reads", async () => {
    const empty = await project("Empty", 1), worked = await project("Worked", 2), late = "2099-01-01 00:00:00";
    const only = await scene(worked, "A", 4);
    await env.DB.prepare("UPDATE scenes SET updated_at = ? WHERE id = ?").bind(late, only).run();
    const save = async (id: string, change: object) => (await (await requestAs(user, `/api/projects/${id}`, json("PATCH", change))).json()) as Project;
    const saved = await save(worked, { title: "Renamed" });
    expect(saved).toMatchObject({ title: "Renamed", status: "active", updatedAt: late });
    expect(saved).toEqual(await get<Project>(`/api/projects/${worked}`));
    expect((await save(empty, { title: "Still empty" })).status).toBe("draft");
    expect((await save(worked, { status: "completed" })).status).toBe("completed");
    // Read as draft again once its only scene is gone.
    await save(worked, { status: "draft" });
    await env.DB.prepare("UPDATE scenes SET deleted_at = ? WHERE id = ?").bind(at(5), only).run();
    expect((await save(worked, { title: "Again" })).status).toBe("draft");
  });

  it("can give a project twice when its newest scene is deleted between two pages", async () => {
    const first = await project("First", 1), second = await project("Second", 5);
    const newest = await scene(first, "A", 9);
    const one = await get<Page<ProjectListItem>>("/api/projects?limit=1");
    await env.DB.prepare("UPDATE scenes SET deleted_at = ? WHERE id = ?").bind(at(10), newest).run();
    const two = await get<Page<ProjectListItem>>(`/api/projects?limit=5&cursor=${encodeURIComponent(one.next!)}`);
    expect(one.items.map((p) => p.id)).toEqual([first]);
    expect(two.items.map((p) => p.id)).toEqual([second, first]);
  });
});

it.each(["limit=0", `limit=${PAGE_LIMIT + 1}`, "limit=x", "limit=5&cursor=nope", `limit=5&cursor=${btoa("[1,2]")}`, "status=lost"])("refuses %s", async (query) => {
  expect((await requestAs(user, `/api/projects?${query}`)).status).toBe(400);
  if (!query.startsWith("status")) expect((await requestAs(user, `/api/dashboard/scenes?${query}`)).status).toBe(400);
});
it("writes a cursor that reads back", () => {
  const cursor = { at: "2026-01-01 00:00:00", id: "scène-🎭" };
  expect(readCursor(writeCursor(cursor))).toEqual(cursor);
});
