/**
 * #6 downstream of the prefilled flow (#272): a designer-edited quantity goes
 * through confirmation, the persisted graph and a reload; a confirmation the
 * venue refuses leaves nothing behind; and a retry after a lost acknowledgement
 * or alongside a concurrent confirm never duplicates the scene or its objects.
 * Recorded provider response; no AI binding is invoked.
 */
import { env } from "cloudflare:test";
import { beforeEach, expect, it } from "vitest";
import compatibility from "../../evals/breakdown/compatibility.json";
import { createApp } from "../index";
import { decodeBreakdownResponse } from "../services/breakdown";
import { unitName, type Breakdown } from "../../shared/breakdown";
import { assumedSizes } from "../../shared/assumed-sizes";
import { validateScene, type Scene } from "../../shared/scene";
import { expireDeleted, json, registerUser, resetDatabase, type TestUser } from "./helpers";

type Read = Breakdown & { summary: { elementCount: number } };
const fixture = compatibility.find((c) => c.id === "units-centimetres")!;
const venue = fixture.fixedDimensions!;
let user: TestUser, projectId: string, calls = 0;
const app = createApp(async () => { calls++; return decodeBreakdownResponse(JSON.stringify(fixture.response)); });
const call = (path: string, init: RequestInit = {}) => {
  const headers = new Headers(init.headers); headers.set("Cookie", user.cookie);
  return app.fetch(new Request(`https://example.com${path}`, { ...init, headers }), env);
};
const count = async (sql: string, ...args: unknown[]) =>
  (await env.DB.prepare(sql).bind(...args).first<{ n: number }>())!.n;
const scenesInProject = () => count("SELECT count(*) AS n FROM scenes WHERE project_id=?", projectId);
/** A built scene's two writes: its objects, then Take 1 made current. */
const BUILT_OPS = 2;
const opsFor = (sceneId: string) => count("SELECT count(*) AS n FROM scene_operations WHERE scene_id=?", sceneId);

async function draftWith(edit: (rows: Record<string, any>[]) => void) {
  const created = await call("/api/breakdowns", json("POST", { projectId, brief: fixture.brief, discipline: fixture.discipline, fixedDimensions: venue }));
  expect(created.status).toBe(201);
  const draft = (await created.json()) as Read;
  const rows = draft.rows.map(({ source, assumed, ...row }) => row as Record<string, any>);
  edit(rows);
  const patched = await call(`/api/breakdowns/${draft.id}`, json("PATCH", { rows }));
  expect(patched.status).toBe(200);
  return (await patched.json()) as Read;
}
function inside(scene: Scene) {
  return scene.objects.every((o) =>
    Math.abs(o.position.x) + o.size.width / 2 <= scene.bounds.width / 2 + 1e-9 &&
    Math.abs(o.position.z) + o.size.depth / 2 <= scene.bounds.depth / 2 + 1e-9 &&
    o.position.y - o.size.height / 2 >= -1e-9 && o.position.y + o.size.height / 2 <= scene.bounds.height + 1e-9);
}

beforeEach(async () => {
  await resetDatabase(); calls = 0;
  user = await registerUser("confirm-integrity@example.test");
  projectId = ((await (await call("/api/projects", json("POST", { title: "Integrity", category: "stage-design", chatType: "concept" }))).json()) as { id: string }).id;
});

it("confirms a designer-edited quantity as that many distinct, in-bounds objects that a reload reads back unchanged", async () => {
  const draft = await draftWith((rows) => { rows[0].quantity = 7; });
  expect(draft.rows.map((r) => [r.element, r.quantity, r.assumed])).toEqual([["Bench", 7, false], ["Lectern", 1, false]]);
  expect(draft.summary.elementCount).toBe(8);
  expect(await scenesInProject()).toBe(0);

  const confirmed = await call(`/api/breakdowns/${draft.id}/confirm`, json("POST", {}));
  expect(confirmed.status).toBe(200);
  const scene = (await confirmed.json()) as Scene;
  expect(scene.bounds).toEqual(venue);
  expect(validateScene(scene)).toEqual([]);
  expect(inside(scene)).toBe(true);
  expect(scene.objects.map((o) => o.name)).toEqual([...Array.from({ length: 7 }, (_, i) => `Bench ${i + 1}`), "Lectern"]);
  const ids = scene.objects.map((o) => o.id);
  expect(new Set(ids).size).toBe(8);
  expect(scene.objects.every((o) => o.provenance === "exact" && o.size.width > 0)).toBe(true);
  // No two benches share a footprint.
  const footprints = new Set(scene.objects.map((o) => `${o.position.x},${o.position.z}`));
  expect(footprints.size).toBe(8);

  // The saved graph, read back, is the response.
  const reload = (await (await call(`/api/scenes/${scene.id}`)).json()) as Scene;
  expect(reload.objects).toEqual(scene.objects);
  expect(reload.bounds).toEqual(scene.bounds);
  expect(reload.revision).toBe(scene.revision);
  const after = (await (await call(`/api/breakdowns/${draft.id}`)).json()) as Read;
  expect(after).toMatchObject({ status: "confirmed", sceneId: scene.id });
  expect(after.summary.elementCount).toBe(reload.objects.length);
  expect(await opsFor(scene.id)).toBe(BUILT_OPS);
  expect(calls).toBe(1);
});

it("refuses a confirmation the venue cannot hold without writing a scene, then confirms the corrected draft once", async () => {
  // 25 benches 2 m deep need five 2 m shelves: 10 m against the venue's 8 m.
  const draft = await draftWith((rows) => { rows[0].quantity = 25; rows[0].size = { ...rows[0].size, depth: 2 }; });
  const refused = await call(`/api/breakdowns/${draft.id}/confirm`, json("POST", {}));
  expect(refused.status).toBe(422);
  const body = (await refused.json()) as { error: string; details: unknown[] };
  expect(body.error).toBe("Objects do not fit inside the footprint");
  expect(body.details.length).toBeGreaterThan(0);
  expect(await scenesInProject()).toBe(0);
  expect(await count("SELECT count(*) AS n FROM scene_operations")).toBe(0);
  const kept = (await (await call(`/api/breakdowns/${draft.id}`)).json()) as Read;
  expect(kept).toMatchObject({ status: "draft", sceneId: null });
  expect(kept.rows[0].quantity).toBe(25);

  // A refused confirm can be corrected and retried; nothing of the refusal remains.
  const rows = kept.rows.map(({ source, assumed, ...row }) => row);
  rows[0] = { ...rows[0], quantity: 6 };
  expect((await call(`/api/breakdowns/${draft.id}`, json("PATCH", { rows }))).status).toBe(200);
  const confirmed = await call(`/api/breakdowns/${draft.id}/confirm`, json("POST", {}));
  expect(confirmed.status).toBe(200);
  const scene = (await confirmed.json()) as Scene;
  expect(scene.objects).toHaveLength(7);
  expect(inside(scene)).toBe(true);
  expect(await scenesInProject()).toBe(1);
  expect(await opsFor(scene.id)).toBe(BUILT_OPS);
});

it("answers a retry after a lost acknowledgement, and a concurrent confirm, with the one scene and the same object ids", async () => {
  const draft = await draftWith((rows) => { rows[0].quantity = 4; rows[0].assumedSize = { height: rows[0].size.height }; });
  const [a, b] = await Promise.all([
    call(`/api/breakdowns/${draft.id}/confirm`, json("POST", {})),
    call(`/api/breakdowns/${draft.id}/confirm`, json("POST", {})),
  ]);
  const statuses = [a.status, b.status].sort();
  // The loser either sees the claim (409, reload and retry) or the finished scene.
  expect([[200, 200], [200, 409]]).toContainEqual(statuses);
  expect(await scenesInProject()).toBe(1);
  const winner = (await (a.status === 200 ? a : b).json()) as Scene;
  expect(winner.objects).toHaveLength(5);

  // The client never read the acknowledgement and retries: same scene, same ids, nothing written.
  const retried = await call(`/api/breakdowns/${draft.id}/confirm`, json("POST", {}));
  expect(retried.status).toBe(200);
  const again = (await retried.json()) as Scene;
  expect(again.id).toBe(winner.id);
  expect(again.objects.map((o) => o.id)).toEqual(winner.objects.map((o) => o.id));
  expect(again.revision).toBe(winner.revision);
  // One scene with its marks: the retry neither loses nor repeats them.
  expect(assumedSizes(again)!.parts.map((part) => part.ids)).toEqual([again.objects.slice(0, 4).map((o) => o.id)]);
  expect(assumedSizes(again)).toEqual(assumedSizes(winner));
  expect(await scenesInProject()).toBe(1);
  expect(await opsFor(winner.id)).toBe(BUILT_OPS);
});

it("refuses to rebuild a confirmed blockout whose scene was later deleted", async () => {
  const draft = await draftWith(() => {});
  const scene = (await (await call(`/api/breakdowns/${draft.id}/confirm`, json("POST", {}))).json()) as Scene;
  expect((await call(`/api/scenes/${scene.id}`, { method: "DELETE" })).status).toBeLessThan(300);
  // Recoverable: it says where the scene is, and restoring gives it back.
  const held = await call(`/api/breakdowns/${draft.id}/confirm`, json("POST", {}));
  expect(held.status).toBe(409);
  expect(((await held.json()) as { error: string }).error).toBe("This breakdown was already confirmed. Its scene is in Recently deleted; restore it there.");
  await expireDeleted();
  const retried = await call(`/api/breakdowns/${draft.id}/confirm`, json("POST", {}));
  // The breakdown stays confirmed with its scene link cleared; confirm refuses rather than rebuilding.
  expect(retried.status).toBe(409);
  expect(((await retried.json()) as { error: string }).error).toBe(
    "This breakdown was already confirmed and its scene has since been deleted. It is not rebuilt; start a new breakdown from the brief.",
  );
  expect((await (await call(`/api/breakdowns/${draft.id}`)).json()) as Read).toMatchObject({ status: "confirmed", sceneId: null });
  // A working or failed breakdown keeps the generic refusal.
  await env.DB.prepare("UPDATE breakdowns SET status='failed' WHERE id=?").bind(draft.id).run();
  expect(((await (await call(`/api/breakdowns/${draft.id}/confirm`, json("POST", {}))).json()) as { error: string }).error).toBe("Breakdown must be a draft before confirmation");
  expect(await scenesInProject()).toBe(0);
});

it("numbers the units of a maximum-length element within the object name limit and confirms them", async () => {
  // A 200-character element is a valid row; as "<element> N" it used to fail the
  // scene write after the scene was created (503, rolled back, never confirmable).
  const long = `Bench ${"x".repeat(194)}`;
  const draft = await draftWith((rows) => { rows[0].element = long; rows[0].quantity = 12; });
  expect(draft.rows[0].element).toHaveLength(200);
  const res = await call(`/api/breakdowns/${draft.id}/confirm`, json("POST", {}));
  expect(res.status).toBe(200);
  const scene = (await res.json()) as Scene;
  const benches = scene.objects.filter((o) => o.role === long);
  expect(benches).toHaveLength(12);
  expect(benches.every((o) => o.name.length <= 200)).toBe(true);
  expect(benches.map((o) => o.name.split(" ").pop())).toEqual(Array.from({ length: 12 }, (_, i) => String(i + 1)));
  expect(new Set(benches.map((o) => o.name)).size).toBe(12);
  expect(benches[0].name).toBe(`${long.slice(0, 198)} 1`);
  expect(benches[11].name).toBe(`${long.slice(0, 197)} 12`);
  expect(await scenesInProject()).toBe(1);
});

const wellFormed = (s: string) => !/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(s);
const graphemesOf = (s: string) => Array.from(new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(s), (g) => g.segment);

it.each([
  ["a supplementary-plane character", `${"Б".repeat(197)}😀x`, "😀"],
  ["a combining accent", `${"Б".repeat(197)}e\u0301x`, "e\u0301"],
  ["a joined emoji sequence", `${"ж".repeat(194)}👩‍🔧x`, "👩‍🔧"],
])("never splits %s at the name boundary, through storage and reload", async (_, long, cluster) => {
  expect(long.length).toBe(200);
  const draft = await draftWith((rows) => { rows[0].element = long; rows[0].quantity = 12; });
  expect(draft.rows[0].element).toBe(long);
  const confirmed = await call(`/api/breakdowns/${draft.id}/confirm`, json("POST", {}));
  expect(confirmed.status).toBe(200);
  const scene = (await confirmed.json()) as Scene;
  const reload = (await (await call(`/api/scenes/${scene.id}`)).json()) as Scene;
  expect(reload.objects).toEqual(scene.objects);
  const units = reload.objects.filter((o) => o.role === long);
  expect(units).toHaveLength(12);
  const whole = new Set(graphemesOf(long));
  for (const [i, o] of units.entries()) {
    expect(o.name.length).toBeLessThanOrEqual(200);
    expect(wellFormed(o.name)).toBe(true);
    expect(o.name.endsWith(` ${i + 1}`)).toBe(true);
    const stem = o.name.slice(0, -` ${i + 1}`.length);
    expect(long.startsWith(stem)).toBe(true);
    // Every character of the stem is a whole character of the element.
    expect(graphemesOf(stem).every((g) => whole.has(g))).toBe(true);
  }
  // " 1" leaves room for the 198 units before the cluster only; " 12" for 197.
  expect(units[0].name.includes(cluster)).toBe(false);
  expect(new Set(units.map((o) => o.name)).size).toBe(12);
});

it("keeps one-, two- and three-digit unit numbers whole and distinct at the limit", () => {
  const long = `${"Ω".repeat(196)}😀😀`;
  expect(long.length).toBe(200);
  const names = [1, 9, 10, 99, 100, 500].map((n) => unitName(long, n));
  expect(names.map((n) => n.split(" ").pop())).toEqual(["1", "9", "10", "99", "100", "500"]);
  expect(names.every((n) => n.length <= 200 && wellFormed(n))).toBe(true);
  // One digit keeps the first 😀 (196 + 2 + 2); more digits drop it whole, never half of it.
  expect(names.map((n) => n.length)).toEqual([200, 200, 199, 199, 200, 200]);
  expect(names.map((n) => (n.match(/😀/gu) ?? []).length)).toEqual([1, 1, 0, 0, 0, 0]);
  expect(unitName("Bench", 3)).toBe("Bench 3");
  expect(unitName("Bench", null)).toBe("Bench");
  expect(unitName(long, null)).toBe(long);
});
