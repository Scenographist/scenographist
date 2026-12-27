/**
 * Permission to run one chargeable image (#838, #360).
 *
 * The composer shows a price and asks first, but a direct request never sees
 * the composer. So the routes decide here, before anything is written or sent:
 * - the capability inventory says the image is available, which needs an
 *   approved row in pricing.ts. There is none today, so every request stops here;
 * - the request names that price and one operation id;
 * - the credits are reserved against the account's funded balance, and stay
 *   within the approved spend ceilings (#547). There is no approved ceiling today.
 *
 * The reservation is also the replay record: the same operation id never
 * runs twice, and reusing it for a different request is refused.
 */
import { accountCeiling, requireEntitlement, takeGeneration } from "./entitlements";
import { canonicalJson, sha256Hex } from "../../shared/export/take-publication";
import { confirmationSchema, type Confirmation } from "../../shared/confirmation";
import type { Context } from "hono";
import type { AIOutput } from "../../shared/schema";
import type { AppEnv, Env } from "../env";
import { ApiError, capabilityRefused } from "../lib/errors";
import { now } from "../lib/ids";
import { evaluateCapabilities } from "./capabilities";
import { PRICE_LIST_VERSION, approvedCeiling } from "./pricing";
import { assertExecution } from "./executionPolicy";
import { cannotPay, isCannotPay, reserveWorkspaceCredits, settleWorkspaceCredits } from "./workspace-credits";

const MICRO = 1_000_000;

export { confirmationSchema };

/** One id for the reservation and the Queue row. Unique across accounts, although the browser chose its part. */
export const imageJobId = async (userId: string, operationId: string) =>
  `image-${(await sha256Hex(canonicalJson([userId, operationId]))).slice(0, 40)}`;

/** The stored files behind an image result. */
export const imageKeys = (outputs: AIOutput | AIOutput[] | undefined) =>
  (Array.isArray(outputs) ? outputs : outputs ? [outputs] : []).map((o) => o.url.replace(/^\/api\/assets\//, ""));

/** What Queue shows about an image. Written when it has ended: nothing polls, retries or cancels it. */
export interface ImageRecord { prompt: string; projectId: string | null }

async function recordImage(env: Env, userId: string, id: string, image: ImageRecord, credits: number, startedAt: string,
  end: { asked: boolean; known: boolean; outputs: string[] }) {
  const at = now(), done = end.outputs.length > 0;
  try {
    await env.DB.prepare(
      `INSERT INTO generation_jobs (id, user_id, project_id, kind, mode, status, prompt, provider, cost_credits, r2_key, output_keys,
         error, status_reason, created_at, started_at, finished_at, updated_at)
       VALUES (?, ?, ?, 'image', 'Image', ?, ?, 'workersai', ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING`,
    ).bind(id, userId, image.projectId, done ? "succeeded" : "failed", image.prompt.slice(0, 2000), credits, end.outputs[0] ?? null,
      JSON.stringify(end.outputs), done ? null : end.known ? "No image was made" : "The image service did not answer",
      end.known ? null : "provider-outcome-unknown", startedAt, end.asked ? startedAt : null, at, at).run();
  } catch {
    // The image and its credits are already decided; only its line in Queue is missing.
    console.error(`Image ${id} is not listed in Queue`);
  }
}

/** Refuse with the inventory's own reason, so the route and /api/capabilities cannot disagree. */
export function requireCapability(env: Env, id: string, provider: string) {
  assertExecution(env, provider, id);
  const found = evaluateCapabilities(env).capabilities.find((c) => c.id === id);
  if (found?.state !== "available")
    throw capabilityRefused(`${found?.message ?? "This is not offered yet."} Nothing was sent or charged.`, id, found?.reason ?? "not_offered");
  return found;
}

/**
 * Run `work` once under a confirmed, reserved price. No usable output charges
 * nothing, but once the model answered, the price still counts towards the
 * spend ceiling: otherwise failing the save on purpose would make images
 * without limit. If the Worker stops midway, or the model call fails without an
 * answer, the credits stay reserved until an admin checks (admin/credits.ts):
 * an unresolved charge must not look settled or run again.
 */
export async function runConfirmedImage<T>(
  c: Context<AppEnv>,
  userId: string,
  request: unknown,
  confirm: Confirmation | undefined,
  image: ImageRecord,
  work: () => Promise<T>,
  /** The stored files; none means there is no usable image. */
  outputs: (result: T) => string[],
): Promise<T> {
  const env = c.env;
  const capability = "generation.image";
  const { credits } = requireCapability(env, capability, "workersai");
  // An available capability without a price would be a mistake here; never run it.
  if (!credits) throw capabilityRefused("This has no approved price. Nothing was sent or charged.", capability, "price_missing");
  const ceiling = approvedCeiling();
  if (!ceiling) throw capabilityRefused("This has no approved spend limit. Nothing was sent or charged.", capability, "ceiling_missing");
  const account = await requireEntitlement(env, userId, "generation.kinds", "image");
  const price = { capability, credits };
  const repeated = (reason: "operation_reused" | "already_finished" | "already_submitted") => new ApiError(409,
    reason === "operation_reused" ? "This confirmation was already used for a different request." : "This request was already submitted. It was not run again.", { ...price, reason });
  if (!confirm) throw new ApiError(409, "Confirm the price first. Nothing was sent or charged.", { ...price, reason: "confirmation_required" });
  const operation = await imageJobId(userId, confirm.operationId), digest = await sha256Hex(canonicalJson(request));
  // A press made before is found first: its price may have changed since, and it must not be paid twice.
  const earlier = await env.DB.prepare("SELECT quote_version AS version, settled_microcredits AS settled FROM workspace_credit_reservations WHERE user_id = ? AND job_id = ?")
    .bind(userId, operation).first<{ version: string; settled: number | null }>();
  if (earlier) throw repeated(earlier.version.endsWith(`:${digest}`) ? (earlier.settled === null ? "already_submitted" : "already_finished") : "operation_reused");
  if (confirm.credits !== credits)
    throw new ApiError(409, "The price changed. Check it and confirm again. Nothing was sent or charged.", { ...price, reason: "price_changed" });

  const startedAt = now();
  const status = await reserveWorkspaceCredits(env.DB, userId, operation, {
    id: capability,
    version: `${credits}:${digest}`,
    capMicrocredits: credits * MICRO,
    rateVersion: PRICE_LIST_VERSION,
  }, {
    accountMicrocredits: await accountCeiling(env, userId, ceiling.accountCredits) * MICRO,
    totalMicrocredits: ceiling.totalCredits * MICRO,
    since: Math.floor(Date.now() / 1000) - ceiling.days * 86_400,
  });
  if (status === "ceiling")
    throw new ApiError(429, "The spending limit for this period is reached. Nothing was sent or charged.", { ...price, reason: "spend_ceiling" });
  if (isCannotPay(status))
    throw new ApiError(402, `${cannotPay(status)} Nothing was sent or charged.`, { ...price, reason: status });
  if (status === "conflict") throw repeated("operation_reused");
  if (status !== "reserved") throw repeated(status === "finalized" ? "already_finished" : "already_submitted");

  const settle = async (actual: number) => {
    if (c.get("imageCall") === "unknown") {
      console.error("The image service did not answer; the reservation is still held");
      return;
    }
    try {
      const settled = await settleWorkspaceCredits(env.DB, userId, operation, `${operation}:end`, actual, c.get("imageCall") ? credits * MICRO : 0);
      // An admin settled it first (admin/credits.ts). Their record stands; say so, since it may be wrong now.
      if (settled !== "settled") console.error("Image credits were already settled by review; compare with the provider's records");
    } catch {
      console.error("Image credit settlement deferred; the reservation is still held");
    }
  };
  const record = (files: string[]) => recordImage(env, userId, operation, image, credits, startedAt,
    { asked: !!c.get("imageCall"), known: c.get("imageCall") !== "unknown", outputs: files });
  // Counted only for a request that will run, so sending the same press again costs nothing.
  // Nothing was sent yet: a refusal here, or a database that fails, gives the credits back.
  const used = await takeGeneration(env, account).catch((error: unknown) => error);
  if (used !== null) { await settle(0); throw used; }
  let result: T;
  try {
    result = await work();
  } catch (error) {
    await settle(0);
    await record([]);
    throw error;
  }
  const files = outputs(result);
  await settle(files.length ? credits * MICRO : 0);
  await record(files);
  return result;
}
