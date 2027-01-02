import { z } from "zod";
import { usageReportSchema } from "./usage";

export const fleetId = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/);
export const fleetDigest = z.string().regex(/^[a-f0-9]{64}$/);
export const fleetSecret = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const boundedTime = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const build = z.string().regex(/^[A-Za-z0-9._+-]{1,64}$/);

/**
 * What the work runs on. A software renderer behind a GPU interface is
 * "gpu-simulated", never "gpu".
 */
export const fleetDeviceClass = z.enum(["cpu", "gpu-simulated", "gpu"]);
export type FleetDeviceClass = z.infer<typeof fleetDeviceClass>;
/**
 * What a result proves about its device. "gpu" is only the node's own report,
 * so its results are unqualified: nothing here can produce a measured GPU
 * result, which needs the hardware qualification in #393.
 */
export const FLEET_EVIDENCE = { cpu: "cpu-reference", "gpu-simulated": "simulated-gpu", gpu: "unqualified-gpu-report" } as const satisfies Record<FleetDeviceClass, string>;

export const fleetSlotSchema = z.object({
  id: fleetId,
  deviceId: fleetId,
  deviceClass: fleetDeviceClass,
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
  /** The installed worker bundle. It must be an approved release. */
  runtimeSha256: fleetDigest,
  /** Once registered, every result from this node must be signed with it. */
  receiptKey: z.string().regex(/^[A-Za-z0-9_-]{43}$/).optional(),
}).strict();
/** The digest of a credential the node made and saved before asking. Absent: the service makes one. */
export const fleetRotationSchema = z.object({ credentialDigest: fleetDigest.optional() }).strict();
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
  /** Its last three jobs all failed. It gets no new work until an operator resumes it. */
  failing: z.boolean(),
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

const contractName = z.string().regex(/^[a-z][a-z0-9-]{0,40}$/);
const positive = z.number().int().positive();
export const FLEET_MAX_ARTIFACT_BYTES = 32 * 1024 * 1024;
/**
 * What one job may read, run and write. Stored by its digest, which the lease
 * names, so a node can check that it received the assignment it was leased.
 * A scene package is the only input kind: datasets and model weights need a
 * rights record at lease and at read (#454), and no store for those exists.
 */
export const fleetAssignmentSchema = z.object({
  schema: z.literal("scenographist.fleet-assignment/v1"),
  /** What the recipe computes on. The node refuses a recipe of another class. */
  device: fleetDeviceClass,
  recipe: z.object({ id: z.string().regex(/^[a-z][a-z0-9.-]{0,60}$/), version: z.string().regex(/^[0-9]{1,6}$/) }).strict(),
  params: z.record(z.string(), z.unknown()),
  inputs: z.array(z.object({
    name: contractName, kind: z.literal("scene-package"), bytes: positive.max(FLEET_MAX_ARTIFACT_BYTES), sha256: fleetDigest,
  }).strict()).max(8),
  outputs: z.array(z.object({
    name: contractName, maxBytes: positive.max(FLEET_MAX_ARTIFACT_BYTES), mediaType: z.enum(["image/png", "image/x-exr", "audio/wav", "application/json"]),
  }).strict()).min(1).max(8),
  limits: z.object({ wallClockMs: positive, scratchBytes: positive, inputBytes: positive,
    /** Only a node whose kernel enforces the limits may run this. Any other refuses it. */
    enforced: z.literal(true).optional() }).strict(),
}).strict().superRefine((value, context) => {
  for (const key of ["inputs", "outputs"] as const)
    if (new Set(value[key].map(item => item.name)).size !== value[key].length)
      context.addIssue({ code: "custom", message: `Two ${key} share a name` });
});
export type FleetAssignment = z.infer<typeof fleetAssignmentSchema>;

export const fleetFailure = z.enum(["refused", "input", "timeout", "scratch", "memory", "processes", "cpu", "output", "recipe", "cancelled", "lease"]);
export type FleetFailure = z.infer<typeof fleetFailure>;
export const fleetProgressSchema = z.object({
  sequence: positive,
  checkpoint: z.enum(["accepted", "inputs-verified", "running", "outputs-written", "uploaded", "cancelled", "failed"]),
}).strict();
/** What a node may say about one attempt: fixed names and numbers. There is no field for text. */
export const fleetAttemptLogSchema = z.object({
  entries: z.array(z.object({
    atMs: z.number().int().nonnegative(),
    event: z.enum(["step", "retry", "stopped"]),
    step: fleetProgressSchema.shape.checkpoint.optional(),
    transfer: z.enum(["download", "upload"]).optional(),
    failure: fleetFailure.optional(),
  }).strict()).max(200),
  /** The most the recipe was seen to use. */
  peak: z.object({ memoryBytes: z.number().int().nonnegative(), processes: z.number().int().nonnegative(), cpuMs: z.number().int().nonnegative() }).strict().optional(),
}).strict();
export type FleetAttemptLog = z.infer<typeof fleetAttemptLogSchema>;
export const fleetResultSchema = z.object({
  status: z.enum(["succeeded", "failed", "cancelled"]),
  /** The kind of failure only: the reason text can quote recipe output, so it stays on the node. */
  failure: fleetFailure.optional(),
  outputs: z.array(z.object({ name: contractName, bytes: positive, sha256: fleetDigest }).strict()).max(8),
  /** What this attempt used, signed with the rest. An older node leaves it out. */
  usage: usageReportSchema.optional(),
}).strict();
export type FleetResult = z.infer<typeof fleetResultSchema>;
/** A result as a node sends it, with its receipt signature. */
export const fleetSignedResultSchema = fleetResultSchema.extend({ signature: z.string().max(128).optional() });

export async function sha256Hex(data: Uint8Array | string): Promise<string> {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : Uint8Array.from(data);
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), b => b.toString(16).padStart(2, "0")).join("");
}
/** One recipe version in one installed runtime. The node and the control plane compute the same value. */
export const fleetRecipeDigest = (recipe: { id: string; version: string }, runtimeSha256: string) =>
  sha256Hex(JSON.stringify([recipe.id, recipe.version, runtimeSha256]));

export const FLEET_ACTIONS = [
  "pool.pause", "pool.resume", "node.drain", "node.resume", "node.revoke",
  "job.cancel", "job.requeue", "release.approve", "release.withdraw", "key.revoke",
] as const;
export type FleetAction = (typeof FLEET_ACTIONS)[number];
export const fleetOperationSchema = z.object({
  /** Chosen by the caller. Repeating it repeats the answer, not the change. */
  operationId: fleetId,
  action: z.enum(FLEET_ACTIONS),
  /** A pool, node, job or signing key ID, or a release digest. */
  target: fleetId,
  reason: z.string().trim().min(3).max(300),
}).strict();
export type FleetOperation = z.infer<typeof fleetOperationSchema>;

const base64url = (bytes: number) => z.string().regex(new RegExp(`^[A-Za-z0-9_-]{${Math.ceil((bytes * 4) / 3)}}$`));
/** A node's Ed25519 public key for receipts, made on the node when it enrols. */
export const fleetReceiptKey = base64url(32);
export const fleetSignature = base64url(64);
export interface FleetReceipt {
  schema: "scenographist.fleet-receipt/v1";
  nodeId: string;
  jobId: string;
  attemptId: string;
  assignmentSha256: string;
  runtimeSha256: string;
  result: FleetResult;
}
/** The exact bytes a node signs. Fields are written in a fixed order. */
export function fleetReceiptText(r: FleetReceipt): string {
  const u = r.result.usage;
  return JSON.stringify([r.schema, r.nodeId, r.jobId, r.attemptId, r.assignmentSha256, r.runtimeSha256,
    r.result.status, r.result.failure ?? null, r.result.outputs.map(o => [o.name, o.bytes, o.sha256]),
    // Left out when absent, so a signature from an older node still verifies.
    ...(u ? [[u.model, u.modelVersion, u.startedMs, u.endedMs, u.meters.map(m => [m.unit, m.quantity])]] : [])]);
}
const fromBase64url = (text: string) => Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
/**
 * Whether the holder of this node key signed this result, success or failure.
 * It shows which enrolled node answered, not that the node ran honest software.
 */
export async function verifyFleetReceipt(receipt: FleetReceipt, publicKey: string, signature: string): Promise<boolean> {
  if (!fleetReceiptKey.safeParse(publicKey).success || !fleetSignature.safeParse(signature).success) return false;
  try {
    const key = await crypto.subtle.importKey("raw", fromBase64url(publicKey), { name: "Ed25519" }, false, ["verify"]);
    return await crypto.subtle.verify({ name: "Ed25519" }, key, fromBase64url(signature), new TextEncoder().encode(fleetReceiptText(receipt)));
  } catch { return false; }
}

export const FLEET_SWEEP_LIMIT = 50;
/** One line of a clean-up sweep's report (#449). The reasons are fixed, so provider text cannot reach the admin page. */
export const fleetSweepEventSchema = z.object({
  at: z.number().int().nonnegative(),
  action: z.enum(["destroyed", "protected", "failed", "refused", "blocked"]),
  resourceId: fleetId.optional(),
  kind: z.enum(["instance", "disk", "address", "snapshot"]).optional(),
  reason: z.enum(["no active lease or exemption", "provider resource changed", "provider request failed", "provider inventory unavailable",
    "lease inventory unavailable", "standing resource", "active lease or boot hold"]),
}).strict();
export type FleetSweepEvent = z.infer<typeof fleetSweepEventSchema>;
