import { API_BUILD_HEADER } from "../shared/release";
import "../shared/registrations";
import { createBreakdownRoutes } from "./routes/breakdown";
import { schemaState } from "./services/schema-version";
import type { BreakdownModel } from "./services/breakdown";
import sceneRoutes from "./routes/scenes";
import deletedRoutes from "./routes/deleted";
import { sweepDeleted } from "./services/deletions";
import { capabilityInventory, publicInventory } from "./services/capabilities";
import dashboardRoutes from "./routes/dashboard";
import notificationRoutes from "./routes/notifications";
import { createJobRoutes, type JobServices } from "./routes/jobs";
import { planRetries, retryJob } from "./services/jobs";
import { priceFor, startsFromPicture } from "./services/pricing";
import { Hono } from "hono";
import { secureHeaders } from "hono/secure-headers";
import type { AppEnv } from "./env";
import { onError, unauthorized } from "./lib/errors";
import { cronFailure } from "./lib/error-log";
import { requireAuth } from "./middleware/auth";
import { requireShownAccount } from "./lib/shown-account";
import { rateLimit, exemptFromDefaultLimit } from "./middleware/rateLimit";
import reviewRoutes from "./routes/review";
import exportRoutes from "./routes/exports";
import packageDownloadRoutes from "./routes/packageDownloads";
import exportReadinessRoutes from "./routes/export-readiness";
import exportReceiptRoutes from "./routes/export-receipts";
import deliveryRoutes from "./routes/deliveries";
import packageLinkRoutes from "./routes/package-links";
import exportValidationRoutes from "./routes/export-validation";
import exportLifetimeRoutes from "./routes/export-lifetime";
import tokenRoutes from "./routes/tokens";
import { createConnectionRoutes, type SpeckleClientFor } from "./routes/connections";
import { sweepPreviews } from "./services/speckle-store";
import { speckleClient } from "./services/speckle-client";
import mcpRoutes from "./routes/mcp";
import oauthRoutes from "./routes/oauth";
import cadPartRoutes from "./routes/cad-parts";
import buildSheetRoutes from "./routes/buildsheet";
import imageLayoutRoutes from "./routes/imageLayout";
import materialRoutes from "./routes/materials";
import authRoutes from "./routes/auth";
import accountRoutes from "./routes/account";
import accountDeletionRoutes from "./routes/account-deletion";
import { sweepAccountDeletions } from "./services/account-deletion";
import pricingRoutes from "./routes/pricing";
import adminRoutes from "./routes/admin";
import fleetRoutes from "./routes/fleet";
import { requestSize } from "./middleware/bodyLimit";
import { requireSameOriginJson, requireSuperAdmin } from "./middleware/admin";
import { telemetry, pruneTelemetry } from "./middleware/telemetry";
import { recoverExports } from "./services/export/dispatch";
import { indexPending } from "./services/export/receipt-index";
import { sweepExpiredPackages } from "./services/export/lifetime";
import { sendAlerts } from "./services/admin/alerts";
import { sweepCredits } from "./services/credit-ledger";
import { sweepStripeComparison } from "./services/stripe-comparison";
import { pruneSignInFailures } from "./services/sign-in-guard";
import { sweepJobCredits } from "./services/job-credits";
import { sweepQuarantine } from "./services/quarantine-sweep";
import { sweepUnusedAssets } from "./services/unused-assets";
import { sweepProjectFileIndex } from "./services/project-file-index";
import { sweepRevocations } from "./services/withdrawals";
import projectRoutes from "./routes/projects";
import projectEstimateRoutes from "./routes/project-estimates";
import evidenceRoutes from "./routes/evidence";
import messageRoutes from "./routes/messages";
import sessionRoutes from "./routes/sessions";
import taskRoutes from "./routes/tasks";
import assetRoutes from "./routes/assets";
import soundRoutes from "./routes/sounds";
import briefDraftRoutes from "./routes/briefDrafts";
import accountSessionRoutes from "./routes/account-sessions";
import billingRoutes from "./routes/billing";
import generationRoutes from "./routes/generation";
import dressRoutes from "./routes/dress";
import takeRoutes from "./routes/takes";
import sceneFromTakeRoutes from "./routes/scene-from-take";
import publicationRoutes from "./routes/publications";
import { createCommandRoutes } from "./routes/commands";
import live from "./routes/live";
import requests from "./routes/requests";
import plans from "./routes/plans";
import worldRoutes from "./routes/worlds";
import { createPartRoutes } from "./routes/parts";
import hostFileRoutes from "./routes/hostFiles";
import clientErrorRoutes from "./routes/clientErrors";
import type { CommandModel } from "./services/sceneCommands";
import { handleQueueBatch, type QueueBody } from "./queue";
import { handleDeadLetters, isDeadLetterQueue } from "./services/dead-letters";
import type { Env } from "./env";
import { apiRelease, servingApiBuild } from "./lib/release";
import { currentNotices } from "./services/admin/notices";
import { watched } from "./services/schedule";
import { pauseGate, pausedBy, personOf, readOnlyNotice, readSwitches, withPauses } from "./services/switches";
import { getSession } from "./auth/session";
import { READINESS_HEADER, checkReadiness, readinessSecret, secretMatches } from "./services/readiness";

/** Pictures, video and PDFs still open in a tab; scripts, forms and frames do not work. */
const API_POLICY = "script-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/**
 * jobServices: retry and estimate for the render queue.
 * commandModel: the command-rail planner; tests inject a canned model.
 * speckle: the reader for one Speckle connection; tests inject a fake.
 */
export function createApp(
  breakdownModel?: BreakdownModel,
  jobServices: JobServices = {},
  commandModel?: CommandModel,
  speckle: SpeckleClientFor = speckleClient,
) {
  const app = new Hono<AppEnv>();

  /**
   * Security headers on every response of the Worker. Hono's built-in covers
   * what the old Express middleware set by hand (nosniff, frame-deny, referrer
   * policy). The app's pages are static files that never get here: theirs are
   * in client/public/_headers (#1266).
   */
  app.use("*", async (c, next) => {
    await next();
    // Nothing the API returns, uploaded files included, may run as a page of this
    // origin. The OAuth consent page sets its own policy and keeps it.
    if (c.res.status !== 101 && !c.res.headers.has("Content-Security-Policy"))
      c.header("Content-Security-Policy", API_POLICY);
  });

  app.use("*", async (c, next) => {
    // A DO 101 has immutable headers; security headers apply to HTTP, not upgrades.
    if (
      /^\/api\/(feed|(scenes|review)\/[^/]+\/live)$/.test(c.req.path) &&
      c.req.header("Upgrade")?.toLowerCase() === "websocket"
    )
      return next();
    await secureHeaders({
      xFrameOptions: "DENY",
      xContentTypeOptions: "nosniff",
      referrerPolicy: "strict-origin-when-cross-origin",
      permissionsPolicy: { geolocation: [], microphone: [], camera: [] },
    })(c, next);
    // API responses carry customer data, review links and handoff files:
    // search engines must not list them or follow links found in them.
    if (c.req.path.startsWith("/api/")) c.res.headers.set("X-Robots-Tag", "noindex, nofollow");
  });

  /**
   * Correlation id and request rollups (#127). First on /api/* so it sees
   * every outcome, including the 401s and 429s of the gates below.
   */
  app.use("/api/*", telemetry);

  /**
   * Auth gate across the whole API surface, ahead of every route.
   *
   * This is deliberately deny-by-default: routes that should be reachable
   * anonymously are named in PUBLIC_PATHS, so adding a new endpoint gets it
   * protected automatically. The Express build inverted this — routes were open
   * unless someone remembered to add a check, and nobody ever did.
   */
  app.use("/api/*", requireAuth);
  app.use("/api/*", requestSize);
  app.use("/api/*", requireShownAccount);

  /**
   * Super admin gate (#126) for the whole /api/admin prefix, so an admin
   * route is refused by default. None of the authenticator prefixes or public
   * paths in middleware/auth.ts overlaps /api/admin, so only a session cookie
   * can get this far. State-changing admin requests must also come from this
   * origin with a JSON body (CSRF guard), checked first.
   */
  app.use("/api/admin/*", requireSameOriginJson);
  app.use("/api/admin/*", requireSuperAdmin);

  /**
   * Baseline throttle; auth and generation routes add their own tighter limits.
   * Review links and MCP apply their own limiters and never spend this budget.
   */
  const defaultLimit = rateLimit("RL_DEFAULT");
  app.use("/api/*", (c, next) =>
    exemptFromDefaultLimit(c.req.path) ? next() : defaultLimit(c, next),
  );

  // #1329: what an operator paused, and read-only mode. After the sign-in and request limits.
  app.use("/api/*", pauseGate);

  app.use("/api/*", (c, next) => {
    if (["/api/release", "/api/health", "/api/capabilities"].includes(c.req.path)) {
      const stamp = servingApiBuild(c.env);
      if (stamp) c.header(API_BUILD_HEADER, stamp);
    }
    return next();
  });
  app.get("/api/release", c => { c.header("Cache-Control","no-store"); return c.json(apiRelease(c.env)); });
  app.get("/api/health", async (c) => {
    c.header("Cache-Control", "no-store");
    return c.json({
      status: "ok",
      environment: c.env.ENVIRONMENT,
      schema: await schemaState(c.env.DB),
      timestamp: new Date().toISOString(),
    });
  });

  /**
   * Deep readiness (PRD8): asks the database, storage and queue, where
   * /api/health above only says the Worker answers. For an operator's probe,
   * not the public: without READINESS_SECRET set it does not exist (404), and
   * with it set the caller must send the same value in X-Readiness-Secret.
   */
  app.get("/api/ready", async (c) => {
    c.header("Cache-Control", "no-store");
    const secret = readinessSecret(c.env);
    if (!secret) return c.json({ error: "Not found" }, 404);
    if (!(await secretMatches(c.req.header(READINESS_HEADER), secret))) throw unauthorized();
    const report = await checkReadiness(c.env);
    return c.json(
      { ...report, environment: c.env.ENVIRONMENT, timestamp: new Date().toISOString() },
      report.status === "ok" ? 200 : 503,
    );
  });

  // #132: what this environment can do, for anyone (no setting names or values).
  app.get("/api/capabilities", async (c) => {
    const [inventory, switches] = await Promise.all([capabilityInventory(c.env), readSwitches(c.env)]);
    // A pause can differ by plan or account, so then the answer is this person's own.
    const personal = switches.some((s) => s.scope !== "all");
    c.header("Cache-Control", personal ? "private, no-store" : "public, max-age=30");
    const user = personal ? (await getSession(c))?.user : undefined;
    return c.json(publicInventory(withPauses(inventory, switches, user && await personOf(c.env, switches, user.id))));
  });

  // #1323: what an operator tells customers about an incident; anyone may read it.
  // Counted apart: signed-in people are counted by network address here, so an
  // office with many open tabs would otherwise spend what its sign-ins need.
  app.use("/api/notices/*", rateLimit("RL_DEFAULT", "notices"));
  app.get("/api/notices", async (c) => {
    c.header("Cache-Control", "public, max-age=15");
    const [notices, switches] = await Promise.all([currentNotices(c.env), readSwitches(c.env)]);
    return c.json({ notices: [...readOnlyNotice(switches), ...notices] });
  });

  // First: it answers DELETE for projects and scenes, and hides what is deleted.
  app.route("/", deletedRoutes);
  app.route("/", createBreakdownRoutes(breakdownModel));
  app.route("/", sceneRoutes);
  app.route("/", createPartRoutes());
  app.route("/", dashboardRoutes);
  app.route("/", notificationRoutes);
  app.route("/", createJobRoutes(jobServices));
  app.route("/", accountRoutes);
  app.route("/", accountDeletionRoutes);
  app.route("/", pricingRoutes);
  app.route("/", authRoutes);
  app.route("/", accountSessionRoutes);
  app.route("/", adminRoutes);
  app.route("/", fleetRoutes);
  app.route("/", projectRoutes);
  app.route("/", projectEstimateRoutes);
  app.route("/", messageRoutes);
  app.route("/", evidenceRoutes);
  app.route("/", sessionRoutes);
  app.route("/", taskRoutes);
  app.route("/", assetRoutes);
  app.route("/", soundRoutes);
  app.route("/", briefDraftRoutes);
  app.route("/", billingRoutes);
  app.route("/", generationRoutes);
  app.route("/", reviewRoutes);
  app.route("/", exportRoutes);
  app.route("/", packageDownloadRoutes);
  app.route("/", exportReadinessRoutes);
  app.route("/", exportReceiptRoutes);
  app.route("/", exportLifetimeRoutes);
  app.route("/", exportValidationRoutes);
  app.route("/", packageLinkRoutes);
  app.route("/", deliveryRoutes);
  app.route("/", tokenRoutes);
  app.route("/", createConnectionRoutes(speckle));
  app.route("/", mcpRoutes);
  app.route("/", oauthRoutes);
  app.route("/", buildSheetRoutes);
  app.route("/", cadPartRoutes);
  app.route("/", imageLayoutRoutes);
  app.route("/", materialRoutes);
  app.route("/", dressRoutes);
  app.route("/", takeRoutes);
  app.route("/", sceneFromTakeRoutes);
  app.route("/", publicationRoutes);
  app.route("/", createCommandRoutes(commandModel));
  app.route("/", live);
  app.route("/", requests);
  app.route("/", plans);
  app.route("/", worldRoutes);
  app.route("/", hostFileRoutes);
  app.route("/", clientErrorRoutes);

  // Unmatched /api/* is a 404 as JSON, never the SPA shell — otherwise a typo'd
  // endpoint returns index.html with a 200 and the client parses HTML as JSON.
  // (This is exactly how the dashboard's POST to a nonexistent
  // /api/projects/:id/messages stayed invisible for so long.)
  app.all("/api/*", (c) => c.json({ error: "Not found" }, 404));

  app.onError(onError);
  return app;
}
/**
 * #9's job service for the render queue (#14). A retry is priced from the
 * job's own kind, provider and quality; prompt jobs and unpriced rows have no
 * estimate, and the queue then shows "Estimate unavailable".
 */
export const jobServices: JobServices = {
  retry: retryJob,
  plan: planRetries,
  estimate: async (_env, row) => {
    if (!row.kind || !row.provider || (row.quality !== "draft" && row.quality !== "final")) return null;
    try {
      return priceFor(row.kind, row.provider, row.quality, startsFromPicture(row.request_json)).credits;
    } catch {
      return null;
    }
  },
};
const app = createApp(undefined, jobServices);

export { SceneGraph } from "./durable/SceneGraph";
export { GenerationJob } from "./durable/GenerationJob";
export { WithdrawalLog } from "./durable/WithdrawalLog";
export { UserFeed } from "./durable/UserFeed";
export { WorkSession } from "./durable/WorkSession";

export default {
  fetch: app.fetch,
  scheduled: (controller: ScheduledController, env: Env, ctx: ExecutionContext) => {
    // One id per run, so the failures of one tick can be read together.
    const run = crypto.randomUUID();
    // Recently deleted: what is past its 30 days goes for good.
    ctx.waitUntil(watched(env,"sweepDeleted",async () => {
      // Read-only mode may be there for a restore: nothing is deleted for good meanwhile.
      if (pausedBy(await readSwitches(env), "changes")) return;
      const { failed } = await sweepDeleted(env,controller.scheduledTime);
      if (failed) throw new Error(`${failed} could not be deleted for good`);
    }).catch(cronFailure("Final deletion sweep failed","sweepDeleted",run)));
    ctx.waitUntil(watched(env,"sweepAccountDeletions",() => sweepAccountDeletions(env,controller.scheduledTime)).catch(cronFailure("Account deletion sweep failed","sweepAccountDeletions",run)));
    ctx.waitUntil(watched(env,"pruneSignInFailures",() => pruneSignInFailures(env,controller.scheduledTime)).then(()=>undefined,cronFailure("Sign-in failure retention failed","pruneSignInFailures",run)));
    ctx.waitUntil(watched(env,"pruneTelemetry",() => pruneTelemetry(env,controller.scheduledTime)).catch(cronFailure("Telemetry retention failed","pruneTelemetry",run)));
    // Backstop for the per-package alarm: pending dispatches and open repairs (#469, #470).
    ctx.waitUntil(watched(env,"recoverExports",() => recoverExports(env)).catch(cronFailure("Export recovery sweep failed","recoverExports",run)));
    // Jobs whose credit settlement was interrupted (#360).
    ctx.waitUntil(watched(env,"sweepJobCredits",() => sweepJobCredits(env,controller.scheduledTime)).catch(cronFailure("Job credit sweep failed","sweepJobCredits",run)));
    // Expired credits, and a daily comparison of the ledger with the jobs (#1195, #1199).
    ctx.waitUntil(watched(env,"sweepCredits",() => sweepCredits(env.DB,controller.scheduledTime)).catch(cronFailure("Credit sweep failed","sweepCredits",run)));
    ctx.waitUntil(sweepPreviews(env,controller.scheduledTime).catch(cronFailure("Import preview sweep failed","sweepPreviews",run)));
    // Packages past their date (#1098). Nothing is due unless a lifetime is set.
    ctx.waitUntil((async () => {
      if (!pausedBy(await readSwitches(env), "changes")) await sweepExpiredPackages(env,controller.scheduledTime);
    })().catch(cronFailure("Package expiry sweep failed","sweepExpiredPackages",run)));
    // Receipts from before they were indexed, and any whose rows failed (#1097).
    ctx.waitUntil(indexPending(env).catch(cronFailure("Receipt index sweep failed","indexPending",run)));
    // Once a day: payments Stripe lists against the ledger (#1199). Not watched: with Stripe down for
    // hours, /api/ready would call this service broken. A failure is logged.
    ctx.waitUntil(sweepStripeComparison(env,controller.scheduledTime).then(()=>undefined,cronFailure("Stripe comparison failed","sweepStripeComparison",run)));
    // Private copies of uploads that nothing needs any more (#363).
    ctx.waitUntil(watched(env,"sweepQuarantine",async () => {
      if (!pausedBy(await readSwitches(env), "changes")) await sweepQuarantine(env,controller.scheduledTime);
    }).catch(cronFailure("Quarantine sweep failed","sweepQuarantine",run)));
    // Reference images nothing uses, once a retention is set, and the file index.
    ctx.waitUntil((async () => {
      if (!pausedBy(await readSwitches(env), "changes")) await sweepUnusedAssets(env,controller.scheduledTime);
    })().catch(cronFailure("Unused image sweep failed","sweepUnusedAssets",run)));
    ctx.waitUntil((async () => {
      if (!pausedBy(await readSwitches(env), "changes")) await sweepProjectFileIndex(env,controller.scheduledTime);
    })().catch(cronFailure("File index sweep failed","sweepProjectFileIndex",run)));
    ctx.waitUntil(watched(env,"sweepRevocations",() => sweepRevocations(env,controller.scheduledTime)).catch(cronFailure("Withdrawal sweep failed","sweepRevocations",run)));
    ctx.waitUntil(watched(env,"sendAlerts",() => sendAlerts(env,controller.scheduledTime)).catch(cronFailure("Operator alert failed","sendAlerts",run)));
  },
  /** Queue consumer: 3D generation, and one file per message for exports (#20). */
  queue: (batch: MessageBatch<QueueBody>, env: Env) => (isDeadLetterQueue(batch.queue) ? handleDeadLetters(batch, env) : handleQueueBatch(batch, env)),
};
