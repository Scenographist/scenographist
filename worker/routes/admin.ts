/**
 * Super admin API (#126, #128). Every route here sits behind requireAuth and
 * requireSuperAdmin, mounted on /api/admin/* in worker/index.ts, so a route
 * added to this file is protected before it is written.
 *
 * Reads write no audit row; grants and revocations always do.
 */
import { Hono, type Context } from "hono";
import { z } from "zod";
import type { AppEnv } from "../env";
import { currentSessionId } from "../auth/session";
import { ApiError, badRequest, notFound } from "../lib/errors";
import { decodeCursor, listAudit } from "../services/admin/audit";
import { ACTOR_AUTHORIZED, actorBinds, actorRevoked, endUserAccess, grantAdmin, listGrants, revokeAdmin } from "../services/admin/grants";
import { alerting } from "../services/admin/alerts";
import { buildOverview, findIncident } from "../services/admin/overview";
import { NOTICE_AREA_MAX, NOTICE_BODY_MAX, NOTICE_SEVERITIES } from "../../shared/service-notice";
import { readSwitches, setSwitch, switchProblem } from "../services/switches";
import { isProviderId } from "../services/providers";
import { PLAN_IDS } from "../../shared/plans";
import { SWITCHES, SWITCH_REASON_MAX } from "../../shared/service-switch";
import { endNotice, listNotices, postNotice } from "../services/admin/notices";
import { findPrivateShape, privateShapeMessage } from "../../shared/admin";
import { accountPlanView, giveOverride, removeOverride } from "../services/admin/plans";
import { listDeletions } from "../services/account-deletion";
import { adjustCredits, HELD_OUTCOMES, listHeldCredits, settleHeldCredits, type HeldOutcome } from "../services/admin/credits";
import { reconcileCredits } from "../services/credit-ledger";
import { COMPARE_DAYS, comparable, compareWithStripe } from "../services/stripe-comparison";
import { MAX_WORLDS_PER_RUN, planWorldCopies, runWorldCopies } from "../services/worldAssetCopy";
import { conditionalAuditStatement, writeAudit } from "../services/admin/audit";
import { recoverySection } from "../services/recovery/consistency";

const admin = new Hono<AppEnv>();

/**
 * The acting admin: user id plus the Google subject this session was
 * authenticated as and the session itself, so each mutation can recheck all of
 * it inside its own statement (requireSuperAdmin has already required it).
 */
const actorOf = async (c: Context<AppEnv>) => ({
  userId: c.get("userId"),
  googleSub: c.get("sessionAuth")?.subject ?? "",
  sessionId: await currentSessionId(c),
  correlationId: c.get("correlationId"),
});

/**
 * A grant or revoke reason is free text written into the append-only trail,
 * so it is refused (400, nothing written) when it carries a private shape:
 * an email address, a storage key or id-bearing file path, a token, session
 * value or secret, or a URL with a query string. One detector, shared with the
 * readback redaction and the console: shared/admin.ts.
 */
const reason = z
  .string()
  .trim()
  .min(1, "A reason is required")
  .max(500, "The reason must be 500 characters or fewer")
  .superRefine((text, ctx) => {
    const shape = findPrivateShape(text);
    if (shape) ctx.addIssue({ code: "custom", message: privateShapeMessage(shape) });
  });
const grantSchema = z.object({ userId: z.string().min(1).max(100), reason }).strict();
const settleSchema = z
  .object({
    userId: z.string().min(1).max(100),
    jobId: z.string().min(1).max(256),
    outcome: z.enum(Object.keys(HELD_OUTCOMES) as [HeldOutcome, ...HeldOutcome[]]),
    evidence: reason,
  })
  .strict();
const adjustSchema = z
  .object({
    userId: z.string().min(1).max(100),
    credits: z.number().int().refine((n) => n !== 0 && Math.abs(n) <= 1_000_000, "Give a whole number of credits other than zero"),
    operationId: z.string().regex(/^[A-Za-z0-9_-]{16,100}$/, "An operation id is required"),
    reason,
  })
  .strict();
const overrideSchema = z
  .object({
    plan: z.string().max(50).optional(),
    entitlement: z.string().max(100).optional(),
    value: z.union([z.number(), z.literal("unlimited"), z.array(z.string().max(50)).max(50)]).optional(),
    days: z.number().int().min(1).max(3650),
    reason,
  })
  .strict();
const revokeSchema = z.object({ reason }).strict();

admin.get("/api/admin/overview", async (c) => c.json({ ...(await buildOverview(c.env)), alerting: alerting(c.env) }));

/** #131 read-only recovery report, on demand (docs/recovery-drills.md). */
admin.get("/api/admin/recovery", async (c) => c.json(await recoverySection(c.env)));

admin.get("/api/admin/incidents/:correlationId", async (c) => {
  const incident = await findIncident(c.env, c.req.param("correlationId"));
  if (!incident) throw notFound("No sampled request with this correlation id");
  return c.json(incident);
});

/** An ISO timestamp filter, or a 400 naming the parameter. */
function timeFilter(value: string | undefined, name: string) {
  if (!value) return undefined;
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) throw badRequest(`${name} must be an ISO date or timestamp`);
  return new Date(ms).toISOString();
}

/** Where a page starts, or a 400. */
function cursorOf(raw: string | undefined) {
  if (!raw) return undefined;
  const cursor = decodeCursor(raw);
  if (!cursor) throw badRequest("Invalid cursor");
  return cursor;
}

admin.get("/api/admin/audit", async (c) => {
  return c.json(
    await listAudit(c.env, {
      actor: c.req.query("actor") || undefined,
      action: c.req.query("action") || undefined,
      from: timeFilter(c.req.query("from"), "from"),
      to: timeFilter(c.req.query("to"), "to"),
      cursor: cursorOf(c.req.query("cursor")),
    }),
  );
});

admin.get("/api/admin/grants", async (c) => c.json({ grants: await listGrants(c.env) }));

admin.post("/api/admin/grants", async (c) => {
  const parsed = grantSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) throw badRequest(parsed.error.issues[0]?.message ?? "Invalid request");
  const grant = await grantAdmin(
    c.env,
    await actorOf(c),
    parsed.data.userId,
    parsed.data.reason,
  );
  return c.json({ grant }, 201);
});

admin.post("/api/admin/grants/:userId/revoke", async (c) => {
  const parsed = revokeSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) throw badRequest(parsed.error.issues[0]?.message ?? "Invalid request");
  const grant = await revokeAdmin(
    c.env,
    await actorOf(c),
    c.req.param("userId"),
    parsed.data.reason,
  );
  return c.json({ grant });
});

/** Accounts waiting to be deleted, and those whose deletion is stuck (#1116). */
admin.get("/api/admin/account-deletions", async (c) => c.json(await listDeletions(c.env)));

/** Credits an unfinished request left reserved (#547): see services/admin/credits.ts. */
admin.get("/api/admin/credits/held", async (c) => c.json(await listHeldCredits(c.env, cursorOf(c.req.query("cursor")))));

admin.post("/api/admin/credits/settle", async (c) => {
  const parsed = settleSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) throw badRequest(parsed.error.issues[0]?.message ?? "Invalid request");
  return c.json({ settled: await settleHeldCredits(c.env, await actorOf(c), parsed.data) });
});

/** Add credits, or take unused ones back (#1078). Refused until the owner approves a limit. */
admin.post("/api/admin/credits/adjust", async (c) => {
  const parsed = adjustSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) throw badRequest(parsed.error.issues[0]?.message ?? "Invalid request");
  return c.json({ adjusted: await adjustCredits(c.env, await actorOf(c), parsed.data) });
});

/** Differences between the ledger, the balances, the reservations and the jobs (#1199). Changes nothing. */
admin.get("/api/admin/credits/reconciliation", async (c) => c.json(await reconcileCredits(c.env.DB)));

/** The same for payments, refunds and disputes in Stripe: `?days=1` to 29. Reads only. */
admin.get("/api/admin/credits/stripe-comparison", async (c) => {
  const days = Number(c.req.query("days") ?? 2);
  if (!Number.isInteger(days) || days < 1 || days > COMPARE_DAYS) throw badRequest(`Give a number of days from 1 to ${COMPARE_DAYS}`);
  if (!comparable(c.env.STRIPE_SECRET_KEY))
    throw new ApiError(503, "There is nothing to compare: credits are not granted for payments here, or Stripe is not set up.", { reason: "not_configured" });
  return c.json(await compareWithStripe(c.env.DB, c.env.STRIPE_SECRET_KEY, days));
});

/** One account's plan, limits and use, and what an operator gave it (#1280). */
admin.get("/api/admin/users/:userId/plan", async (c) => c.json(await accountPlanView(c.env, c.req.param("userId"))));

/** Give a plan or one value for a limited time. Refused until the owner approves a rule (#1314). */
admin.post("/api/admin/users/:userId/plan-overrides", async (c) => {
  const parsed = overrideSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) throw badRequest(parsed.error.issues[0]?.message ?? "Invalid request");
  return c.json({ override: await giveOverride(c.env, await actorOf(c), { userId: c.req.param("userId"), ...parsed.data }) }, 201);
});

admin.post("/api/admin/users/:userId/plan-overrides/:overrideId/remove", async (c) => {
  const parsed = revokeSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) throw badRequest(parsed.error.issues[0]?.message ?? "Invalid request");
  return c.json({ removed: await removeOverride(c.env, await actorOf(c), { userId: c.req.param("userId"), overrideId: c.req.param("overrideId"), reason: parsed.data.reason }) });
});

/** Offboarding (#580): ends sign-ins and connected apps, not the account. */
admin.post("/api/admin/users/:userId/end-access", async (c) => {
  const parsed = revokeSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) throw badRequest(parsed.error.issues[0]?.message ?? "Invalid request");
  return c.json({ ended: await endUserAccess(c.env, await actorOf(c), c.req.param("userId"), parsed.data.reason) });
});

/** #1111: which worlds still sit with the provider. A dry run: reads only. */
admin.get("/api/admin/world-copies", async (c) => c.json(await planWorldCopies(c.env)));

const copySchema = z
  .object({ digest: z.string().regex(/^[0-9a-f]{64}$/), worlds: z.number().int().min(1).max(MAX_WORLDS_PER_RUN).default(1), reason })
  .strict();
/** Copies the next worlds of the plan just read. Recorded before anything is fetched. */
admin.post("/api/admin/world-copies", async (c) => {
  const parsed = copySchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) throw badRequest(parsed.error.issues[0]?.message ?? "Invalid request");
  const { digest, worlds, reason: why } = parsed.data;
  const actor = await actorOf(c);
  const entry = { actorUserId: actor.userId, action: "world.copy" as const, target: `plan ${digest.slice(0, 12)}`, reason: why, correlationId: actor.correlationId };
  let begun = false;
  try {
    return c.json(await runWorldCopies(c.env, { digest, worlds }, async () => {
      // The row is written only while the admin still has their session and grant.
      const row = await conditionalAuditStatement(c.env.DB, { ...entry, outcome: "success" }, ACTOR_AUTHORIZED, actorBinds(actor)).run();
      if (!row.meta.changes) throw actorRevoked();
      begun = true;
    }));
  } catch (error) {
    if (!begun) await writeAudit(c.env, { ...entry, outcome: "refused" });
    throw error;
  }
});

/** Notices are public, so their text is refused when it carries a private shape. */
const noticeText = (label: string, max: number) =>
  z
    .string()
    .trim()
    .min(1, `${label} is required`)
    .max(max, `${label} must be ${max} characters or fewer`)
    .superRefine((text, ctx) => {
      const shape = findPrivateShape(text);
      if (shape) ctx.addIssue({ code: "custom", message: privateShapeMessage(shape) });
    });
const instant = (label: string) =>
  z.string().datetime({ offset: true, message: `${label} must be an ISO timestamp` }).transform((t) => new Date(t).toISOString());
const noticeSchema = z
  .object({
    severity: z.enum(NOTICE_SEVERITIES),
    area: noticeText("The area", NOTICE_AREA_MAX),
    body: noticeText("The text", NOTICE_BODY_MAX),
    startsAt: instant("The start").optional(),
    endsAt: instant("The end").nullish(),
  })
  .strict();

admin.get("/api/admin/notices", async (c) => c.json({ notices: await listNotices(c.env) }));

admin.post("/api/admin/notices", async (c) => {
  const parsed = noticeSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) throw badRequest(parsed.error.issues[0]?.message ?? "Invalid request");
  const nowIso = new Date().toISOString();
  const { startsAt = nowIso, endsAt = null, ...text } = parsed.data;
  if (endsAt && (endsAt <= startsAt || endsAt <= nowIso)) throw badRequest("The end must be after the start and in the future");
  return c.json({ notice: await postNotice(c.env, await actorOf(c), { ...text, startsAt, endsAt }) }, 201);
});

admin.post("/api/admin/notices/:id/end", async (c) =>
  c.json({ notice: await endNotice(c.env, await actorOf(c), c.req.param("id")) }));

const switchSchema = z
  .object({
    name: z.string().refine((n) => Object.hasOwn(SWITCHES, n) || (n.startsWith("generation.") && isProviderId(n.slice(11))), "Unknown switch"),
    scope: z.string().refine((s) => s === "all" || PLAN_IDS.some((p) => s === `plan:${p}`) || /^account:[A-Za-z0-9_-]{1,64}$/.test(s), "Choose everyone, a plan or an account id"),
    /** null removes the switch, so the next wider one applies. */
    paused: z.boolean().nullable(),
    reason: noticeText("The reason", SWITCH_REASON_MAX).nullish(),
  })
  .strict();

admin.get("/api/admin/switches", async (c) => c.json({ switches: await readSwitches(c.env) }));

admin.post("/api/admin/switches", async (c) => {
  const parsed = switchSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) throw badRequest(parsed.error.issues[0]?.message ?? "Invalid request");
  const { name, scope, paused, reason = null } = parsed.data;
  const problem = switchProblem(name, scope);
  if (problem) throw badRequest(problem);
  if (scope.startsWith("account:") && paused !== null &&
    !(await c.env.DB.prepare("SELECT 1 FROM users WHERE id = ?").bind(scope.slice(8)).first())) throw notFound("No account has this id");
  return c.json({ switches: await setSwitch(c.env, await actorOf(c), { name, scope, paused, reason }) });
});

export default admin;
