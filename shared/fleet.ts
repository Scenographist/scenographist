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

export const fleetLeaseKey = z.object({ jobId: fleetId, attemptId: fleetId }).strict();
export const fleetFixtureCompletion = fleetLeaseKey.extend({ resultSha256: fleetDigest }).strict();
