import { ownsKey } from "../lib/storage-keys";
/**
 * World asset inventory for the World API retirement (#1111). The API ends on
 * 8 January 2027 and the provider's hosted asset links end on 28 February 2027,
 * so a world that still points at a provider link stops loading after that.
 *
 * This reads database rows it is handed and sorts every world into "copied
 * into our own storage" or "not copied". It makes no network call, reads no
 * binding and writes nothing: rows in, a report out.
 *
 * What it cannot tell: whether a stored key still has its file in the bucket.
 * The recovery report (worker/services/recovery/consistency.ts) checks that.
 */

/** The retirement dates, as the provider published them. */
export const WORLD_API_ENDS = "2027-01-08";
export const WORLD_ASSET_LINKS_END = "2027-02-28";

/** A row of `scenes`, with the columns the inventory reads. */
export interface SceneRow {
  id: string;
  user_id: string;
  project_id?: string | null;
  title?: string | null;
  /** The scene snapshot as stored: JSON with an `objects` array. */
  graph: string;
  deleted_at?: string | null;
}

/** A row of `generation_jobs` of kind "world", with the columns the inventory reads. */
export interface WorldJobRow {
  id: string;
  user_id: string;
  scene_id: string | null;
  object_id: string | null;
  kind: string;
  provider?: string | null;
  status: string;
  /** JSON array of stored keys. */
  output_keys?: string | null;
  r2_key?: string | null;
  thumbnail_key?: string | null;
  created_at?: string | null;
}

export type AssetRole = "splat" | "collider" | "mesh" | (string & {});
/** Where one asset reference points. */
export type AssetPlace = "first-party" | "provider" | "unrecognised";
export interface AssetReference {
  role: AssetRole;
  place: AssetPlace;
  /** The stored key when first-party; otherwise null. */
  key: string | null;
  /** The link's host when it is a link. The path and query are left out: they can carry a signature. */
  host: string | null;
}

/**
 * How much of a world sits in our own storage. "unrecognised" is a world with
 * no provider link but a reference that is neither a link nor a key in the
 * owner's folder: nothing says it is at the provider, so a person must look.
 */
export type CopyState = "copied" | "partly-copied" | "provider-only" | "unrecognised" | "no-assets";
/** Why a world is no longer in a live scene; null when it is. */
export type Deleted = "scene-deleted" | "scene-gone" | "world-removed" | null;

export interface WorldEntry {
  ownerId: string;
  projectId: string | null;
  sceneId: string | null;
  sceneTitle: string | null;
  objectId: string | null;
  name: string | null;
  /** text, image, panorama, blockout or scan; null when the world's node is gone. */
  source: string | null;
  /** The world's own state in the scene, or the latest run's status when the node is gone. */
  state: string | null;
  copy: CopyState;
  /** True when at least one asset is a link to the provider. */
  needsCopy: boolean;
  deleted: Deleted;
  assets: AssetReference[];
  /** The newest world run for this object, if any. */
  latestJobId: string | null;
  latestJobStatus: string | null;
  /** False when the newest finished run kept no preview image. Null when unknown. */
  thumbnailCopied: boolean | null;
}

export interface WorldAssetInventory {
  /** What the report was built from, so a short export is noticed. */
  read: { scenes: number; jobs: number };
  counts: {
    worlds: number;
    copied: number;
    partlyCopied: number;
    providerOnly: number;
    failed: number;
    inProgress: number;
    noAssets: number;
    deleted: number;
    /** Deleted worlds with an asset at the provider. They are also in `deleted`. */
    deletedNeedingCopy: number;
    /** Every world, live or deleted, with an asset at the provider. */
    needsCopy: number;
    /** Live worlds with no provider link but a reference that is not recognised. */
    unrecognised: number;
    /** Deleted worlds of the same kind. They are also in `deleted`. */
    deletedUnrecognised: number;
  };
  /** Live worlds with every asset in our own storage. */
  copied: WorldEntry[];
  /** Live worlds with at least one asset still at the provider. */
  notCopied: WorldEntry[];
  /** Live worlds with no provider link but a reference that is not recognised: to check by hand. */
  unrecognised: WorldEntry[];
  /** Live worlds with nothing to copy: failed, still running, or never generated. */
  withoutAssets: WorldEntry[];
  /** Worlds in a deleted scene, or removed from their scene. */
  deleted: WorldEntry[];
  /** Scenes whose stored snapshot could not be read; their worlds are not counted. */
  unreadableScenes: { sceneId: string; ownerId: string; reason: string }[];
}

const ASSET_PARAMS: Record<string, AssetRole> = { splatKey: "splat", colliderKey: "collider", meshKey: "mesh" };
/** Free text a person typed: a link there is not an asset. */
const TEXT_PARAMS = new Set(["prompt", "error", "location", "capturedAt", "tint", "source", "quality", "state", "generationTag", "splatFormat"]);
const LINK = /^https?:\/\/\S+$/i;

function hostOf(value: string): string | null {
  try {
    return new URL(value).host.toLowerCase() || null;
  } catch {
    return null;
  }
}

/** One reference, judged against the owner's own folder in the bucket. */
export function placeAsset(role: AssetRole, value: string, ownerId: string): AssetReference {
  if (LINK.test(value) || value.startsWith("//")) return { role, place: "provider", key: null, host: hostOf(value.startsWith("//") ? `https:${value}` : value) };
  if (ownsKey(ownerId, value)) return { role, place: "first-party", key: value, host: null };
  return { role, place: "unrecognised", key: null, host: null };
}

/** The asset references a world node carries: its three keys, and any other field that holds a link. */
export function worldAssets(params: Record<string, unknown>, ownerId: string): AssetReference[] {
  const assets: AssetReference[] = [];
  for (const [name, role] of Object.entries(ASSET_PARAMS)) {
    const value = params[name];
    if (typeof value === "string" && value) assets.push(placeAsset(role, value, ownerId));
  }
  for (const name of Object.keys(params).sort()) {
    const value = params[name];
    if (name in ASSET_PARAMS || TEXT_PARAMS.has(name) || typeof value !== "string" || !LINK.test(value)) continue;
    assets.push(placeAsset(name, value, ownerId));
  }
  return assets;
}

export function copyState(assets: AssetReference[]): CopyState {
  if (!assets.length) return "no-assets";
  const ours = assets.filter((a) => a.place === "first-party").length;
  if (ours === assets.length) return "copied";
  // Only a link counts as "at the provider". Any other reference is not known to be there.
  if (!assets.some((a) => a.place === "provider")) return "unrecognised";
  return ours ? "partly-copied" : "provider-only";
}

function keysOf(value: string | null | undefined): string[] {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((k): k is string => typeof k === "string" && k.length > 0) : [];
  } catch {
    return [];
  }
}

const ROLE_OF_FILE: Record<string, AssetRole> = { splat: "splat", collider: "collider", mesh: "mesh" };
/** The assets a finished run stored, from its row. The cost record and preview are not world assets. */
function jobAssets(job: WorldJobRow): AssetReference[] {
  const keys = new Set([...keysOf(job.output_keys), ...(job.r2_key ? [job.r2_key] : [])]);
  const assets: AssetReference[] = [];
  for (const key of [...keys].sort()) {
    const file = key.split("/").pop() ?? "";
    const role = ROLE_OF_FILE[file.replace(/\.[^.]*$/, "")];
    if (role) assets.push(placeAsset(role, key, job.user_id));
  }
  return assets;
}

/** Newest first: by created_at, then by the order the rows were handed in. */
function newestFirst(jobs: { job: WorldJobRow; index: number }[]): WorldJobRow[] {
  return [...jobs]
    .sort((a, b) => (b.job.created_at ?? "").localeCompare(a.job.created_at ?? "") || b.index - a.index)
    .map((j) => j.job);
}

function thumbnailOf(jobs: WorldJobRow[]): boolean | null {
  const done = jobs.find((j) => j.status === "succeeded");
  return done ? Boolean(done.thumbnail_key) : null;
}

const byPlace = (a: WorldEntry, b: WorldEntry) =>
  a.ownerId.localeCompare(b.ownerId) ||
  (a.sceneId ?? "").localeCompare(b.sceneId ?? "") ||
  (a.objectId ?? "").localeCompare(b.objectId ?? "");

/**
 * Sort every world in the rows into copied, not copied, not recognised,
 * without assets or deleted. Pure: the same rows always give the same report.
 */
export function inventoryWorldAssets(input: { scenes: readonly SceneRow[]; jobs: readonly WorldJobRow[] }): WorldAssetInventory {
  const worldJobs = input.jobs.map((job, index) => ({ job, index })).filter(({ job }) => job.kind === "world");
  const jobsByObject = new Map<string, { job: WorldJobRow; index: number }[]>();
  const objectKey = (sceneId: string | null, objectId: string | null) => `${sceneId ?? ""}\u0000${objectId ?? ""}`;
  for (const entry of worldJobs) {
    const { job } = entry;
    // A run that lost its scene row is grouped by owner and object, never with another person's.
    const key = job.scene_id ? objectKey(job.scene_id, job.object_id) : `\u0000${job.user_id}\u0000${job.object_id ?? `job:${job.id}`}`;
    jobsByObject.set(key, [...(jobsByObject.get(key) ?? []), entry]);
  }

  const report: WorldAssetInventory = {
    read: { scenes: input.scenes.length, jobs: worldJobs.length },
    counts: { worlds: 0, copied: 0, partlyCopied: 0, providerOnly: 0, failed: 0, inProgress: 0, noAssets: 0, deleted: 0, deletedNeedingCopy: 0, needsCopy: 0, unrecognised: 0, deletedUnrecognised: 0 },
    copied: [],
    notCopied: [],
    unrecognised: [],
    withoutAssets: [],
    deleted: [],
    unreadableScenes: [],
  };
  const seen = new Set<string>();
  const scenes = new Map<string, SceneRow>();
  const entries: WorldEntry[] = [];

  for (const scene of input.scenes) {
    scenes.set(scene.id, scene);
    let objects: unknown;
    try {
      objects = (JSON.parse(scene.graph) as { objects?: unknown } | null)?.objects;
    } catch {
      objects = undefined;
    }
    if (!Array.isArray(objects)) {
      report.unreadableScenes.push({ sceneId: scene.id, ownerId: scene.user_id, reason: "The stored scene is not readable JSON with a list of objects" });
      // Its runs are not reported as removed worlds: nothing says they were.
      for (const key of jobsByObject.keys()) if (key.startsWith(`${scene.id}\u0000`)) seen.add(key);
      continue;
    }
    for (const object of objects as { id?: unknown; kind?: unknown; name?: unknown; params?: unknown }[]) {
      if (!object || object.kind !== "world" || typeof object.id !== "string") continue;
      const params = (object.params && typeof object.params === "object" ? object.params : {}) as Record<string, unknown>;
      const key = objectKey(scene.id, object.id);
      seen.add(key);
      const jobs = newestFirst(jobsByObject.get(key) ?? []);
      const assets = worldAssets(params, scene.user_id);
      const copy = copyState(assets);
      entries.push({
        ownerId: scene.user_id,
        projectId: scene.project_id ?? null,
        sceneId: scene.id,
        sceneTitle: scene.title ?? null,
        objectId: object.id,
        name: typeof object.name === "string" ? object.name : null,
        source: typeof params.source === "string" ? params.source : null,
        state: typeof params.state === "string" ? params.state : null,
        copy,
        needsCopy: copy === "partly-copied" || copy === "provider-only",
        deleted: scene.deleted_at ? "scene-deleted" : null,
        assets,
        latestJobId: jobs[0]?.id ?? null,
        latestJobStatus: jobs[0]?.status ?? null,
        thumbnailCopied: thumbnailOf(jobs),
      });
    }
  }

  // Runs whose world is no longer in any scene handed in: removed from the
  // scene, or the scene's row is gone. Their files may still be in storage.
  for (const [key, group] of jobsByObject) {
    if (seen.has(key)) continue;
    const jobs = newestFirst(group);
    const latest = jobs[0];
    const scene = latest.scene_id ? scenes.get(latest.scene_id) : undefined;
    const stored = jobs.find((j) => j.status === "succeeded");
    const assets = stored ? jobAssets(stored) : [];
    const copy = copyState(assets);
    entries.push({
      ownerId: latest.user_id,
      projectId: scene?.project_id ?? null,
      sceneId: latest.scene_id,
      sceneTitle: scene?.title ?? null,
      objectId: latest.object_id,
      name: null,
      source: null,
      state: latest.status,
      copy,
      needsCopy: copy === "partly-copied" || copy === "provider-only",
      deleted: scene ? (scene.deleted_at ? "scene-deleted" : "world-removed") : "scene-gone",
      assets,
      latestJobId: latest.id,
      latestJobStatus: latest.status,
      thumbnailCopied: thumbnailOf(jobs),
    });
  }

  for (const entry of entries.sort(byPlace)) {
    const { counts } = report;
    counts.worlds++;
    if (entry.needsCopy) counts.needsCopy++;
    if (entry.deleted) {
      counts.deleted++;
      if (entry.needsCopy) counts.deletedNeedingCopy++;
      if (entry.copy === "unrecognised") counts.deletedUnrecognised++;
      report.deleted.push(entry);
    } else if (entry.copy === "copied") {
      counts.copied++;
      report.copied.push(entry);
    } else if (entry.copy === "partly-copied" || entry.copy === "provider-only") {
      if (entry.copy === "partly-copied") counts.partlyCopied++;
      else counts.providerOnly++;
      report.notCopied.push(entry);
    } else if (entry.copy === "unrecognised") {
      counts.unrecognised++;
      report.unrecognised.push(entry);
    } else {
      // No asset at all: say why, from the world's own state and its newest run.
      const running = entry.state === "queued" || entry.state === "running" || entry.latestJobStatus === "queued" || entry.latestJobStatus === "running";
      if (entry.state === "failed") counts.failed++;
      else if (running) counts.inProgress++;
      else counts.noAssets++;
      report.withoutAssets.push(entry);
    }
  }
  return report;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const UNSAFE_TO_PRINT = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
/**
 * A value a person chose (an id, a field name, a state), safe on one line of a
 * terminal. A plain id prints as it is. Anything else prints in quotes with
 * control characters written out, so it can neither start a line of its own,
 * send an escape sequence, nor pass for one of the report's own fields.
 */
function shown(value: string): string {
  if (/^[A-Za-z0-9_.:@-]+$/.test(value)) return value;
  return JSON.stringify(value).replace(UNSAFE_TO_PRINT, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}
function line(entry: WorldEntry): string {
  const where = entry.assets.length
    ? entry.assets
        .map((a) => `${shown(a.role)}: ${a.place === "first-party" ? "our storage" : a.place === "provider" ? `provider link (${a.host === null ? "unknown host" : shown(a.host)})` : "not recognised"}`)
        .join("; ")
    : `no assets (${entry.state === null ? "no state" : shown(entry.state)})`;
  const gone = entry.deleted ? ` [${entry.deleted.replace("-", " ")}]` : "";
  const id = (value: string | null) => (value === null ? "none" : shown(value));
  return `  owner ${shown(entry.ownerId)} · scene ${id(entry.sceneId)} · world ${id(entry.objectId)}${gone} · ${where}`;
}

/** The report in plain words, for an operator's terminal. */
export function describeWorldAssetInventory(report: WorldAssetInventory): string {
  const c = report.counts;
  const section = (title: string, list: WorldEntry[]) => (list.length ? [``, title, ...list.map(line)] : []);
  return [
    `World asset inventory (World API ends ${WORLD_API_ENDS}; provider asset links end ${WORLD_ASSET_LINKS_END}).`,
    `Read ${plural(report.read.scenes, "scene")} and ${plural(report.read.jobs, "world run")}. Nothing was fetched or changed.`,
    ``,
    `${plural(c.worlds, "world")} in all.`,
    `  Copied into our storage: ${c.copied}`,
    `  Partly copied: ${c.partlyCopied}`,
    `  At the provider only: ${c.providerOnly}`,
    `  Failed, nothing to copy: ${c.failed}`,
    `  Still running: ${c.inProgress}`,
    `  No assets yet: ${c.noAssets}`,
    `  Not recognised, to check by hand: ${c.unrecognised}`,
    `  Deleted: ${c.deleted} (${c.deletedNeedingCopy} with an asset outside our storage${c.deletedUnrecognised ? `, ${c.deletedUnrecognised} not recognised` : ""})`,
    `  Need a copy before ${WORLD_ASSET_LINKS_END}: ${c.needsCopy}`,
    ...section("Not copied (live worlds):", report.notCopied),
    ...section("Not recognised (live worlds; neither a link nor a key in the owner's folder):", report.unrecognised),
    ...section("Deleted worlds with an asset outside our storage:", report.deleted.filter((e) => e.needsCopy)),
    ...section("Deleted worlds with a reference that is not recognised:", report.deleted.filter((e) => e.copy === "unrecognised")),
    ...section("Without assets:", report.withoutAssets),
    ...(report.unreadableScenes.length
      ? [``, "Scenes that could not be read (their worlds are not counted):", ...report.unreadableScenes.map((s) => `  owner ${shown(s.ownerId)} · scene ${shown(s.sceneId)}`)]
      : []),
  ].join("\n");
}
