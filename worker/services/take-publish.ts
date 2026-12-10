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
import { publicationExchangeReceipt, type Publication } from "../../shared/export/take-publication";
import type { ExchangeReceipt } from "../../shared/connect-contract";
import { ApiError, notFound } from "../lib/errors";
import { id, now } from "../lib/ids";
import { ownedTake } from "./takes";
import { PublicationError, publicationPaths, publishFrozenTake } from "./export/take-publication";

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
    `SELECT id FROM export_packages
     WHERE user_id = ? AND scene_id = ? AND kind = 'engine' AND status = 'succeeded' AND cancelled_at IS NULL
       AND json_extract(options, '$.takeId') = ?
     ORDER BY created_at DESC, rowid DESC LIMIT 1`,
  )
    .bind(userId, take.scene_id, take.id)
    .first<{ id: string }>();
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
  const prefix = `users/${userId}/publications/${publication.publicationId}/`;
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
