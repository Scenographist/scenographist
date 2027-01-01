/**
 * Copying World API files into our own storage before the provider's links end
 * (#1111). It builds on the read-only inventory (worldAssetInventory.ts).
 *
 * - `planWorldCopies` is the dry run: it reads rows and stored files, contacts
 *   nobody and writes nothing.
 * - `runWorldCopies` copies the worlds of a plan the operator has just read. It
 *   needs WORLD_COPY_MAX_BYTES, the storage the owner approved; without it
 *   nothing is fetched. No setting is committed.
 *
 * Each file has one place, derived from its owner, world and link, and one
 * receipt beside it. Running again finds both and fetches nothing twice. A
 * scene changes only when its splat is stored and every other file is either
 * stored or confirmed gone, in one operation. docs/world-copies.md.
 */
import type { Env } from "../env";
import { stayingAccount } from "../db/deleted";
import { ApiError, serviceUnavailable } from "../lib/errors";
import { copyProviderAsset, ProviderAssetError, providerAssetUrl } from "../lib/providerAsset";
import { validateStoredSplat } from "../lib/splatAsset";
import { ownsKey, userRoot } from "../lib/storage-keys";
import { SPLAT_EXTENSIONS } from "../../shared/world";
import type { Scene } from "../../shared/scene";
import { sceneRequest, writeScene } from "./scene";
import { inventoryWorldAssets, worldAssets, type SceneRow, type WorldAssetInventory, type WorldJobRow } from "./worldAssetInventory";

export const WORLD_COPY_CONTRACT = "scenographist.world-copies/v1";
export const MAX_WORLDS_PER_RUN = 5;
const SCENE_PAGE = 20;
const JOB_PAGE = 500;
const FIELDS = { splat: "splatKey", collider: "colliderKey", mesh: "meshKey" } as const;
type Role = keyof typeof FIELDS;
const ROLES = Object.keys(FIELDS) as Role[];

/** Only the provider's own hosts are contacted, also after a redirect. */
export const isWorldHost = (url: URL) => url.hostname === "worldlabs.ai" || url.hostname.endsWith(".worldlabs.ai");

export type AssetState =
  /** In our storage, and the file is there. */
  | "stored"
  /** The scene names a file of ours that is not in the bucket. */
  | "file-missing"
  /** At the provider; not copied yet. */
  | "to-copy"
  /** Copied, but the scene still holds the provider's link. */
  | "copied"
  /** The provider answered that the file no longer exists. */
  | "gone"
  /** The last attempt failed; it can be tried again. */
  | "failed"
  /** Not a provider link this tool may fetch: check by hand. */
  | "not-recognised";
export type WorldVerdict =
  | "stored"
  | "eligible"
  | "lost"
  /** Restore the scene first; the copy cannot change a deleted one. */
  | "scene-deleted"
  | "still-running"
  /** No finished run of this owner made it, so nothing says it may be copied. */
  | "no-run-on-record"
  | "by-hand";

export interface PlannedAsset {
  role: string;
  state: AssetState;
  /** Where the file is or would be in our storage. */
  key: string | null;
  host: string | null;
  /** Digest of the link without its query, which can hold a signature. */
  sourceId: string | null;
  bytes: number | null;
}
export interface PlannedWorld {
  ownerId: string;
  projectId: string | null;
  sceneId: string;
  worldId: string;
  verdict: WorldVerdict;
  lastAttemptAt: string | null;
  assets: PlannedAsset[];
}
export interface WorldCopyPlan {
  contract: typeof WORLD_COPY_CONTRACT;
  /** Names exactly this plan. A run must quote it. */
  digest: string;
  counts: Record<WorldVerdict, number> & { worlds: number; filesToCopy: number; unreadableScenes: number };
  /** Approved storage, from WORLD_COPY_MAX_BYTES; null when nobody approved any. */
  approvedBytes: number | null;
  usedBytes: number;
  /** Every world that is not simply stored, with its owner. */
  worlds: PlannedWorld[];
  inventory: WorldAssetInventory["counts"];
  unreadableScenes: WorldAssetInventory["unreadableScenes"];
}

/** One per file, beside it. Holds no link: only its host and digest. */
export interface WorldCopyReceipt {
  contract: typeof WORLD_COPY_CONTRACT;
  outcome: "copied" | "gone" | "failed";
  ownerId: string;
  sceneId: string;
  worldId: string;
  role: Role;
  key: string;
  sourceHost: string;
  sourceId: string;
  /** Set when copied: the digest of the stored bytes, equal to the bytes received. */
  sha256: string | null;
  bytes: number | null;
  /** The provider's HTTP status, when that is why it was not copied. */
  status: number | null;
  at: string;
}

const hex = (buffer: ArrayBuffer) => [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, "0")).join("");
const sha256 = async (text: string) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
const receiptKey = (key: string) => `${key}.receipt.json`;

export function approvedBytes(env: Pick<Env, "WORLD_COPY_MAX_BYTES">): number | null {
  const setting = env.WORLD_COPY_MAX_BYTES?.trim();
  if (!setting || !/^\d+$/.test(setting)) return null;
  const bytes = Number(setting);
  return Number.isSafeInteger(bytes) && bytes > 0 ? bytes : null;
}

interface Source { url: URL; key: string; format: string; sourceId: string }

/** Where a link would be stored; null when this tool may not fetch it. */
async function sourceOf(ownerId: string, worldId: string, role: Role, link: string): Promise<Source | null> {
  let url: URL;
  try {
    url = providerAssetUrl(link);
  } catch {
    return null;
  }
  const format = /\.([a-z0-9]+)$/i.exec(url.pathname)?.[1].toLowerCase() ?? "";
  const known = role === "splat" ? (SPLAT_EXTENSIONS as readonly string[]).includes(format) : format === "glb";
  if (!known || !isWorldHost(url) || !/^[A-Za-z0-9_-]{1,100}$/.test(worldId)) return null;
  const sourceId = await sha256(`${url.hostname}${url.pathname}`);
  return { url, format, sourceId, key: `${userRoot(ownerId)}worlds/${worldId}/kept/${sourceId.slice(0, 32)}/${role}.${format}` };
}

async function receiptOf(env: Env, key: string): Promise<WorldCopyReceipt | null> {
  const stored = await env.BUCKET.get(receiptKey(key));
  if (!stored) return null;
  try {
    const receipt = (await stored.json()) as WorldCopyReceipt;
    return receipt?.contract === WORLD_COPY_CONTRACT && receipt.key === key ? receipt : null;
  } catch {
    return null;
  }
}

interface WorldRow { scene: SceneRow; worldId: string; params: Record<string, unknown> }

/**
 * Every scene with a world, a page at a time, keeping only its world objects. Not of an account that is
 * waiting to be deleted: a copy that finished late would stay behind after it (#1117).
 */
async function readRows(env: Env) {
  const scenes: SceneRow[] = [], jobs: WorldJobRow[] = [];
  for (let after = ""; ; ) {
    const { results } = await env.DB.prepare(
      `SELECT id, user_id, project_id, title, graph, deleted_at FROM scenes WHERE id > ? AND graph LIKE '%"world"%' AND ${stayingAccount("scenes.user_id")} ORDER BY id LIMIT ${SCENE_PAGE}`,
    ).bind(after).all<SceneRow>();
    for (const row of results) {
      let graph = row.graph;
      try {
        const objects = (JSON.parse(row.graph) as { objects?: unknown } | null)?.objects;
        if (Array.isArray(objects)) graph = JSON.stringify({ objects: objects.filter((o) => o?.kind === "world") });
      } catch {
        graph = ""; // The inventory reports it as unreadable.
      }
      scenes.push({ ...row, graph });
    }
    if (results.length < SCENE_PAGE) break;
    after = results[results.length - 1].id;
  }
  for (let after = ""; ; ) {
    const { results } = await env.DB.prepare(
      `SELECT id, user_id, scene_id, object_id, kind, provider, status, output_keys, r2_key, thumbnail_key, created_at
         FROM generation_jobs WHERE kind = 'world' AND id > ? AND ${stayingAccount("generation_jobs.user_id")} ORDER BY id LIMIT ${JOB_PAGE}`,
    ).bind(after).all<WorldJobRow>();
    jobs.push(...results);
    if (results.length < JOB_PAGE) break;
    after = results[results.length - 1].id;
  }
  return { scenes, jobs };
}

async function planAsset(env: Env, ownerId: string, worldId: string, role: string, value: string): Promise<{ asset: PlannedAsset; attemptAt: string | null }> {
  const plain = (state: AssetState, over: Partial<PlannedAsset> = {}) => ({
    asset: { role, state, key: null, host: null, sourceId: null, bytes: null, ...over }, attemptAt: null as string | null,
  });
  if (ownsKey(ownerId, value)) {
    const head = await env.BUCKET.head(value);
    return plain(head ? "stored" : "file-missing", { key: value, bytes: head?.size ?? null });
  }
  const source = role in FIELDS ? await sourceOf(ownerId, worldId, role as Role, value) : null;
  if (!source) {
    let host: string | null = null;
    try { host = new URL(value).hostname; } catch { /* not a link */ }
    return plain("not-recognised", { host });
  }
  const [head, receipt] = await Promise.all([env.BUCKET.head(source.key), receiptOf(env, source.key)]);
  const state: AssetState = head ? "copied" : receipt?.outcome === "gone" ? "gone" : receipt?.outcome === "failed" ? "failed" : "to-copy";
  return {
    asset: { role, state, key: source.key, host: source.url.hostname, sourceId: source.sourceId, bytes: head?.size ?? null },
    attemptAt: receipt?.at ?? null,
  };
}

function verdictOf(row: WorldRow, assets: PlannedAsset[], made: Set<string>): WorldVerdict {
  const has = (...states: AssetState[]) => assets.some((a) => states.includes(a.state));
  const splat = assets.find((a) => a.role === "splat");
  // What we no longer have, or the provider no longer has, cannot be copied by anyone.
  if (splat?.state === "file-missing" || splat?.state === "gone") return "lost";
  if (has("not-recognised")) return "by-hand";
  if (!has("to-copy", "failed", "copied", "gone")) return has("file-missing") ? "by-hand" : "stored";
  if (!splat) return "by-hand";
  if (row.scene.deleted_at) return "scene-deleted";
  if (row.params.state === "queued" || row.params.state === "running") return "still-running";
  return made.has(`${row.scene.user_id}\u0000${row.worldId}`) ? "eligible" : "no-run-on-record";
}

/** The dry run. Reads only; contacts no provider. */
export async function planWorldCopies(env: Env): Promise<WorldCopyPlan> {
  const rows = await readRows(env);
  const inventory = inventoryWorldAssets(rows);
  const made = new Set(
    rows.jobs.filter((j) => j.provider === "worldlabs" && j.status === "succeeded" && j.object_id).map((j) => `${j.user_id}\u0000${j.object_id}`),
  );
  const found: WorldRow[] = [];
  for (const scene of rows.scenes) {
    if (!scene.graph) continue;
    const { objects } = JSON.parse(scene.graph) as { objects?: { id?: unknown; params?: unknown }[] };
    for (const o of objects ?? [])
      if (typeof o.id === "string") found.push({ scene, worldId: o.id, params: (o.params && typeof o.params === "object" ? o.params : {}) as Record<string, unknown> });
  }
  const worlds: PlannedWorld[] = [];
  let usedBytes = 0;
  const counts: WorldCopyPlan["counts"] = {
    worlds: 0, filesToCopy: 0, unreadableScenes: inventory.unreadableScenes.length,
    stored: 0, eligible: 0, lost: 0, "scene-deleted": 0, "still-running": 0, "no-run-on-record": 0, "by-hand": 0,
  };
  for (let at = 0; at < found.length; at += 10)
    for (const world of await Promise.all(found.slice(at, at + 10).map(async (row): Promise<PlannedWorld> => {
      const owner = row.scene.user_id;
      const values = worldAssets(row.params, owner).map((a) => ({ role: a.role, value: row.params[a.role in FIELDS ? FIELDS[a.role as Role] : a.role] as string }));
      const planned = await Promise.all(values.map((v) => planAsset(env, owner, row.worldId, v.role, v.value)));
      const assets = planned.map((p) => p.asset);
      return {
        ownerId: owner, projectId: row.scene.project_id ?? null, sceneId: row.scene.id, worldId: row.worldId,
        verdict: verdictOf(row, assets, made),
        lastAttemptAt: planned.map((p) => p.attemptAt).filter((t): t is string => !!t).sort().pop() ?? null,
        assets,
      };
    }))) {
      counts.worlds++;
      counts[world.verdict]++;
      for (const a of world.assets) if (a.key?.includes("/kept/")) usedBytes += a.bytes ?? 0;
      if (world.verdict === "eligible") counts.filesToCopy += world.assets.filter((a) => a.state === "to-copy" || a.state === "failed").length;
      if (world.verdict !== "stored") worlds.push(world);
    }
  // Never tried first, then the oldest attempt, so one stubborn world cannot hold up the rest.
  worlds.sort((a, b) => (a.lastAttemptAt ?? "").localeCompare(b.lastAttemptAt ?? "") || a.sceneId.localeCompare(b.sceneId) || a.worldId.localeCompare(b.worldId));
  return {
    contract: WORLD_COPY_CONTRACT,
    digest: await sha256(JSON.stringify(worlds)),
    counts, approvedBytes: approvedBytes(env), usedBytes, worlds,
    inventory: inventory.counts, unreadableScenes: inventory.unreadableScenes,
  };
}

async function storedDigest(env: Env, key: string): Promise<string> {
  const stored = await env.BUCKET.get(key);
  if (!stored) throw new Error("The copy is not in storage");
  const digest = new crypto.DigestStream("SHA-256");
  await stored.body.pipeTo(digest);
  return hex(await digest.digest);
}

export type WorldCopyResult = {
  ownerId: string;
  sceneId: string;
  worldId: string;
  /** replaced: the scene now loads from our storage. Any other outcome left the scene as it was. */
  outcome: "replaced" | "lost" | "incomplete" | "scene-changed" | "over-budget";
  receipts: WorldCopyReceipt[];
};

type Snapshot = { scene: Scene; params: Record<string, unknown> } | null;
async function liveWorld(env: Env, world: PlannedWorld): Promise<Snapshot> {
  const read = await sceneRequest(env, world.ownerId, world.sceneId, "/snapshot").catch(() => null);
  if (!read?.ok) return null;
  const scene = (await read.json()) as Scene;
  const node = scene.objects.find((o) => o.id === world.worldId && o.kind === "world");
  const params = node?.params as Record<string, unknown> | undefined;
  return params && params.state !== "queued" && params.state !== "running" ? { scene, params } : null;
}

async function copyOne(env: Env, world: PlannedWorld, role: Role, source: Source, room: number): Promise<WorldCopyReceipt> {
  const base = {
    contract: WORLD_COPY_CONTRACT, ownerId: world.ownerId, sceneId: world.sceneId, worldId: world.worldId, role,
    key: source.key, sourceHost: source.url.hostname, sourceId: source.sourceId, sha256: null, bytes: null, status: null, at: new Date().toISOString(),
  } as const;
  let receipt: WorldCopyReceipt;
  let fetched = false;
  try {
    let head = await env.BUCKET.head(source.key);
    let received: string | null = null;
    if (!head) {
      await copyProviderAsset(env, source.url.toString(), source.key, source.format, { userId: world.ownerId, sourceId: source.sourceId }, "application/octet-stream", {
        maxBytes: room, allow: isWorldHost, onDigest: (digest) => { received = digest; },
      });
      fetched = true;
      head = await env.BUCKET.head(source.key);
    }
    const digest = await storedDigest(env, source.key);
    if (fetched && digest !== received) throw new Error("The stored file differs from the file received");
    if (!fetched) {
      const earlier = await receiptOf(env, source.key);
      if (earlier?.outcome === "copied") {
        // Not written down: the good receipt is the only record of what the file should be.
        return earlier.sha256 === digest ? earlier : { ...base, outcome: "failed" };
      }
    }
    if (role === "splat") await validateStoredSplat(env, source.key);
    receipt = { ...base, outcome: "copied", sha256: digest, bytes: head?.size ?? null };
  } catch (error) {
    // Only a file this call stored is removed. One that was already there stays for a person to look at.
    if (fetched) await env.BUCKET.delete(source.key);
    const status = error instanceof ProviderAssetError ? error.status : null;
    receipt = { ...base, outcome: status === 404 || status === 410 ? "gone" : "failed", status };
  }
  await env.BUCKET.put(receiptKey(source.key), JSON.stringify(receipt), { httpMetadata: { contentType: "application/json" } });
  return receipt;
}

async function copyWorld(env: Env, world: PlannedWorld, room: { bytes: number }): Promise<WorldCopyResult> {
  const receipts: WorldCopyReceipt[] = [];
  const result = (outcome: WorldCopyResult["outcome"]): WorldCopyResult => ({ ownerId: world.ownerId, sceneId: world.sceneId, worldId: world.worldId, outcome, receipts });
  const before = await liveWorld(env, world);
  if (!before) return result("scene-changed");
  const links = new Map<Role, string>();
  for (const role of ROLES) {
    const value = before.params[FIELDS[role]];
    if (typeof value !== "string" || !value || ownsKey(world.ownerId, value)) continue;
    const source = await sourceOf(world.ownerId, world.worldId, role, value);
    const planned = world.assets.find((a) => a.role === role);
    if (!source || source.sourceId !== planned?.sourceId) return result("scene-changed");
    links.set(role, value);
    if (room.bytes <= 0 && planned.state !== "copied") return result("over-budget");
    const receipt = await copyOne(env, world, role, source, room.bytes);
    receipts.push(receipt);
    if (receipt.outcome === "copied" && planned.state !== "copied") room.bytes -= receipt.bytes ?? 0;
    // The rest of a world without its splat is of no use.
    if (role === "splat" && receipt.outcome !== "copied") return result(receipt.outcome === "gone" ? "lost" : "incomplete");
  }
  if (receipts.some((r) => r.outcome === "failed")) return result("incomplete");
  if (!receipts.length) return result("scene-changed");

  const change: Record<string, unknown> = {};
  for (const r of receipts) change[FIELDS[r.role]] = r.outcome === "copied" ? r.key : null;
  const splat = receipts.find((r) => r.role === "splat");
  if (splat) Object.assign(change, { splatFormat: splat.key.split(".").pop(), byteSize: splat.bytes });
  for (let attempt = 0; attempt < 2; attempt++) {
    const now = await liveWorld(env, world);
    // Someone changed the world meanwhile: their version stays.
    if (!now || [...links].some(([role, link]) => now.params[FIELDS[role]] !== link)) return result("scene-changed");
    const written = await writeScene(env, world.ownerId, world.sceneId, {
      baseRevision: now.scene.revision,
      ops: [{ type: "set params", id: world.worldId, params: { ...now.params, ...change } }],
    }, "worlds", "drawn").catch(() => null);
    if (written?.ok) return result("replaced");
    if (written?.status !== 409) break;
  }
  return result("scene-changed");
}

/** Copy the first worlds of the plan the operator has read, one after another. */
export async function runWorldCopies(env: Env, input: { digest: string; worlds: number }, begin: () => Promise<void>): Promise<{ results: WorldCopyResult[]; plan: WorldCopyPlan }> {
  const plan = await planWorldCopies(env);
  if (plan.approvedBytes === null) throw serviceUnavailable("No storage has been approved for world copies. Nothing was fetched or changed.");
  if (plan.digest !== input.digest) throw new ApiError(409, "The plan has changed since it was read. Read it again; nothing was fetched or changed.");
  // Recorded first: if this cannot be written, nothing is fetched.
  await begin();
  const room = { bytes: plan.approvedBytes - plan.usedBytes };
  const results: WorldCopyResult[] = [];
  for (const world of plan.worlds.filter((w) => w.verdict === "eligible").slice(0, Math.min(input.worlds, MAX_WORLDS_PER_RUN)))
    results.push(await copyWorld(env, world, room));
  return { results, plan: await planWorldCopies(env) };
}
