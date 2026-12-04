import "../shared/registrations";
import { createBreakdownRoutes } from "./routes/breakdown";
import type { BreakdownModel } from "./services/breakdown";
import sceneRoutes from "./routes/scenes";
import dashboardRoutes from "./routes/dashboard";
import { createJobRoutes, type JobServices } from "./routes/jobs";
import { retryJob } from "./services/jobs";
import { priceFor } from "./services/pricing";
import { Hono } from "hono";
import { secureHeaders } from "hono/secure-headers";
import type { AppEnv } from "./env";
import { onError } from "./lib/errors";
import { requireAuth } from "./middleware/auth";
import { rateLimit } from "./middleware/rateLimit";
import authRoutes from "./routes/auth";
import projectRoutes from "./routes/projects";
import messageRoutes from "./routes/messages";
import taskRoutes from "./routes/tasks";
import assetRoutes from "./routes/assets";
import billingRoutes from "./routes/billing";
import generationRoutes from "./routes/generation";
import dressRoutes from "./routes/dress";
import takeRoutes from "./routes/takes";
import { createCommandRoutes } from "./routes/commands";
import worldRoutes from "./routes/worlds";
import type { CommandModel } from "./services/sceneCommands";
import { handleGenerationBatch, type GenerationMessage } from "./queue";
import type { Env } from "./env";

/**
 * jobServices: retry and estimate for the render queue.
 * commandModel: the command-rail planner; tests inject a canned model.
 */
export function createApp(
  breakdownModel?: BreakdownModel,
  jobServices: JobServices = {},
  commandModel?: CommandModel,
) {
  const app = new Hono<AppEnv>();

  /**
   * Security headers on every response. Hono's built-in covers what the old
   * Express middleware set by hand (nosniff, frame-deny, referrer policy) and
   * adds a CSP.
   */
  app.use("*", async (c, next) => {
    // A DO 101 has immutable headers; security headers apply to HTTP, not upgrades.
    if (
      /^\/api\/scenes\/[^/]+\/live$/.test(c.req.path) &&
      c.req.header("Upgrade")?.toLowerCase() === "websocket"
    )
      return next();
    return secureHeaders({
      xFrameOptions: "DENY",
      xContentTypeOptions: "nosniff",
      referrerPolicy: "strict-origin-when-cross-origin",
      permissionsPolicy: { geolocation: [], microphone: [], camera: [] },
    })(c, next);
  });

  /**
   * Auth gate across the whole API surface, ahead of every route.
   *
   * This is deliberately deny-by-default: routes that should be reachable
   * anonymously are named in PUBLIC_PATHS, so adding a new endpoint gets it
   * protected automatically. The Express build inverted this — routes were open
   * unless someone remembered to add a check, and nobody ever did.
   */
  app.use("/api/*", requireAuth);

  /** Baseline throttle; auth and generation routes add their own tighter limits. */
  app.use("/api/*", rateLimit("RL_DEFAULT"));

  app.get("/api/health", (c) =>
    c.json({
      status: "ok",
      environment: c.env.ENVIRONMENT,
      timestamp: new Date().toISOString(),
    }),
  );

  app.route("/", createBreakdownRoutes(breakdownModel));
  app.route("/", sceneRoutes);
  app.route("/", dashboardRoutes);
  app.route("/", createJobRoutes(jobServices));
  app.route("/", authRoutes);
  app.route("/", projectRoutes);
  app.route("/", messageRoutes);
  app.route("/", taskRoutes);
  app.route("/", assetRoutes);
  app.route("/", billingRoutes);
  app.route("/", generationRoutes);
  app.route("/", dressRoutes);
  app.route("/", takeRoutes);
  app.route("/", createCommandRoutes(commandModel));
  app.route("/", worldRoutes);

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
  estimate: async (_env, row) => {
    if (!row.kind || !row.provider || (row.quality !== "draft" && row.quality !== "final")) return null;
    try {
      return priceFor(row.kind, row.provider, row.quality).credits;
    } catch {
      return null;
    }
  },
};
const app = createApp(undefined, jobServices);

export { SceneGraph } from "./durable/SceneGraph";
export { GenerationJob } from "./durable/GenerationJob";

export default {
  fetch: app.fetch,
  /** Queue consumer for long-running 3D generation. */
  queue: (batch: MessageBatch<GenerationMessage>, env: Env) =>
    handleGenerationBatch(batch, env),
};
