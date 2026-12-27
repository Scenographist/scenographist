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
import { badRequest, notFound } from "../lib/errors";
import { decodeCursor, listAudit } from "../services/admin/audit";
import { endUserAccess, grantAdmin, listGrants, revokeAdmin } from "../services/admin/grants";
import { alerting } from "../services/admin/alerts";
import { buildOverview, findIncident } from "../services/admin/overview";
import { NOTICE_AREA_MAX, NOTICE_BODY_MAX, NOTICE_SEVERITIES } from "../../shared/service-notice";
import { readSwitches, setSwitch, switchProblem } from "../services/switches";
import { isProviderId } from "../services/providers";
import { SWITCHES, SWITCH_PLANS, SWITCH_REASON_MAX } from "../../shared/service-switch";
import { endNotice, listNotices, postNotice } from "../services/admin/notices";
import { findPrivateShape, privateShapeMessage } from "../../shared/admin";
import { recoverySection } from "../services/recovery/consistency";

const admin = new Hono<AppEnv>();

/**
 * The acting admin: user id plus the Google subject this session was
 * authenticated as, so each mutation can recheck the actor's grant inside
 * its own statement (requireSuperAdmin has already required both).
 */
const actorOf = (c: Context<AppEnv>) => ({
  userId: c.get("userId"),
  googleSub: c.get("sessionAuth")?.subject ?? "",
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

admin.get("/api/admin/audit", async (c) => {
  const raw = c.req.query("cursor");
  const cursor = raw ? decodeCursor(raw) : undefined;
  if (raw && !cursor) throw badRequest("Invalid cursor");
  return c.json(
    await listAudit(c.env, {
      actor: c.req.query("actor") || undefined,
      action: c.req.query("action") || undefined,
      from: timeFilter(c.req.query("from"), "from"),
      to: timeFilter(c.req.query("to"), "to"),
      cursor: cursor ?? undefined,
    }),
  );
});

admin.get("/api/admin/grants", async (c) => c.json({ grants: await listGrants(c.env) }));

admin.post("/api/admin/grants", async (c) => {
  const parsed = grantSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) throw badRequest(parsed.error.issues[0]?.message ?? "Invalid request");
  const grant = await grantAdmin(
    c.env,
    actorOf(c),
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
    actorOf(c),
    c.req.param("userId"),
    parsed.data.reason,
  );
  return c.json({ grant });
});

/** Offboarding (#580): ends sign-ins and connected apps, not the account. */
admin.post("/api/admin/users/:userId/end-access", async (c) => {
  const parsed = revokeSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) throw badRequest(parsed.error.issues[0]?.message ?? "Invalid request");
  return c.json({ ended: await endUserAccess(c.env, actorOf(c), c.req.param("userId"), parsed.data.reason) });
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
  return c.json({ notice: await postNotice(c.env, actorOf(c), { ...text, startsAt, endsAt }) }, 201);
});

admin.post("/api/admin/notices/:id/end", async (c) =>
  c.json({ notice: await endNotice(c.env, actorOf(c), c.req.param("id")) }));

const switchSchema = z
  .object({
    name: z.string().refine((n) => Object.hasOwn(SWITCHES, n) || (n.startsWith("generation.") && isProviderId(n.slice(11))), "Unknown switch"),
    scope: z.string().refine((s) => s === "all" || SWITCH_PLANS.some((p) => s === `plan:${p}`) || /^account:[A-Za-z0-9_-]{1,64}$/.test(s), "Choose everyone, a plan or an account id"),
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
  return c.json({ switches: await setSwitch(c.env, actorOf(c), { name, scope, paused, reason }) });
});

export default admin;
