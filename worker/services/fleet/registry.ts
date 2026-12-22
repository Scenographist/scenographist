import type { z } from "zod";
import type { Env } from "../../env";
import { generateToken, hashToken } from "../../auth/session";
import { ApiError, notFound, unauthorized } from "../../lib/errors";
import { fleetSecret, type fleetEnrollmentSchema, type fleetHeartbeatSchema, type FleetSlot } from "../../../shared/fleet";

export const FRESHNESS_MS = 45_000;
const CREDENTIAL_LIFETIME_MS = 24 * 60 * 60_000;

export function requireLocalFleet(env: Env) {
  if (env.ENVIRONMENT !== "test") throw notFound();
}

export interface FleetIdentity {
  id: string;
  environment: string;
  pool_id: string;
  credential_version: number;
  credential_digest: string;
}

export async function enrollFleetNode(env: Env, input: z.infer<typeof fleetEnrollmentSchema>, now = Date.now()) {
  requireLocalFleet(env);
  if (input.environment !== env.ENVIRONMENT) throw unauthorized("Enrollment refused");
  const id = crypto.randomUUID();
  const credential = generateToken();
  const expires = now + CREDENTIAL_LIFETIME_MS;
  const result = await env.DB.prepare(
    `INSERT INTO fleet_nodes
      (id, environment, pool_id, display_name, enrollment_digest, credential_digest, credential_expires_ms, agent_build)
     SELECT ?, environment, pool_id, ?, digest, ?, ?, ?
       FROM fleet_enrollment_grants
      WHERE digest = ? AND environment = ? AND pool_id = ? AND expires_ms > ?
     ON CONFLICT(enrollment_digest) DO NOTHING`,
  ).bind(id, input.name, await hashToken(credential), expires, input.agentBuild, await hashToken(input.code),
    env.ENVIRONMENT, input.pool, now).run();
  if (result.meta.changes !== 1) throw unauthorized("Enrollment refused");
  return { nodeId: id, environment: env.ENVIRONMENT, pool: input.pool, credential, credentialExpiresAt: new Date(expires).toISOString() };
}

export async function authenticateFleetNode(env: Env, header: string | undefined, now = Date.now()) {
  requireLocalFleet(env);
  const parsed = fleetSecret.safeParse(header?.match(/^Bearer (.+)$/i)?.[1]);
  if (!parsed.success) throw unauthorized("Node authentication refused");
  const row = await env.DB.prepare(
    `SELECT id, environment, pool_id, credential_version, credential_digest
       FROM fleet_nodes WHERE credential_digest = ? AND environment = ?
         AND credential_expires_ms > ? AND desired_state <> 'revoked'`,
  ).bind(await hashToken(parsed.data), env.ENVIRONMENT, now).first<FleetIdentity>();
  if (!row) throw unauthorized("Node authentication refused");
  return row;
}

export async function rotateFleetNode(env: Env, node: FleetIdentity, now = Date.now()) {
  requireLocalFleet(env);
  const credential = generateToken();
  const expires = now + CREDENTIAL_LIFETIME_MS;
  const result = await env.DB.prepare(
    `UPDATE fleet_nodes SET credential_digest = ?, credential_expires_ms = ?, credential_version = credential_version + 1
       WHERE id = ? AND environment = ? AND credential_version = ? AND credential_digest = ?
         AND credential_expires_ms > ? AND desired_state <> 'revoked'`,
  ).bind(await hashToken(credential), expires, node.id, env.ENVIRONMENT, node.credential_version, node.credential_digest, now).run();
  if (result.meta.changes !== 1) throw unauthorized("Node authentication refused");
  return { nodeId: node.id, environment: node.environment, pool: node.pool_id, credential, credentialExpiresAt: new Date(expires).toISOString() };
}

export async function heartbeatFleetNode(env: Env, node: FleetIdentity, input: z.infer<typeof fleetHeartbeatSchema>, now = Date.now()) {
  requireLocalFleet(env);
  const result = await env.DB.prepare(
    `UPDATE fleet_nodes SET heartbeat_sequence = ?, last_seen_ms = ?, agent_build = ?, slots = ?
       WHERE id = ? AND environment = ? AND credential_version = ? AND credential_digest = ?
         AND credential_expires_ms > ? AND desired_state <> 'revoked' AND heartbeat_sequence < ?`,
  ).bind(input.sequence, now, input.agentBuild, JSON.stringify(input.slots), node.id, env.ENVIRONMENT,
    node.credential_version, node.credential_digest, now, input.sequence).run();
  if (result.meta.changes !== 1) throw new ApiError(409, "Heartbeat did not advance");
}

export async function fleetOverview(env: Env, now = Date.now()) {
  requireLocalFleet(env);
  const [pools, nodes] = await Promise.all([
    env.DB.prepare(`SELECT id, site_class, dispatch_enabled FROM fleet_pools WHERE environment = ? ORDER BY id LIMIT 100`).bind(env.ENVIRONMENT).all<{id: string; site_class: string; dispatch_enabled: number}>(),
    env.DB.prepare(`SELECT id, pool_id, desired_state, last_seen_ms, agent_build, slots, credential_expires_ms
      FROM fleet_nodes WHERE environment = ? ORDER BY id LIMIT 100`).bind(env.ENVIRONMENT).all<{
        id: string; pool_id: string; desired_state: string; last_seen_ms: number | null;
        agent_build: string; slots: string; credential_expires_ms: number;
      }>(),
  ]);
  return {
    environment: env.ENVIRONMENT,
    asOf: new Date(now).toISOString(),
    pools: pools.results,
    nodes: nodes.results.map(row => ({
      id: row.id, pool: row.pool_id, agentBuild: row.agent_build,
      lastSeen: typeof row.last_seen_ms === "number" ? new Date(row.last_seen_ms).toISOString() : null,
      status: row.desired_state === "revoked" ? "revoked" : row.desired_state === "draining" ? "draining" :
        typeof row.last_seen_ms !== "number" || now - row.last_seen_ms >= FRESHNESS_MS || Number(row.credential_expires_ms) <= now ? "offline" : "online",
      slots: JSON.parse(String(row.slots)) as FleetSlot[],
    })),
    partial: pools.results.length === 100 || nodes.results.length === 100,
  };
}
