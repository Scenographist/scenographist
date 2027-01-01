/**
 * What the Speckle exchange (speckle-exchange.ts) stores, in D1 (#1124):
 * connections, previews and receipts. Every statement names the owner.
 */
import type { Env } from "../env";
import { CONNECT_CONTRACT, exchangeReceiptSchema, type Connection, type ExchangeReceipt } from "../../shared/connect-contract";
import { liveProject, liveScene } from "../db/deleted";
import { ApiError, notFound } from "../lib/errors";
import { openToken, sealToken } from "../lib/token-box";
import { now } from "../lib/ids";
import { ownedScene, writeScene } from "./scene";
import { readScene } from "./takes";
import type { ExchangeDeps, PreviewStore, ReceiptLog, SceneWriter } from "./speckle-exchange";
import type { ImportPlan } from "./speckle-import";

interface ConnectionRow {
  id: string;
  user_id: string;
  connector: "speckle";
  label: string;
  host: string;
  project_id: string | null;
  scene_id: string | null;
  token_ciphertext: string | null;
  created_at: string;
  expires_at: string | null;
  revoked_at: string | null;
  last_receipt?: string | null;
}
/** A connection as its owner sees it. `hasToken` is all that is ever said about the token. */
export interface ConnectorConnection extends Connection {
  host: string;
  hasToken: boolean;
}
const toConnection = (r: ConnectionRow): ConnectorConnection => {
  const last = r.last_receipt ? exchangeReceiptSchema.parse(JSON.parse(r.last_receipt)) : null;
  return {
    contract: CONNECT_CONTRACT, connectionId: r.id, connector: r.connector, label: r.label,
    mode: "versioned", direction: "in", access: "read",
    scope: { projectId: r.project_id, sceneId: r.scene_id },
    createdAt: r.created_at, expiresAt: r.expires_at, revokedAt: r.revoked_at,
    lastSuccessfulExchange: last && { at: last.at, exchangeId: last.exchangeId, source: last.source },
    host: r.host, hasToken: r.token_ciphertext !== null,
  };
};
const SELECT = `SELECT c.*, (SELECT r.receipt FROM connector_receipts r WHERE r.connection_id = c.id AND r.user_id = c.user_id
  AND r.status <> 'refused' ORDER BY r.at DESC, r.rowid DESC LIMIT 1) AS last_receipt FROM connector_connections c`;

/** Live connections one account may hold. */
export const MAX_CONNECTIONS = 50;

export async function listConnections(env: Env, userId: string): Promise<ConnectorConnection[]> {
  const { results } = await env.DB.prepare(`${SELECT} WHERE c.user_id = ? ORDER BY c.created_at DESC LIMIT 200`).bind(userId).all<ConnectionRow>();
  return results.map(toConnection);
}

export async function createConnection(
  env: Env,
  userId: string,
  input: { label: string; host: string; projectId: string | null; sceneId: string | null; token?: string; expiresAt: string | null },
): Promise<ConnectorConnection> {
  let projectId = input.projectId;
  if (input.sceneId) {
    const scene = await ownedScene(env.DB, input.sceneId, userId);
    if (projectId && scene.project_id !== projectId) throw notFound("Scene not found");
    projectId = scene.project_id;
  } else if (projectId) {
    const project = await env.DB.prepare(`SELECT 1 AS ok FROM projects WHERE id = ? AND user_id = ? AND ${liveProject("projects.id")}`).bind(projectId, userId).first();
    if (!project) throw notFound("Project not found");
  }
  const id = `conn_${crypto.randomUUID()}`;
  const sealed = input.token ? await sealToken(env, { userId, recordId: id }, input.token) : null;
  if (input.token && !sealed)
    throw new ApiError(503, "Access tokens cannot be stored here yet. Nothing was saved.", { reason: "token_storage_unavailable" });
  const inserted = await env.DB.prepare(
    `INSERT INTO connector_connections (id, user_id, connector, label, host, project_id, scene_id, token_ciphertext, created_at, expires_at)
     SELECT ?1, ?2, 'speckle', ?3, ?4, ?5, ?6, ?7, ?8, ?9
      WHERE (SELECT COUNT(*) FROM connector_connections WHERE user_id = ?2 AND revoked_at IS NULL) < ?10`,
  ).bind(id, userId, input.label, input.host, projectId, input.sceneId, sealed, now(), input.expiresAt, MAX_CONNECTIONS).run();
  if (!inserted.meta.changes) throw new ApiError(409, `An account can hold ${MAX_CONNECTIONS} connections. Revoke one you no longer use.`);
  return requireConnection(env, userId, id);
}

export async function requireConnection(env: Env, userId: string, id: string): Promise<ConnectorConnection> {
  const row = await env.DB.prepare(`${SELECT} WHERE c.id = ? AND c.user_id = ?`).bind(id, userId).first<ConnectionRow>();
  if (!row) throw notFound("Connection not found");
  return toConnection(row);
}

/** The token to send to the connection's own host. Null: it has none. Throws when it cannot be read any more. */
export async function connectionToken(env: Env, userId: string, id: string): Promise<string | null> {
  const row = await env.DB.prepare("SELECT token_ciphertext FROM connector_connections WHERE id = ? AND user_id = ? AND revoked_at IS NULL")
    .bind(id, userId).first<{ token_ciphertext: string | null }>();
  if (!row?.token_ciphertext) return null;
  const token = await openToken(env, { userId, recordId: id }, row.token_ciphertext);
  if (!token) throw new ApiError(503, "This connection's token can no longer be read. Revoke it and connect again.", { reason: "token_unreadable" });
  return token;
}

/** Ends the connection and forgets its token and open previews. Receipts stay. */
export async function revokeConnection(env: Env, userId: string, id: string): Promise<void> {
  const [revoked] = await env.DB.batch([
    env.DB.prepare("UPDATE connector_connections SET revoked_at = ?, token_ciphertext = NULL WHERE id = ? AND user_id = ? AND revoked_at IS NULL").bind(now(), id, userId),
    env.DB.prepare("DELETE FROM connector_previews WHERE connection_id = ? AND user_id = ?").bind(id, userId),
  ]);
  if (!revoked.meta.changes) throw notFound("Connection not found");
}

export function previewStore(env: Env): PreviewStore {
  return {
    async put(plan) {
      await env.DB.batch([
        // A new preview replaces the open one for the same scene, so they cannot pile up.
        env.DB.prepare("DELETE FROM connector_previews WHERE user_id = ? AND connection_id = ? AND scene_id = ?")
          .bind(plan.ownerId, plan.connectionId, plan.sceneId),
        env.DB.prepare("INSERT INTO connector_previews (id, user_id, connection_id, scene_id, plan, expires_at) VALUES (?, ?, ?, ?, ?, ?)")
          // Skipped elements are only shown with the preview; there can be thousands.
          .bind(plan.previewId, plan.ownerId, plan.connectionId, plan.sceneId, JSON.stringify({ ...plan, skipped: [] }), plan.expiresAt),
      ]);
    },
    async take(previewId, ownerId) {
      // One statement, so two answers to the same preview cannot both have it.
      const row = await env.DB.prepare(`DELETE FROM connector_previews WHERE id = ? AND user_id = ? AND ${liveScene("connector_previews.scene_id")} RETURNING plan`)
        .bind(previewId, ownerId).first<{ plan: string }>();
      return row ? (JSON.parse(row.plan) as ImportPlan) : null;
    },
  };
}

/** Hourly: previews nobody answered. */
export async function sweepPreviews(env: Pick<Env, "DB">, at: number): Promise<void> {
  await env.DB.prepare("DELETE FROM connector_previews WHERE expires_at <= ?").bind(new Date(at).toISOString()).run();
}

export function receiptLog(env: Env): ReceiptLog {
  return {
    async append(receipt) {
      await env.DB.prepare(
        `INSERT INTO connector_receipts (exchange_id, user_id, connection_id, scene_id, status, receipt, at)
         VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (exchange_id) DO NOTHING`,
      ).bind(receipt.exchangeId, receipt.ownerId, receipt.connectionId, receipt.scope.sceneId, receipt.status, JSON.stringify(receipt), receipt.at).run();
    },
    async list(connectionId, ownerId) {
      const { results } = await env.DB.prepare(
        "SELECT receipt FROM connector_receipts WHERE connection_id = ? AND user_id = ? ORDER BY at DESC, rowid DESC LIMIT 500",
      ).bind(connectionId, ownerId).all<{ receipt: string }>();
      return results.map((r) => exchangeReceiptSchema.parse(JSON.parse(r.receipt)) as ExchangeReceipt);
    },
  };
}

/** The scene's own read and write path: ownership, locks, validation and the revision check are all there. */
function sceneWriter(env: Env): SceneWriter {
  return {
    async read(sceneId, userId) {
      try {
        return { scene: await readScene(env, userId, sceneId), projectOwnerId: userId };
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) return null;
        throw e;
      }
    },
    async write(sceneId, userId, batch, source) {
      const res = await writeScene(env, userId, sceneId, batch, source, "drawn");
      const body = (await res.json()) as { revision?: number; error?: string; details?: { revision?: number } };
      if (res.ok) return { ok: true, revision: body.revision! };
      if (res.status === 409) return { ok: false, currentRevision: body.details?.revision ?? (await readScene(env, userId, sceneId)).revision };
      throw new ApiError(res.status as 422, body.error ?? "The import could not be saved", body.details);
    },
  };
}

export const exchangeDeps = (env: Env): ExchangeDeps => ({
  previews: previewStore(env), receipts: receiptLog(env), scenes: sceneWriter(env), ids: () => crypto.randomUUID(),
});
