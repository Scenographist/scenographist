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
import { grantAdmin, listGrants, revokeAdmin } from "../services/admin/grants";
import { buildOverview, findIncident } from "../services/admin/overview";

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
 * Text shaped like an email address: an "@" followed by a domain name. The
 * audit trail identifies people by user id only, so a reason that would put
 * an address into it is refused.
 */
export const ADDRESS_SHAPED = /@\s*[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+/;

const reason = z
  .string()
  .trim()
  .min(1, "A reason is required")
  .max(500, "The reason must be 500 characters or fewer")
  .refine((text) => !ADDRESS_SHAPED.test(text), {
    message: "The reason must not contain an email address; refer to people by user id",
  });
const grantSchema = z.object({ userId: z.string().min(1).max(100), reason }).strict();
const revokeSchema = z.object({ reason }).strict();

admin.get("/api/admin/overview", async (c) => c.json(await buildOverview(c.env)));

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

export default admin;
