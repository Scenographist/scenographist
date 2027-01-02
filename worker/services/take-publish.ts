/**
 * Take-scoped Publish (#316): seal a frozen take's stored files once.
 *
 * Inputs are the files the take's newest finished engine package already
 * stored in R2 (POST /api/scenes/:id/exports with options.takeId). Nothing is
 * rendered here: publishFrozenTake is given those bytes and only hashes them.
 * The sealed publication and the file bytes are then copied under one R2
 * prefix, and the manifest, digest and receipt are recorded once in
 * take_publications, keyed by take. So:
 *  - publishing the same take again returns the stored row, "unchanged";
 *  - a retry after an interrupted download reads the same stored objects;
 *  - two concurrent requests seal the same bytes, one row wins (INSERT OR
 *    IGNORE on the take id) and the other reports the winner as unchanged.
 * The receipt's target stays null: naming a receiving application needs a
 * rule the owner has not approved (docs/take-publication.md).
 */
import type { Env } from "../env";
import type { Scene } from "../../shared/scene";
import { SOURCE_FRAME, publicationExchangeReceipt, type Publication } from "../../shared/export/take-publication";
import type { ExchangeReceipt } from "../../shared/connect-contract";
import { liveScene } from "../db/deleted";
import { ApiError, notFound } from "../lib/errors";
import { id, now } from "../lib/ids";
import { ownedTake } from "./takes";
import { PublicationError, publicationOutline, publicationPaths, publishFrozenTake } from "./export/take-publication";
import { userRoot } from "../lib/storage-keys";

export interface StoredPublication {
  takeId: string;
  sceneId: string;
  packageId: string;
  publicationId: string;
  digest: string;
  manifest: Publication["manifest"];
  receipt: ExchangeReceipt;
  createdAt: string;
  r2Prefix: string;
}

type Row = {
  take_id: string;
  scene_id: string;
  package_id: string;
  publication_id: string;
  digest: string;
  manifest: string;
  receipt: string;
  r2_prefix: string;
  created_at: string;
};

const fromRow = (r: Row): StoredPublication => ({
  takeId: r.take_id,
  sceneId: r.scene_id,
  packageId: r.package_id,
  publicationId: r.publication_id,
  digest: r.digest,
  manifest: JSON.parse(r.manifest),
  receipt: JSON.parse(r.receipt),
  createdAt: r.created_at,
  r2Prefix: r.r2_prefix,
});

/** The drop layout the local file drop and scripts/receiving/check_publication.py read. */
export const PUBLICATION_JSON = "publication.json";
export const RECEIPT_JSON = "receipt.json";
export const filesKey = (prefix: string, path: string) => `${prefix}files/${path}`;
export const json = (value: unknown) => new TextEncoder().encode(JSON.stringify(value, null, 2) + "\n");

export async function storedPublication(env: Env, userId: string, takeId: string): Promise<StoredPublication | null> {
  const row = await env.DB.prepare("SELECT * FROM take_publications WHERE take_id = ? AND user_id = ?")
    .bind(takeId, userId)
    .first<Row>();
  return row ? fromRow(row) : null;
}

/** The take's newest finished, uncancelled engine package: the only source of publication bytes. */
async function takePackage(env: Env, userId: string, take: { id: string; scene_id: string }) {
  return env.DB.prepare(
    `SELECT id, created_at FROM export_packages
     WHERE user_id = ? AND scene_id = ? AND kind = 'engine' AND status = 'succeeded' AND cancelled_at IS NULL
       AND json_extract(options, '$.takeId') = ?
     ORDER BY created_at DESC, rowid DESC LIMIT 1`,
  )
    .bind(userId, take.scene_id, take.id)
    .first<{ id: string; created_at: string }>();
}

/** The take's newest engine package of any state, so the sheet can say one is still running. */
async function latestTakePackage(env: Env, userId: string, take: { id: string; scene_id: string }) {
  return env.DB.prepare(
    `SELECT id, status, cancelled_at FROM export_packages
     WHERE user_id = ? AND scene_id = ? AND kind = 'engine' AND json_extract(options, '$.takeId') = ?
     ORDER BY created_at DESC, rowid DESC LIMIT 1`,
  )
    .bind(userId, take.scene_id, take.id)
    .first<{ id: string; status: string; cancelled_at: string | null }>();
}

export interface PublicationPreview {
  takeId: string;
  sceneId: string;
  takeNumber: number;
  takeName: string;
  sceneRevision: number;
  frozenAt: string;
  frame: typeof SOURCE_FRAME;
  paths: string[];
  objects: { id: string; name: string; kind: string; fidelity: "exact" | "visual_only" }[];
  materials: { id: string; name: string }[];
  /** The finished package Publish would seal, or null. */
  package: { id: string; createdAt: string } | null;
  /** The newest engine package of this take when none has finished: queued, running, failed or cancelled. */
  pendingPackage: { id: string; status: string } | null;
  /** The stored publication, once there is one; Publish then answers unchanged. */
  published: { publicationId: string; digest: string; publishedAt: string } | null;
  /** Why Publish cannot run now, with the next step; null when it can. */
  blocked: string | null;
}

/**
 * What Publish would seal, read before anything is written: the take's source,
 * frame, paths, objects (proxies marked visual_only) and materials, and whether
 * a finished engine package exists. Reads only; renders, hashes and stores nothing.
 */
export async function publicationPreview(env: Env, userId: string, takeId: string): Promise<PublicationPreview> {
  const take = await ownedTake(env, userId, takeId);
  const snapshot = JSON.parse(take.snapshot) as Scene;
  const outline = publicationOutline(snapshot);
  const [pkg, stored] = await Promise.all([takePackage(env, userId, take), storedPublication(env, userId, take.id)]);
  const latest = pkg ? null : await latestTakePackage(env, userId, take);
  const pendingPackage = latest ? { id: latest.id, status: latest.cancelled_at ? "cancelled" : latest.status } : null;
  let blocked: string | null = null;
  if (!stored && !outline.objects.length) blocked = "The take has no visible objects to publish.";
  else if (!stored && !pkg)
    blocked =
      pendingPackage && (pendingPackage.status === "queued" || pendingPackage.status === "running")
        ? `Take ${take.number}'s engine export is ${pendingPackage.status}. Publish when it finishes.`
        : `Take ${take.number} has no finished engine package. Export the take (engine) first.`;
  return {
    takeId: take.id,
    sceneId: take.scene_id,
    takeNumber: take.number,
    takeName: take.name,
    sceneRevision: take.scene_revision,
    frozenAt: take.created_at,
    frame: SOURCE_FRAME,
    paths: publicationPaths(snapshot),
    objects: outline.objects.map(({ id, name, kind, fidelity }) => ({ id, name, kind, fidelity })),
    materials: outline.materials.map(({ id, name }) => ({ id, name })),
    package: pkg ? { id: pkg.id, createdAt: pkg.created_at } : null,
    pendingPackage,
    published: stored ? { publicationId: stored.publicationId, digest: stored.digest, publishedAt: stored.createdAt } : null,
    blocked,
  };
}

export async function publishTake(
  env: Env,
  userId: string,
  takeId: string,
): Promise<{ status: "applied" | "unchanged"; publication: StoredPublication }> {
  const take = await ownedTake(env, userId, takeId);
  const existing = await storedPublication(env, userId, take.id);
  if (existing) return { status: "unchanged", publication: existing };

  const snapshot = JSON.parse(take.snapshot) as Scene;
  const pkg = await takePackage(env, userId, take);
  if (!pkg)
    throw new ApiError(
      409,
      `Take ${take.number} has no finished engine package. Export the take (engine) first; Publish seals the files that package stored.`,
    );

  const stored: Record<string, Uint8Array> = {};
  for (const path of publicationPaths(snapshot)) {
    const file = await env.DB.prepare("SELECT r2_key, size_bytes, status FROM export_files WHERE package_id = ? AND path = ?")
      .bind(pkg.id, path)
      .first<{ r2_key: string; size_bytes: number | null; status: string }>();
    const object = file?.status === "succeeded" ? await env.BUCKET.get(file.r2_key) : null;
    if (!file || !object)
      throw new ApiError(
        409,
        `${path} is listed for take ${take.number} but package ${pkg.id} has not stored it. Export the take (engine) again, then publish.`,
      );
    const bytes = new Uint8Array(await object.arrayBuffer());
    if (file.size_bytes !== null && bytes.byteLength !== file.size_bytes)
      throw new ApiError(409, `${path} in package ${pkg.id} no longer matches its recorded size. Export the take (engine) again, then publish.`);
    stored[path] = bytes;
  }

  let sealed: Awaited<ReturnType<typeof publishFrozenTake>>;
  try {
    sealed = await publishFrozenTake(
      { id: take.id, sceneId: take.scene_id, number: take.number, name: take.name, sceneRevision: take.scene_revision, createdAt: take.created_at },
      snapshot,
      stored,
    );
  } catch (error) {
    if (error instanceof PublicationError) throw new ApiError(409, error.message);
    throw error;
  }
  const { publication, files } = sealed;
  const at = now();
  const receipt = publicationExchangeReceipt(publication, {
    exchangeId: id("exc"),
    connectionId: `frozen-takes:${take.scene_id}`,
    ownerId: userId,
    at,
  });
  const prefix = `${userRoot(userId)}publications/${publication.publicationId}/`;
  // Content-addressed by publication id: a concurrent or interrupted attempt writes the same bytes.
  for (const [path, bytes] of Object.entries(files)) await env.BUCKET.put(filesKey(prefix, path), bytes);
  await env.BUCKET.put(prefix + PUBLICATION_JSON, json(publication));

  const inserted = await env.DB.prepare(
    `INSERT OR IGNORE INTO take_publications
       (take_id, user_id, scene_id, publication_id, digest, manifest, package_id, r2_prefix, receipt, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(take.id, userId, take.scene_id, publication.publicationId, publication.digest, JSON.stringify(publication.manifest), pkg.id, prefix, JSON.stringify(receipt), at)
    .run();
  // The receipt lives in the row only, so a losing concurrent request cannot replace it.
  const row = (await storedPublication(env, userId, take.id))!;
  return { status: inserted.meta.changes ? "applied" : "unchanged", publication: row };
}

/** The stored publication or a 404 that says why. */
export async function requirePublication(env: Env, userId: string, takeId: string) {
  const take = await ownedTake(env, userId, takeId);
  const publication = await storedPublication(env, userId, take.id);
  if (!publication) throw notFound(`Take ${take.number} has not been published.`);
  return publication;
}

// ---------------------------------------------------------------- connectors (#1127)

/** The account's publications whose scene is live, newest first; optionally one project's or one scene's. */
export async function listPublications(env: Env, userId: string, within: { projectId?: string | null; sceneId?: string | null } = {}) {
  const { results } = await env.DB.prepare(
    `SELECT p.* FROM take_publications p JOIN scenes s ON s.id = p.scene_id
     WHERE p.user_id = ?1 AND ${liveScene("p.scene_id")}
       AND (?2 IS NULL OR s.project_id = ?2) AND (?3 IS NULL OR p.scene_id = ?3)
     ORDER BY p.created_at DESC, p.rowid DESC LIMIT 200`,
  )
    .bind(userId, within.projectId ?? null, within.sceneId ?? null)
    .all<Row>();
  return results.map(fromRow);
}

/**
 * The application and version a receipt names. It may be filled only from a
 * rule the owner has approved, and none is approved, so it is always null.
 * What a connection calls itself is not evidence. An approved rule goes here.
 */
export function approvedReceiptTarget(): ExchangeReceipt["target"] {
  return null;
}

export interface Acknowledgement {
  publicationId: string;
  digest: string;
  receipt: ExchangeReceipt;
  /** The label of the connection that sent it. */
  connection: string;
  at: string;
}

type AckRow = { publication_id: string; digest: string; receipt: string; label: string; created_at: string };
const ACK = `SELECT a.publication_id, a.digest, a.receipt, a.created_at, t.label
  FROM publication_acknowledgements a JOIN api_tokens t ON t.id = a.token_id`;
const fromAck = (r: AckRow): Acknowledgement => ({
  publicationId: r.publication_id,
  digest: r.digest,
  receipt: JSON.parse(r.receipt),
  connection: r.label,
  at: r.created_at,
});

export async function publicationAcknowledgements(env: Env, userId: string, takeId: string): Promise<Acknowledgement[]> {
  const { results } = await env.DB.prepare(`${ACK} WHERE a.take_id = ? AND a.user_id = ? ORDER BY a.created_at DESC, a.rowid DESC`)
    .bind(takeId, userId)
    .all<AckRow>();
  return results.map(fromAck);
}

/**
 * A receiving tool says it imported a publication. The id and digest must be
 * the stored ones; otherwise nothing is recorded. One receipt per connection
 * and publication: a repeat returns the first as "unchanged". The receipt
 * records what the tool said. It does not prove the import.
 */
export async function acknowledgePublication(
  env: Env,
  userId: string,
  tokenId: string,
  input: { takeId: string; publicationId: string; digest: string },
): Promise<{ status: "applied" | "unchanged"; acknowledgement: Acknowledgement }> {
  const stored = await requirePublication(env, userId, input.takeId);
  if (stored.publicationId !== input.publicationId || stored.digest !== input.digest.toLowerCase())
    throw new ApiError(409, "The digest does not match this publication. Download it again and check the files. Nothing was recorded.", {
      publicationId: stored.publicationId,
    });
  const at = now();
  const receipt: ExchangeReceipt = {
    ...publicationExchangeReceipt(stored, { exchangeId: id("exc"), connectionId: tokenId, ownerId: userId, at }),
    target: approvedReceiptTarget(),
  };
  const inserted = await env.DB.prepare(
    `INSERT OR IGNORE INTO publication_acknowledgements (id, user_id, take_id, token_id, publication_id, digest, receipt, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(receipt.exchangeId, userId, stored.takeId, tokenId, stored.publicationId, stored.digest, JSON.stringify(receipt), at)
    .run();
  const row = (await env.DB.prepare(`${ACK} WHERE a.token_id = ? AND a.publication_id = ?`)
    .bind(tokenId, stored.publicationId)
    .first<AckRow>())!;
  return { status: inserted.meta.changes ? "applied" : "unchanged", acknowledgement: fromAck(row) };
}
