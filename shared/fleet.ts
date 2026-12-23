import { z } from "zod";

export const fleetId = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/);
export const fleetDigest = z.string().regex(/^[a-f0-9]{64}$/);
export const fleetSecret = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const boundedTime = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const build = z.string().regex(/^[A-Za-z0-9._+-]{1,64}$/);

export const fleetSlotSchema = z.object({
  id: fleetId,
  deviceId: fleetId,
  vramBytes: boundedTime,
  runtimeDigests: z.array(fleetDigest).min(1).max(16),
  recipeDigests: z.array(fleetDigest).min(1).max(16),
}).strict();
export const fleetEnrollmentSchema = z.object({
  code: fleetSecret,
  environment: fleetId,
  pool: fleetId,
  name: z.string().trim().min(1).max(80).regex(/^[A-Za-z0-9._ -]+$/),
  agentBuild: build,
}).strict();
export const fleetHeartbeatSchema = z.object({
  sequence: boundedTime,
  agentBuild: build,
  slots: z.array(fleetSlotSchema).max(16),
}).strict().superRefine(({ slots }, context) => {
  if (new Set(slots.map(slot => slot.id)).size !== slots.length ||
      new Set(slots.map(slot => slot.deviceId)).size !== slots.length) {
    context.addIssue({ code: "custom", message: "A physical GPU may appear in only one slot" });
  }
});
export type FleetSlot = z.infer<typeof fleetSlotSchema>;

export const FLEET_ROSTER_LIMIT = 100;
export const fleetRegistrySlotsSchema = z.array(fleetSlotSchema.strip()).max(16);
const fleetDesiredState = z.enum(["active", "draining", "revoked"]);
const fleetRegistryPoolSchema = z.object({
  id: fleetId,
  site_class: z.enum(["studio", "dedicated", "cloud-ephemeral"]),
  dispatch_enabled: z.union([z.literal(0), z.literal(1)]),
}).strict();
const fleetRegistryNodeSchema = z.object({
  id: fleetId,
  pool: fleetId,
  agentBuild: build,
  lastSeen: z.string().datetime().nullable(),
  status: z.enum(["online", "offline", "draining", "revoked"]),
  desiredState: fleetDesiredState,
  heartbeatStatus: z.enum(["unreported", "fresh", "stale"]),
  credentialStatus: z.enum(["valid", "expired", "revoked"]),
  slots: fleetRegistrySlotsSchema,
}).strict();
/** Registry fields from the admin response, which also carries a queue summary. */
export const fleetRegistrySnapshotSchema = z.object({
  version: z.literal(1),
  environment: fleetId,
  asOf: z.string().datetime(),
  pools: z.array(fleetRegistryPoolSchema).max(FLEET_ROSTER_LIMIT),
  nodes: z.array(fleetRegistryNodeSchema).max(FLEET_ROSTER_LIMIT),
  partial: z.boolean(),
});
export type FleetRegistrySnapshot = z.infer<typeof fleetRegistrySnapshotSchema>;

export const fleetLeaseKey = z.object({ jobId: fleetId, attemptId: fleetId }).strict();
export const fleetFixtureCompletion = fleetLeaseKey.extend({ resultSha256: fleetDigest }).strict();
