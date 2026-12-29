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
import { z } from "zod";
import { canonicalJson, sha256Hex } from "../../shared/export/take-publication";
import type { Context } from "hono";
import type { AppEnv, Env } from "../env";
import { ApiError, capabilityRefused } from "../lib/errors";
import { evaluateCapabilities } from "./capabilities";
import { PRICE_LIST_VERSION, approvedCeiling } from "./pricing";
import { assertExecution } from "./executionPolicy";
import { cannotPay, isCannotPay, reserveWorkspaceCredits, settleWorkspaceCredits } from "./workspace-credits";

const MICRO = 1_000_000;
export const imageOperation = (operationId: string) => `image:${operationId}`;

/** What the designer agreed to. `operationId` is new per action and repeated on a retry. */
export const confirmationSchema = z
  .object({ credits: z.number().int().positive(), operationId: z.string().regex(/^[A-Za-z0-9_-]{16,100}$/) })
  .strict();

/** The first request is still running, or nobody knows how it ended. */
export const alreadySubmitted = (details: object = {}) =>
  new ApiError(409, "This request was already submitted. It was not run again. Its result is not known yet.", { ...details, reason: "already_submitted" });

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
 * without limit. A clear refusal by the model counts for nothing. If the Worker stops midway, the model call fails without an
 * answer, or nobody can tell whether the reply was saved, the credits stay reserved until an admin checks (admin/credits.ts):
 * an unresolved charge must not look settled or run again.
 */
export async function runConfirmedImage<T>(
  c: Context<AppEnv>,
  userId: string,
  request: unknown,
  confirm: z.infer<typeof confirmationSchema> | undefined,
  work: () => Promise<T>,
  usable: (result: T) => boolean,
  /** What this operation saved when it ran before, for a request sent again after a lost answer. */
  saved?: () => Promise<T | null>,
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
  if (!confirm) throw new ApiError(409, "Confirm the price first. Nothing was sent or charged.", { ...price, reason: "confirmation_required" });
  if (confirm.credits !== credits)
    throw new ApiError(409, "The price changed. Check it and confirm again. Nothing was sent or charged.", { ...price, reason: "price_changed" });

  const operation = imageOperation(confirm.operationId);
  const status = await reserveWorkspaceCredits(env.DB, userId, operation, {
    id: capability,
    version: `${credits}:${await sha256Hex(canonicalJson(request))}`,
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
  if (status === "conflict")
    throw new ApiError(409, "This confirmation was already used for a different request.", { ...price, reason: "operation_reused" });
  if (status !== "reserved") {
    const earlier = await saved?.();
    if (earlier) return earlier;
    throw status === "finalized"
      ? new ApiError(409, saved
        ? "The earlier request ended without a saved result. It was not run again. Send it once more to make a new one."
        : "This request was already submitted. It was not run again.", { ...price, reason: "already_finished" })
      : alreadySubmitted(price);
  }

  const settle = async (actual: number) => {
    if (c.get("imageCall") === "unknown") {
      console.error("The outcome of an image is unknown; the reservation is still held");
      return;
    }
    try {
      const settled = await settleWorkspaceCredits(env.DB, userId, operation, `${operation}:end`, actual, c.get("imageCall") === "answered" ? credits * MICRO : 0);
      // An admin settled it first (admin/credits.ts). Their record stands; say so, since it may be wrong now.
      if (settled !== "settled") console.error("Image credits were already settled by review; compare with the provider's records");
    } catch {
      console.error("Image credit settlement deferred; the reservation is still held");
    }
  };
  // Counted only for a request that will run, so sending the same press again costs nothing.
  // Nothing was sent yet: a refusal here, or a database that fails, gives the credits back.
  const used = await takeGeneration(env, account).catch((error: unknown) => error);
  if (used !== null) { await settle(0); throw used; }
  let result: T;
  try {
    result = await work();
  } catch (error) {
    await settle(0);
    throw error;
  }
  await settle(usable(result) ? credits * MICRO : 0);
  return result;
}
