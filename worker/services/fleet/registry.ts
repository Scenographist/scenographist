import type { z } from "zod";
import type { Env } from "../../env";
import { generateToken, hashToken } from "../../auth/session";
import { ApiError, notFound, unauthorized } from "../../lib/errors";
import { failingNode } from "./health";
import {
  FLEET_ROSTER_LIMIT, fleetRegistrySlotsSchema, fleetSecret,
  type FleetDeviceClass, type fleetEnrollmentSchema, type fleetHeartbeatSchema, type FleetRegistrySnapshot,
} from "../../../shared/fleet";

export const FRESHNESS_MS = 45_000;
/** A node lives and dies with the bundle it enrolled with. For a row of fleet_nodes named `n`. */
export const validRelease = "EXISTS (SELECT 1 FROM fleet_releases nr WHERE nr.environment=n.environment AND nr.digest=n.release_digest AND nr.state='approved')";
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
  /** What the operator let this node in as. Its own reports never change it. */
  device_class: FleetDeviceClass;
}

export async function enrollFleetNode(env: Env, input: z.infer<typeof fleetEnrollmentSchema>, now = Date.now()) {
  requireLocalFleet(env);
  if (input.environment !== env.ENVIRONMENT) throw unauthorized("Enrollment refused");
  const id = crypto.randomUUID();
  const credential = generateToken();
  const expires = now + CREDENTIAL_LIFETIME_MS;
  const result = await env.DB.prepare(
    `INSERT INTO fleet_nodes
      (id, environment, pool_id, display_name, enrollment_digest, credential_digest, credential_expires_ms, agent_build, receipt_key, release_digest, device_class)
     SELECT ?, environment, pool_id, ?, digest, ?, ?, ?, ?, ?, device_class
       FROM fleet_enrollment_grants
      WHERE digest = ? AND environment = ? AND pool_id = ? AND expires_ms > ?
        AND EXISTS (SELECT 1 FROM fleet_releases r WHERE r.environment = fleet_enrollment_grants.environment AND r.digest = ? AND r.state = 'approved')
     ON CONFLICT(enrollment_digest) DO NOTHING`,
  ).bind(id, input.name, await hashToken(credential), expires, input.agentBuild, input.receiptKey ?? null, input.runtimeSha256, await hashToken(input.code),
    env.ENVIRONMENT, input.pool, now, input.runtimeSha256).run();
  // One answer for a bad code and an unapproved bundle; the code stays unused.
  if (result.meta.changes !== 1) throw unauthorized("Enrollment refused");
  return { nodeId: id, environment: env.ENVIRONMENT, pool: input.pool, credential, credentialExpiresAt: new Date(expires).toISOString() };
}

export async function authenticateFleetNode(env: Env, header: string | undefined, now = Date.now()) {
  requireLocalFleet(env);
  const parsed = fleetSecret.safeParse(header?.match(/^Bearer (.+)$/i)?.[1]);
  if (!parsed.success) throw unauthorized("Node authentication refused");
  const row = await env.DB.prepare(
    `SELECT id, environment, pool_id, credential_version, credential_digest, device_class
       FROM fleet_nodes n WHERE credential_digest = ? AND environment = ?
         AND credential_expires_ms > ? AND desired_state <> 'revoked' AND ${validRelease}`,
  ).bind(await hashToken(parsed.data), env.ENVIRONMENT, now).first<FleetIdentity>();
  if (!row) throw unauthorized("Node authentication refused");
  return row;
}

/**
 * Replaces the node's credential. A node that sends the digest of one it chose can repeat the request with that
 * credential when the reply is lost; one the service makes would be lost with the reply, and the node with it.
 */
export async function rotateFleetNode(env: Env, node: FleetIdentity, now = Date.now(), chosenDigest?: string) {
  requireLocalFleet(env);
  const answer = (expires: number, credential?: string) =>
    ({ nodeId: node.id, environment: node.environment, pool: node.pool_id, ...(credential ? { credential } : {}), credentialExpiresAt: new Date(expires).toISOString() });
  // The reply to this renewal was lost. The same secret must not last longer for being sent twice.
  if (chosenDigest === node.credential_digest) {
    const current = await env.DB.prepare(
      "SELECT credential_expires_ms AS expires FROM fleet_nodes n WHERE id=? AND environment=? AND credential_digest=? AND credential_expires_ms>? AND desired_state<>'revoked' AND " + validRelease,
    ).bind(node.id, env.ENVIRONMENT, chosenDigest, now).first<number>("expires");
    if (current === null) throw unauthorized("Node authentication refused");
    return answer(current);
  }
  const credential = chosenDigest ? undefined : generateToken();
  const expires = now + CREDENTIAL_LIFETIME_MS;
  const result = await env.DB.prepare(
    `UPDATE fleet_nodes AS n SET credential_digest = ?, credential_expires_ms = ?, credential_version = credential_version + 1
       WHERE id = ? AND environment = ? AND credential_version = ? AND credential_digest = ?
         AND credential_expires_ms > ? AND desired_state <> 'revoked' AND ${validRelease}`,
  ).bind(chosenDigest ?? await hashToken(credential!), expires, node.id, env.ENVIRONMENT, node.credential_version, node.credential_digest, now).run()
    .catch((e: Error) => { throw /UNIQUE/.test(e.message) ? new ApiError(409, "Choose another credential") : e; });
  if (result.meta.changes !== 1) throw unauthorized("Node authentication refused");
  return answer(expires, credential);
}

export async function heartbeatFleetNode(env: Env, node: FleetIdentity, input: z.infer<typeof fleetHeartbeatSchema>, now = Date.now()) {
  requireLocalFleet(env);
  // This stops a simulated node from naming itself a genuine GPU. It is not proof of hardware: nothing the node says is.
  if (input.slots.some(slot => slot.deviceClass !== "cpu" && slot.deviceClass !== node.device_class)) throw new ApiError(422, "This node was not enrolled for that kind of device");
  const [, result] = await env.DB.batch([
    // The first word of a new node: one node given up for another tenant has now been replaced.
    env.DB.prepare(`UPDATE fleet_nodes SET replacement_due_ms = NULL WHERE id = (SELECT gone.id FROM fleet_nodes gone JOIN fleet_nodes n ON n.environment = gone.environment AND n.pool_id = gone.pool_id
       WHERE n.id = ? AND n.environment = ? AND n.credential_version = ? AND n.credential_digest = ? AND n.credential_expires_ms > ? AND n.desired_state <> 'revoked' AND ${validRelease}
         AND n.heartbeat_sequence = -1 AND gone.replacement_due_ms > ? ORDER BY gone.replacement_due_ms, gone.id LIMIT 1)`)
      .bind(node.id, env.ENVIRONMENT, node.credential_version, node.credential_digest, now, now),
    env.DB.prepare(
    `UPDATE fleet_nodes AS n SET heartbeat_sequence = ?, last_seen_ms = ?, agent_build = ?, slots = ?
       WHERE id = ? AND environment = ? AND credential_version = ? AND credential_digest = ?
         AND credential_expires_ms > ? AND desired_state <> 'revoked' AND heartbeat_sequence < ? AND ${validRelease}`,
    ).bind(input.sequence, now, input.agentBuild, JSON.stringify(input.slots), node.id, env.ENVIRONMENT,
    node.credential_version, node.credential_digest, now, input.sequence)]);
  if (result.meta.changes !== 1) throw new ApiError(409, "Heartbeat did not advance");
}

/**
 * Whether any machine here could take work now, as yes or no (#1143). Outside the
 * test environment no machine can enrol (requireLocalFleet), so nothing is read.
 */
export async function machineReady(env: Env, now = Date.now()): Promise<boolean> {
  if (env.ENVIRONMENT !== "test") return false;
  return !!await env.DB.prepare(
    `SELECT 1 FROM fleet_nodes n JOIN fleet_pools p ON p.id = n.pool_id AND p.environment = n.environment
      WHERE n.environment = ? AND p.dispatch_enabled = 1 AND n.desired_state = 'active' AND n.last_seen_ms > ?
        AND n.credential_expires_ms > ? AND ${validRelease} AND NOT ${failingNode} LIMIT 1`,
  ).bind(env.ENVIRONMENT, now - FRESHNESS_MS, now).first();
}

interface RegistryNodeRow {
  id: string;
  pool_id: string;
  desired_state: FleetRegistrySnapshot["nodes"][number]["desiredState"];
  last_seen_ms: number | null;
  agent_build: string;
  slots: string;
  credential_expires_ms: number;
  failing: number;
  released: number;
}

export async function fleetOverview(env: Env, now = Date.now()): Promise<FleetRegistrySnapshot> {
  requireLocalFleet(env);
  const probeLimit = FLEET_ROSTER_LIMIT + 1;
  const [pools, nodes] = await Promise.all([
    env.DB.prepare(`SELECT id, site_class, dispatch_enabled FROM fleet_pools WHERE environment = ? ORDER BY id LIMIT ?`)
      .bind(env.ENVIRONMENT, probeLimit).all<FleetRegistrySnapshot["pools"][number]>(),
    env.DB.prepare(`SELECT id, pool_id, desired_state, last_seen_ms, agent_build, slots, credential_expires_ms, ${failingNode} AS failing, ${validRelease} AS released
      FROM fleet_nodes n WHERE environment = ? ORDER BY id LIMIT ?`)
      .bind(env.ENVIRONMENT, probeLimit).all<RegistryNodeRow>(),
  ]);
  return {
    version: 1,
    environment: env.ENVIRONMENT,
    asOf: new Date(now).toISOString(),
    pools: pools.results.slice(0, FLEET_ROSTER_LIMIT),
    nodes: nodes.results.slice(0, FLEET_ROSTER_LIMIT).map(row => {
      const desiredState = row.desired_state;
      const lastSeen = row.last_seen_ms;
      const heartbeatStatus = lastSeen === null ? "unreported" : now - lastSeen >= FRESHNESS_MS ? "stale" : "fresh";
      const credentialStatus = desiredState === "revoked" || !row.released ? "revoked" : row.credential_expires_ms <= now ? "expired" : "valid";
      const online = heartbeatStatus === "fresh" && credentialStatus === "valid";
      return {
        id: row.id, pool: row.pool_id, agentBuild: row.agent_build,
        lastSeen: lastSeen === null ? null : new Date(lastSeen).toISOString(),
        status: desiredState === "active" ? online ? "online" : "offline" : desiredState,
        desiredState, heartbeatStatus, credentialStatus, failing: !!row.failing,
        slots: fleetRegistrySlotsSchema.parse(JSON.parse(row.slots)),
      };
    }),
    partial: pools.results.length > FLEET_ROSTER_LIMIT || nodes.results.length > FLEET_ROSTER_LIMIT,
  };
}
