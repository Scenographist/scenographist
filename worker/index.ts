import { Hono } from "hono";
import { secureHeaders } from "hono/secure-headers";
import type { AppEnv } from "./env";
import { onError } from "./lib/errors";

const app = new Hono<AppEnv>();

/**
 * Security headers on every response. Hono's built-in covers what the old
 * Express middleware set by hand (nosniff, frame-deny, referrer policy) and
 * adds a CSP.
 */
app.use(
  "*",
  secureHeaders({
    xFrameOptions: "DENY",
    xContentTypeOptions: "nosniff",
    referrerPolicy: "strict-origin-when-cross-origin",
    permissionsPolicy: { geolocation: [], microphone: [], camera: [] },
  }),
);

app.get("/api/health", (c) =>
  c.json({
    status: "ok",
    environment: c.env.ENVIRONMENT,
    timestamp: new Date().toISOString(),
  }),
);

// Unmatched /api/* is a 404 as JSON, never the SPA shell — otherwise a typo'd
// endpoint returns index.html with a 200 and the client parses HTML as JSON.
// (This is exactly how the dashboard's POST to a nonexistent /api/projects/:id/messages
// stayed invisible for so long.)
app.all("/api/*", (c) => c.json({ error: "Not found" }, 404));

app.onError(onError);

export default app;
