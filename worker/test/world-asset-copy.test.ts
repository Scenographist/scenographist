// #1111: copying World API files into our own storage. Synthetic worlds, a
// synthetic provider and local R2: nothing leaves the test.
import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { json, makeSuperAdmin, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";
import { providerGlb, providerSpz } from "./fixtures/provider-assets";
import { createScene, edit, getScene } from "./scene-fixtures";
import { newWorldObject, defaultWorldParams, type WorldParams } from "../../shared/world";
import { planWorldCopies, runWorldCopies, type WorldCopyPlan, type WorldCopyReceipt } from "../services/worldAssetCopy";
import { copyProviderAsset } from "../lib/providerAsset";
import type { Scene } from "../../shared/scene";

const CDN = "https://cdn.marble.worldlabs.ai/w1";
const settings = env as unknown as Record<string, string | undefined>;
let user: TestUser, scene: Scene, fetched: string[], answers: Record<string, () => Response>;
const file = (bytes: Uint8Array) => () => new Response(bytes, { headers: { "Content-Length": String(bytes.length) } });
const sha = async (bytes: Uint8Array) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
const go = (plan: WorldCopyPlan, worlds = 1) => runWorldCopies(env, { digest: plan.digest, worlds }, async () => undefined);
const files = async () => (await env.BUCKET.list({ prefix: `users/${user.id}/` })).objects.map((o) => o.key).sort();

/** Today's scene writes refuse a provider link, so an old scene is imitated in both places one is kept. */
async function plant(id: string, params: Partial<WorldParams>, options: { run?: boolean; sceneId?: string } = {}) {
  const sceneId = options.sceneId ?? scene.id;
  await edit(user, sceneId, [{ type: "add", object: newWorldObject(id, scene.bounds, id, defaultWorldParams({ state: "succeeded" })) }]);
  await rewrite(sceneId, id, params);
  if (options.run !== false)
    await env.DB.prepare("INSERT INTO generation_jobs (id, user_id, scene_id, object_id, kind, provider, prompt, status) VALUES (?, ?, ?, ?, 'world', 'worldlabs', 'a hall', 'succeeded')")
      .bind(crypto.randomUUID(), user.id, sceneId, id).run();
}
async function rewrite(sceneId: string, id: string, params: Partial<WorldParams>) {
  const { graph } = (await env.DB.prepare("SELECT graph FROM scenes WHERE id = ?").bind(sceneId).first<{ graph: string }>())!;
  const document = JSON.parse(graph) as Scene;
  Object.assign(document.objects.find((o) => o.id === id)!.params, params);
  await env.DB.prepare("UPDATE scenes SET graph = ? WHERE id = ? AND user_id = ?").bind(JSON.stringify(document), sceneId, user.id).run();
}
const paramsOf = async (id: string) => (await getScene(user, scene.id)).objects.find((o) => o.id === id)!.params as WorldParams;

beforeEach(async () => {
  await resetDatabase();
  user = await registerUser("copies@example.test");
  scene = await createScene(user, { title: "Terrace" });
  settings.WORLD_COPY_MAX_BYTES = "10000000";
  fetched = [];
  answers = { "/w1/full.spz": file(providerSpz(3)), "/w1/collider.glb": file(providerGlb("Collider")), "/w1/mesh.glb": file(providerGlb("Mesh")) };
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    fetched.push(url.href);
    return answers[url.pathname]?.() ?? new Response("gone", { status: 404 });
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  delete settings.WORLD_COPY_MAX_BYTES;
});

describe("the dry run", () => {
  it("counts first, names the owner, and fetches and writes nothing", async () => {
    await plant("w1", { splatKey: `${CDN}/full.spz?sig=secret`, colliderKey: `${CDN}/collider.glb` });
    const before = await files(), revision = (await getScene(user, scene.id)).revision;
    const plan = await planWorldCopies(env);
    expect(plan.counts).toMatchObject({ worlds: 1, eligible: 1, filesToCopy: 2, lost: 0 });
    expect(plan.worlds[0]).toMatchObject({ ownerId: user.id, sceneId: scene.id, worldId: "w1", verdict: "eligible" });
    expect(JSON.stringify(plan)).not.toMatch(/secret|https:/);
    expect(fetched).toEqual([]);
    expect(await files()).toEqual(before);
    expect((await getScene(user, scene.id)).revision).toBe(revision);
    expect((await planWorldCopies(env)).digest).toBe(plan.digest);
  });

  it("sorts every world that must not be copied, each for its own reason", async () => {
    const link = { splatKey: `${CDN}/full.spz` };
    await plant("norun", link, { run: false });
    await plant("running", { ...link, state: "running" });
    await plant("elsewhere", { splatKey: "https://files.example.test/full.spz" });
    await plant("odd", { splatKey: `${CDN}/full.exe` });
    await plant("lookalike", { splatKey: "https://worldlabs.ai.example.test/full.spz" });
    await plant("missing", { splatKey: `users/${user.id}/worlds/missing/j1/splat.spz` });
    const key = `users/${user.id}/worlds/fine/j1/splat.spz`;
    await env.BUCKET.put(key, providerSpz(1));
    await plant("fine", { splatKey: key });
    const other = await createScene(user, { title: "Deleted" });
    await plant("deleted", link, { sceneId: other.id });
    expect((await requestAs(user, `/api/scenes/${other.id}`, { method: "DELETE" })).status).toBe(204);
    const plan = await planWorldCopies(env);
    expect(Object.fromEntries(plan.worlds.map((w) => [w.worldId, w.verdict]))).toEqual({
      norun: "no-run-on-record", running: "still-running", elsewhere: "by-hand", odd: "by-hand", lookalike: "by-hand", missing: "lost", deleted: "scene-deleted",
    });
    expect(plan.counts).toMatchObject({ worlds: 8, stored: 1, eligible: 0 });
    expect((await go(plan, 5)).results).toEqual([]);
    expect(fetched).toEqual([]);
  });
});

describe("the copy", () => {
  it("stores each file, checks its digest, keeps a receipt and replaces the links once", async () => {
    await plant("w1", { splatKey: `${CDN}/full.spz?sig=secret`, colliderKey: `${CDN}/collider.glb`, meshKey: `${CDN}/mesh.glb`, exposure: 1.5 });
    const { results, plan } = await go(await planWorldCopies(env));
    expect(results).toMatchObject([{ outcome: "replaced", worldId: "w1" }]);
    const params = await paramsOf("w1");
    expect(params).toMatchObject({ exposure: 1.5, splatFormat: "spz", byteSize: providerSpz(3).length });
    for (const [key, bytes] of [[params.splatKey, providerSpz(3)], [params.colliderKey, providerGlb("Collider")], [params.meshKey, providerGlb("Mesh")]] as const) {
      expect(key).toMatch(new RegExp(`^users/${user.id}/worlds/w1/kept/[0-9a-f]{32}/`));
      expect(new Uint8Array(await (await env.BUCKET.get(key!))!.arrayBuffer())).toEqual(new Uint8Array(bytes));
      const receipt = (await (await env.BUCKET.get(`${key}.receipt.json`))!.json()) as WorldCopyReceipt;
      expect(receipt).toMatchObject({ outcome: "copied", ownerId: user.id, sha256: await sha(bytes), bytes: bytes.length, sourceHost: "cdn.marble.worldlabs.ai" });
      expect(JSON.stringify(receipt)).not.toMatch(/secret|https:/);
      // The owner's scene loads it.
      expect((await requestAs(user, `/api/assets/${key}`)).status).toBe(200);
    }
    expect(plan.counts).toMatchObject({ stored: 1, eligible: 0 });
    expect(fetched).toHaveLength(3);
    // Again: nothing is left to do.
    const revision = (await getScene(user, scene.id)).revision;
    expect((await go(plan)).results).toEqual([]);
    expect(fetched).toHaveLength(3);
    expect((await getScene(user, scene.id)).revision).toBe(revision);
  });

  it("copies nothing for an account that is waiting to be deleted (#1117)", async () => {
    await plant("w", { splatKey: `${CDN}/w.spz` });
    const before = await planWorldCopies(env);
    expect(before.counts.eligible).toBe(1);
    await env.DB.prepare("INSERT INTO account_deletions (user_id, requested_at, delete_after) VALUES (?, 'x', '9999-01-01')").bind(user.id).run();
    expect(await planWorldCopies(env)).toMatchObject({ worlds: [], counts: { worlds: 0, eligible: 0 }, inventory: { worlds: 0 } });
    // The plan read before the request no longer starts anything.
    await expect(go(before)).rejects.toMatchObject({ status: 409 });
    expect(await files()).toEqual([]);
  });

  it("continues after an interruption without fetching a stored file again", async () => {
    await plant("w1", { splatKey: `${CDN}/full.spz`, colliderKey: `${CDN}/collider.glb` });
    answers["/w1/collider.glb"] = () => new Response("busy", { status: 503 });
    const first = await go(await planWorldCopies(env));
    expect(first.results[0]).toMatchObject({ outcome: "incomplete", receipts: [{ outcome: "copied" }, { outcome: "failed", status: 503 }] });
    expect((await paramsOf("w1")).splatKey).toBe(`${CDN}/full.spz`);
    answers["/w1/collider.glb"] = file(providerGlb("Collider"));
    expect((await go(first.plan)).results[0].outcome).toBe("replaced");
    expect(fetched.filter((u) => u.endsWith("full.spz"))).toHaveLength(1);
  });

  it("lists a world whose splat is gone as lost, with its owner, and leaves the scene alone", async () => {
    await plant("w1", { splatKey: `${CDN}/absent.spz`, colliderKey: `${CDN}/collider.glb` });
    const { results, plan } = await go(await planWorldCopies(env));
    expect(results[0]).toMatchObject({ outcome: "lost", receipts: [{ outcome: "gone", status: 404 }] });
    expect(plan.worlds).toMatchObject([{ ownerId: user.id, worldId: "w1", verdict: "lost" }]);
    expect((await paramsOf("w1")).splatKey).toBe(`${CDN}/absent.spz`);
    expect(fetched).toHaveLength(1);
  });

  it("keeps a world whose mesh is gone, without the mesh", async () => {
    await plant("w1", { splatKey: `${CDN}/full.spz`, meshKey: `${CDN}/absent.glb` });
    expect((await go(await planWorldCopies(env))).results[0].outcome).toBe("replaced");
    expect(await paramsOf("w1")).toMatchObject({ meshKey: null, splatKey: expect.stringContaining("/kept/") });
  });

  it("refuses a file that is not a splat and leaves nothing of it", async () => {
    answers["/w1/full.spz"] = file(new Uint8Array([1, 2, 3]));
    await plant("w1", { splatKey: `${CDN}/full.spz` });
    const { results } = await go(await planWorldCopies(env));
    expect(results[0]).toMatchObject({ outcome: "incomplete", receipts: [{ outcome: "failed" }] });
    expect((await files()).filter((k) => k.endsWith(".spz"))).toEqual([]);
  });

  it("does not follow a redirect off the provider's hosts", async () => {
    answers["/w1/full.spz"] = () => new Response(null, { status: 302, headers: { Location: "https://elsewhere.example.test/full.spz" } });
    await plant("w1", { splatKey: `${CDN}/full.spz` });
    expect((await go(await planWorldCopies(env))).results[0].outcome).toBe("incomplete");
    expect(fetched).toEqual([`${CDN}/full.spz`]);
  });

  it("notices a stored file that no longer matches its receipt", async () => {
    await plant("w1", { splatKey: `${CDN}/full.spz`, colliderKey: `${CDN}/collider.glb` });
    answers["/w1/collider.glb"] = () => new Response("busy", { status: 503 });
    const first = await go(await planWorldCopies(env));
    await env.BUCKET.put(first.results[0].receipts[0].key, providerSpz(7));
    delete answers["/w1/collider.glb"];
    // The good receipt stays, so a later run refuses the altered file too.
    for (let run = 0; run < 3; run++) {
      const again = await go(await planWorldCopies(env));
      expect(again.results[0]).toMatchObject({ outcome: "incomplete", receipts: [{ outcome: "failed" }] });
      expect((await paramsOf("w1")).splatKey).toBe(`${CDN}/full.spz`);
    }
  });

  it("keeps the owner's version when the world changes during the copy", async () => {
    await plant("w1", { splatKey: `${CDN}/full.spz` });
    const mine = `users/${user.id}/worlds/scans/mine.spz`;
    answers["/w1/full.spz"] = file(providerSpz(3));
    const plan = await planWorldCopies(env);
    vi.mocked(globalThis.fetch).mockImplementationOnce(async () => {
      await rewrite(scene.id, "w1", { splatKey: mine });
      return answers["/w1/full.spz"]();
    });
    expect((await go(plan)).results[0].outcome).toBe("scene-changed");
    expect((await paramsOf("w1")).splatKey).toBe(mine);
  });

  it("stops at the approved storage", async () => {
    settings.WORLD_COPY_MAX_BYTES = String(providerSpz(3).length + 10);
    await plant("w1", { splatKey: `${CDN}/full.spz`, meshKey: `${CDN}/mesh.glb` });
    expect((await go(await planWorldCopies(env))).results[0].outcome).toBe("incomplete");
    const plan = await planWorldCopies(env);
    expect(plan.usedBytes).toBeLessThanOrEqual(plan.approvedBytes!);
    expect((await paramsOf("w1")).splatKey).toBe(`${CDN}/full.spz`);
  });
});

describe("who may start it", () => {
  const start = (as: TestUser, digest: string) => requestAs(as, "/api/admin/world-copies", json("POST", { digest, reason: "Owner approved on the issue" }));
  it("needs a super admin, approved storage and the plan just read, and is recorded", async () => {
    await plant("w1", { splatKey: `${CDN}/full.spz` });
    expect((await requestAs(user, "/api/admin/world-copies")).status).toBe(403);
    expect((await start(user, "0".repeat(64))).status).toBe(403);
    const admin = await makeSuperAdmin(await registerUser("operator@example.test"), "google-operator");
    const { digest } = (await (await requestAs(admin, "/api/admin/world-copies")).json()) as WorldCopyPlan;
    for (const value of [undefined, "", "0", "lots", "-5"]) {
      if (value === undefined) delete settings.WORLD_COPY_MAX_BYTES; else settings.WORLD_COPY_MAX_BYTES = value;
      expect((await start(admin, digest)).status, String(value)).toBe(503);
    }
    settings.WORLD_COPY_MAX_BYTES = "10000000";
    expect((await start(admin, "0".repeat(64))).status).toBe(409);
    expect(fetched).toEqual([]);
    expect((await start(admin, digest)).status).toBe(200);
    expect((await paramsOf("w1")).splatKey).toContain("/kept/");
    const { results } = await env.DB.prepare("SELECT outcome, COUNT(*) AS n FROM admin_audit WHERE action = 'world.copy' GROUP BY outcome ORDER BY outcome").all();
    expect(results).toEqual([{ outcome: "refused", n: 6 }, { outcome: "success", n: 1 }]);
  });
});

it("reports the digest of a file of unknown length too", async () => {
  const bytes = providerGlb("Unsized");
  answers["/w1/x.glb"] = () => new Response(new Blob([bytes]).stream());
  let digest = "";
  await copyProviderAsset(env, `${CDN}/x.glb`, `users/${user.id}/x.glb`, "glb", {}, "model/gltf-binary", { onDigest: (d) => { digest = d; } });
  expect(digest).toBe(await sha(bytes));
});
