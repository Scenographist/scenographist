/**
 * #545: the access matrix. Every route the Worker registers has one class in
 * ACCESS; a new route without one fails here. Each class is then probed:
 *
 *  - every private route refuses a caller with no session;
 *  - every route that names a stored record is called by a second user with the
 *    first user's real ids and a valid body. It must answer 404 (403 for a raw
 *    asset key), reveal nothing of the first user's and change nothing;
 *  - the same requests are then sent by the owner, who must never be given the
 *    second user's answer, so a refusal is about the caller, not a missing fixture.
 *
 * Synthetic users, scenes and bytes only. See docs/access-matrix.md.
 */
import { env } from "cloudflare:test";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import app, { createApp } from "../index";
import { handleQueueBatch, type QueueBody } from "../queue";
import { AUTHENTICATORS, authenticatorFor } from "../middleware/auth";
import { packageForRunner, recordValidation } from "../services/export/validation";
import { flushTelemetry } from "../middleware/telemetry";
import { NATIVE_COMPOSITION_KEY } from "../../shared/native/composition";
import { encodeWav16 } from "../../shared/sound/wav";
import { calibratedPhotoPng } from "./fixtures/calibrated-photo";
import { providerGlb } from "./fixtures/provider-assets";
import { createScene, edit, getScene, primitive } from "./scene-fixtures";
import { TEST_ORIGIN, json, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";

/** Who a route answers. */
type Access =
  /** Anyone: sign-in, health, public prices. */
  | "public"
  /** No session; the handler checks its own credential (signature, code, node key). */
  | "own-credential"
  /** Review-link token, MCP bearer token, signed file URL, fleet node credential or package checker's secret; never the session cookie. */
  | "link-token" | "bearer" | "signed-url" | "node-key" | "runner-key"
  /** A super admin's session. */
  | "admin"
  /** Any session; answers from the caller's own records and names no stored record in its path. */
  | "session"
  /** The owner of the record named in the path, nobody else. */
  | "owner";

const ACCESS: Record<string, Access> = {
  "GET /.well-known/oauth-authorization-server": "public",
  "GET /.well-known/oauth-protected-resource": "public",
  "GET /.well-known/oauth-protected-resource/api/mcp": "public",
  "GET /api/health": "public",
  "GET /api/release": "public",
  "GET /api/capabilities": "public",
  "GET /api/notices": "public",
  "GET /api/pricing": "public",
  "POST /api/auth/login": "public",
  "POST /api/auth/register": "public",
  "POST /api/auth/password/forgot": "public",
  "GET /api/auth/user": "public",
  "GET /api/auth/google": "public",
  "GET /api/auth/google/callback": "public",
  "GET /api/auth/twitter": "public",
  "GET /api/auth/twitter/callback": "public",
  "GET /api/stripe/prices": "public",
  "GET /api/stripe/products": "public",
  // Browser preflight for the OAuth token endpoints; no body and no record.
  "OPTIONS /api/oauth/token": "public",
  "OPTIONS /api/oauth/revoke": "public",
  "OPTIONS /api/oauth/register": "public",

  // The emailed link's one-use token.
  "POST /api/auth/password/reset": "own-credential",
  "POST /api/stripe/webhook": "own-credential",
  // The operator's shared secret; a 404 until one is set.
  "GET /api/ready": "own-credential",
  "GET /api/oauth/authorize": "own-credential",
  "POST /api/oauth/authorize": "own-credential",
  "GET /api/oauth/resume": "own-credential",
  "POST /api/oauth/token": "own-credential",
  "POST /api/oauth/revoke": "own-credential",
  "POST /api/oauth/register": "own-credential",
  "POST /api/fleet/v1/enroll": "own-credential",
  "POST /api/fleet/v1/rotate": "own-credential",
  "POST /api/fleet/v1/heartbeat": "own-credential",
  "POST /api/fleet/v1/claim": "own-credential",
  "POST /api/fleet/v1/renew": "own-credential",
  "POST /api/fleet/v1/complete": "own-credential",
  "GET /api/fleet/v1/attempts/:jobId/:attemptId": "node-key",
  "GET /api/fleet/v1/attempts/:jobId/:attemptId/inputs/:name": "node-key",
  "PUT /api/fleet/v1/attempts/:jobId/:attemptId/outputs/:name": "node-key",
  "POST /api/fleet/v1/attempts/:jobId/:attemptId/progress": "node-key",
  "POST /api/fleet/v1/attempts/:jobId/:attemptId/result": "node-key",
  "POST /api/fleet/v1/attempts/:jobId/:attemptId/log": "node-key",

  "GET /api/review/:token": "link-token",
  "POST /api/review/:token/unlock": "link-token",
  "GET /api/review/:token/comments": "link-token",
  "POST /api/review/:token/comments": "link-token",
  "POST /api/review/:token/comments/:cid/resolve": "link-token",
  "POST /api/review/:token/comments/:cid/reopen": "link-token",
  "POST /api/review/:token/decision": "link-token",
  "GET /api/review/:token/live": "link-token",
  "GET /api/review/:token/assets/*": "link-token",
  "GET /api/review/:token/sounds": "link-token",
  "GET /api/review/:token/sounds/:assetId/:version/audio": "link-token",
  "GET /api/mcp": "bearer",
  "POST /api/mcp": "bearer",
  "DELETE /api/mcp": "bearer",
  "GET /api/host-files/:token": "signed-url",
  "PUT /api/host-files/:token/:name": "signed-url",
  "GET /api/package-downloads/:token": "signed-url",
  "HEAD /api/package-downloads/:token": "signed-url",

  "GET /api/admin/overview": "admin",
  "GET /api/admin/recovery": "admin",
  "GET /api/admin/incidents/:correlationId": "admin",
  "GET /api/admin/audit": "admin",
  "GET /api/admin/grants": "admin",
  "POST /api/admin/grants": "admin",
  "POST /api/admin/grants/:userId/revoke": "admin",
  "GET /api/admin/credits/held": "admin",
  "GET /api/admin/account-deletions": "admin",
  "POST /api/admin/credits/settle": "admin",
  "POST /api/admin/credits/adjust": "admin",
  "GET /api/admin/users/:userId/plan": "admin",
  "POST /api/admin/users/:userId/plan-overrides": "admin",
  "POST /api/admin/users/:userId/plan-overrides/:overrideId/remove": "admin",
  "GET /api/admin/credits/reconciliation": "admin",
  "GET /api/admin/credits/stripe-comparison": "admin",
  "POST /api/admin/users/:userId/end-access": "admin",
  "GET /api/admin/world-copies": "admin",
  "POST /api/admin/world-copies": "admin",
  "GET /api/admin/fleet": "admin",
  "GET /api/admin/notices": "admin",
  "GET /api/admin/switches": "admin",
  "POST /api/admin/switches": "admin",
  "POST /api/admin/notices": "admin",
  "POST /api/admin/notices/:id/end": "admin",

  "POST /api/logout": "session",
  "GET /api/account/sessions": "session",
  "POST /api/account/sessions/end-others": "session",
  "GET /api/projects": "session",
  "POST /api/projects": "session",
  "POST /api/scenes/create": "session",
  "GET /api/scene-creations/:id": "owner",
  "GET /api/tasks": "session",
  "POST /api/tasks": "session",
  "GET /api/sprints": "session",
  "POST /api/assets": "session",
  "PUT /api/worlds/scans/upload": "session",
  "GET /api/tokens": "session",
  "GET /api/deleted": "session",
  "POST /api/tokens": "session",
  "GET /api/live-links": "session",
  // These two name a kind of tool; the scene is in the body and is the caller's own.
  "POST /api/live-links/:id/push": "owner",
  "POST /api/live-links/:id/pull": "owner",
  "GET /api/connections": "session",
  "POST /api/connections": "session",
  "GET /api/live-links/proposals": "session",
  "GET /api/account/entitlements": "session",
  "GET /api/account/deletion": "session",
  "GET /api/account/storage": "session",
  "GET /api/account/export": "session",
  "GET /api/account/export/records": "session",
  "GET /api/account/export/files": "session",
  "POST /api/account/deletion": "session",
  "POST /api/account/deletion/cancel": "session",
  "GET /api/billing/credits": "session",
  "GET /api/billing/credits/history": "session",
  "GET /api/billing/credits/statement": "session",
  "GET /api/billing/credits/top-ups": "session",
  "POST /api/billing/credits/top-up": "session",
  "GET /api/billing/credits/purchases/:sessionId": "owner",
  "GET /api/billing/status": "session",
  "GET /api/billing/plan": "session",
  "POST /api/stripe/checkout": "session",
  "POST /api/stripe/portal": "session",
  "GET /api/dress/options": "session",
  "GET /api/breakdowns/price": "session",
  // Browser crash report: logged only; names no record and answers nothing.
  "POST /api/client-errors": "session",
  "POST /api/breakdowns": "session",
  "POST /api/breakdowns/manual": "session",
  "POST /api/breakdowns/deterministic": "session",
  "GET /api/dashboard/scenes": "session",
  "GET /api/dashboard/scene-titles": "session",
  "GET /api/dashboard/needs-you": "session",
  "GET /api/notifications": "session",
  "POST /api/notifications/read": "session",
  "POST /api/notifications/:id/read": "owner",
  "GET /api/sessions": "session",
  "POST /api/sessions": "session",
  "GET /api/usage/scenes": "session",
  "POST /api/generate": "session",
  "POST /api/animate": "session",
  "POST /api/iterate": "session",
  "GET /api/generate/jobs": "session",
  "GET /api/jobs/tree": "session",

  "GET /api/assets/*": "owner",
  "DELETE /api/assets/*": "owner",
  "GET /api/projects/:id": "owner",
  "PATCH /api/projects/:id": "owner",
  "DELETE /api/projects/:id": "owner",
  "GET /api/projects/:id/chats": "owner",
  "POST /api/projects/:id/chats": "owner",
  "GET /api/projects/:id/versions": "owner",
  "POST /api/projects/:id/versions": "owner",
  "GET /api/projects/:id/scenes": "owner",
  "POST /api/projects/:id/scenes": "owner",
  "GET /api/projects/:id/files": "owner",
  "POST /api/projects/:id/files": "owner",
  "GET /api/projects/:id/files/:fileId": "owner",
  "DELETE /api/projects/:id/files/:fileId": "owner",
  "GET /api/projects/:id/files/:fileId/uses": "owner",
  "PUT /api/projects/:id/files/:fileId/thumbnail": "owner",
  "GET /api/projects/:id/resources": "owner",
  "GET /api/projects/:id/sounds": "owner",
  "POST /api/projects/:id/sounds": "owner",
  "POST /api/projects/:id/sounds/:assetId": "owner",
  "POST /api/projects/:id/sounds/:assetId/:version/release": "owner",
  "POST /api/projects/:id/sounds/:assetId/:version/withdraw": "owner",
  "GET /api/projects/:id/sounds/:assetId/:version/audio": "owner",
  "GET /api/projects/:id/estimates": "owner",
  "POST /api/projects/:id/estimates": "owner",
  "GET /api/projects/:id/estimates/:estimateId": "owner",
  "GET /api/projects/:id/estimates/:estimateId/decisions": "owner",
  "POST /api/projects/:id/estimates/:estimateId/decisions": "owner",
  "GET /api/projects/:id/estimates/:estimateId/handoff/:format": "owner",
  "GET /api/projects/:id/brief-draft": "owner",
  "PUT /api/projects/:id/brief-draft": "owner",
  "DELETE /api/projects/:id/brief-draft": "owner",
  "POST /api/projects/:id/brief-draft/assertions": "owner",
  "GET /api/projects/:id/evidence/sources": "owner",
  "POST /api/projects/:id/evidence/sources": "owner",
  "GET /api/projects/:id/evidence/sources/:sourceId": "owner",
  "DELETE /api/projects/:id/evidence/sources/:sourceId": "owner",
  "POST /api/projects/:id/evidence/sources/:sourceId/versions": "owner",
  "POST /api/projects/:id/evidence/sources/:sourceId/approvals": "owner",
  "GET /api/projects/:id/evidence": "owner",
  "POST /api/projects/:id/evidence": "owner",
  "POST /api/projects/:id/evidence/resolve": "owner",
  "POST /api/projects/:id/evidence/:evidenceId/review": "owner",
  "POST /api/projects/:id/evidence/:evidenceId/correct": "owner",
  "GET /api/projects/:id/evidence/:evidenceId/citation": "owner",
  "GET /api/chats/:chatId/evidence-sources": "owner",
  "PUT /api/chats/:chatId/evidence-sources": "owner",
  "PATCH /api/chats/:chatId": "owner",
  "DELETE /api/chats/:chatId": "owner",
  "GET /api/chats/:chatId/messages": "owner",
  "POST /api/chats/:chatId/messages": "owner",
  "GET /api/sessions/:id": "owner",
  "PATCH /api/sessions/:id": "owner",
  "DELETE /api/sessions/:id": "owner",
  "POST /api/sessions/:id/clear": "owner",
  "POST /api/sessions/:id/fork": "owner",
  "GET /api/sessions/:id/ledger": "owner",
  "GET /api/sessions/:id/pins": "owner",
  "POST /api/sessions/:id/pins": "owner",
  "DELETE /api/sessions/:id/pins/:pinId": "owner",
  "GET /api/sessions/:id/turns/:operationId": "owner",
  "POST /api/sessions/:id/turns/:operationId/cancel": "owner",
  "GET /api/sessions/:id/messages": "owner",
  "GET /api/sessions/:id/draft": "owner",
  "PUT /api/sessions/:id/draft": "owner",
  "POST /api/sessions/:id/ask": "owner",
  "POST /api/sessions/:id/proposal/recheck": "owner",
  "POST /api/sessions/:id/proposal/apply": "owner",
  "POST /api/sessions/:id/proposal/reject": "owner",
  "GET /api/tasks/:id": "owner",
  "PATCH /api/tasks/:id": "owner",
  "DELETE /api/tasks/:id": "owner",
  "PUT /api/tasks/:id/active-sprint": "owner",
  "GET /api/sprints/:id": "owner",
  "DELETE /api/tokens/:id": "owner",
  "POST /api/live-links/changes/:id/accept": "owner",
  "POST /api/live-links/changes/:id/reject": "owner",
  "DELETE /api/connections/:id": "owner",
  "POST /api/connections/:id/previews": "owner",
  "POST /api/connections/:id/previews/:previewId/decision": "owner",
  "POST /api/live-links/proposals/:id/approve": "owner",
  "POST /api/live-links/proposals/:id/reject": "owner",
  "GET /api/breakdowns/:id": "owner",
  "PATCH /api/breakdowns/:id": "owner",
  "POST /api/breakdowns/:id/retry": "owner",
  "POST /api/breakdowns/:id/confirm": "owner",
  "POST /api/commands/:id/undo": "owner",
  "GET /api/exports/:id": "owner",
  "GET /api/exports/:id/readiness": "owner",
  "GET /api/exports/:id/archive": "owner",
  "GET /api/exports/:id/links": "owner",
  "POST /api/exports/:id/links": "owner",
  "GET /api/exports/:id/links/:linkId": "owner",
  "DELETE /api/exports/:id/links/:linkId": "owner",
  "POST /api/package-links/:token/claims": "link-token",
  "GET /api/projects/:id/receipts": "owner",
  "GET /api/receipt-verification": "public",
  "POST /api/projects/:id/estimates/:estimateId/archive": "owner",
  "DELETE /api/projects/:id/estimates/:estimateId/archive": "owner",
  "GET /api/package-links/:token": "link-token",
  "POST /api/package-links/:token/unlock": "link-token",
  "GET /api/package-links/:token/archive": "link-token",
  "GET /api/package-links/:token/files/*": "link-token",
  "GET /api/exports/:id/validation": "owner",
  "POST /api/exports/:id/validation": "owner",
  "GET /api/exports/:id/validation/:result": "owner",
  "GET /api/validation-runner/exports/:id": "runner-key",
  "GET /api/validation-runner/exports/:id/files/*": "runner-key",
  "POST /api/validation-runner/exports/:id/results": "runner-key",
  "GET /api/exports/:id/receipts": "owner",
  "POST /api/exports/:id/receipts": "owner",
  "GET /api/exports/:id/receipts/:sequence": "owner",
  "POST /api/exports/:id/receipts/:sequence/claims": "owner",
  "POST /api/exports/:id/receipts/:sequence/revoke": "owner",
  "HEAD /api/exports/:id/archive": "owner",
  "GET /api/exports/:id/files/*": "owner",
  "POST /api/exports/:id/cancel": "owner",
  "DELETE /api/exports/:id": "owner",
  "GET /api/generate/jobs/:id": "owner",
  "GET /api/generate/jobs/:id/detail": "owner",
  "POST /api/jobs/:id/choose": "owner",
  "POST /api/jobs/:id/retry": "owner",
  "POST /api/jobs/:id/regenerate": "owner",
  "POST /api/jobs/:id/measure": "owner",
  "POST /api/jobs/:id/cancel": "owner",
  "DELETE /api/review-links/:id": "owner",
  "GET /api/scenes/:id": "owner",
  "PUT /api/scenes/:id": "owner",
  "DELETE /api/scenes/:id": "owner",
  "GET /api/scenes/:id/live": "owner",
  "GET /api/scenes/:id/brief": "owner",
  "GET /api/scenes/:id/ops": "owner",
  "POST /api/scenes/:id/ops": "owner",
  "GET /api/scenes/:id/takes": "owner",
  "POST /api/scenes/:id/takes": "owner",
  "GET /api/scenes/:id/commands": "owner",
  "GET /api/feed": "session",
  "POST /api/requests": "session",
  "POST /api/plans": "session",
  "GET /api/plans/:id": "owner",
  "GET /api/scenes/:id/plans": "owner",
  "PATCH /api/plans/:id/steps/:step": "owner",
  "POST /api/plans/:id/scene": "owner",
  "POST /api/scenes/:id/commands/propose": "owner",
  "POST /api/scenes/:id/commands/recheck": "owner",
  "POST /api/scenes/:id/commands/apply": "owner",
  "POST /api/scenes/:id/workspace-edit/preview": "owner",
  "POST /api/scenes/:id/workspace-edit/apply": "owner",
  "POST /api/scenes/:id/workspace-edit/cancel": "owner",
  "POST /api/scenes/:id/workspace-edit/undo": "owner",
  "GET /api/scenes/:id/materials": "owner",
  "POST /api/scenes/:id/materials/init": "owner",
  "POST /api/scenes/:id/materials/replace": "owner",
  "POST /api/scenes/:id/catalogue/replace": "owner",
  "POST /api/scenes/:id/cad-parts/preview": "owner",
  "POST /api/scenes/:id/cad-parts/native-preview": "owner",
  "POST /api/scenes/:id/cad-parts/fabrication-check": "owner",
  "POST /api/scenes/:id/cad-parts/native-glb": "owner",
  "POST /api/scenes/:id/cad-parts/step": "owner",
  "POST /api/scenes/:id/cad-parts/apply": "owner",
  "POST /api/scenes/:id/native-composition/preview": "owner",
  "GET /api/scenes/:id/cad-parts/:objectId/history": "owner",
  "POST /api/scenes/:id/calibrated-layout/preview": "owner",
  "POST /api/scenes/:id/calibrated-layout/apply": "owner",
  "POST /api/scenes/:id/image-layouts": "owner",
  "GET /api/scenes/:id/image-layouts/estimate": "owner",
  "GET /api/scenes/:id/image-layouts/:jobId": "owner",
  "POST /api/scenes/:id/image-layouts/:jobId/apply": "owner",
  "POST /api/scenes/:id/image-layouts/:jobId/cancel": "owner",
  "POST /api/scenes/:id/estimate": "owner",
  "POST /api/scenes/:id/dress": "owner",
  "POST /api/scenes/:id/dress-all": "owner",
  "GET /api/scenes/:id/dress/jobs": "owner",
  "GET /api/scenes/:sceneId/jobs": "owner",
  "POST /api/scenes/:sceneId/jobs/retry-failed": "owner",
  "GET /api/scenes/:id/objects/:objectId/candidates": "owner",
  "GET /api/scenes/:id/objects/:objectId/split/estimate": "owner",
  "GET /api/scenes/:id/objects/:objectId/split/jobs": "owner",
  "POST /api/scenes/:id/objects/:objectId/split": "owner",
  "POST /api/scenes/:id/objects/:objectId/split/:jobId/cancel": "owner",
  "GET /api/scenes/:id/objects/:objectId/build-sheet": "owner",
  "GET /api/scenes/:id/objects/:objectId/build-sheet.csv": "owner",
  "GET /api/scenes/:id/objects/:objectId/build-sheet.pdf": "owner",
  "GET /api/scenes/:id/objects/:objectId/build-sheet.step": "owner",
  "PATCH /api/scenes/:id/objects/:objectId/build-sheet/dimensions/:key": "owner",
  "POST /api/scenes/:id/objects/:objectId/build-sheet/rebuild-exact": "owner",
  "POST /api/scenes/:id/exports/plan": "owner",
  "POST /api/scenes/:id/exports": "owner",
  "GET /api/scenes/:id/export-history": "owner",
  "GET /api/scenes/:id/worlds/estimate": "owner",
  "POST /api/scenes/:id/worlds": "owner",
  "POST /api/scenes/:id/worlds/scans": "owner",
  "GET /api/scenes/:id/worlds/:worldId/jobs": "owner",
  "GET /api/scenes/:id/review": "owner",
  "POST /api/scenes/:id/review/threads/:threadId/replies": "owner",
  "POST /api/scenes/:id/review/threads/:threadId/resolve": "owner",
  "POST /api/scenes/:id/review/threads/:threadId/reopen": "owner",
  "GET /api/scenes/:id/review-links": "owner",
  "POST /api/scenes/:id/review-links": "owner",
  "GET /api/scenes/:id/viewpoints": "owner",
  "PUT /api/scenes/:id/viewpoints": "owner",
  "GET /api/takes/:id": "owner",
  "PATCH /api/takes/:id": "owner",
  "PATCH /api/scenes/:id": "owner",
  "POST /api/deleted/projects/:id/restore": "owner",
  "POST /api/deleted/scenes/:id/restore": "owner",
  "POST /api/takes/:id/restore": "owner",
  "POST /api/takes/:id/branch": "owner",
  "POST /api/takes/:id/scene": "owner",
  "POST /api/takes/:id/approve": "owner",
  "GET /api/takes/:id/diff/:other": "owner",
  "GET /api/takes/:id/components/:other": "owner",
  "POST /api/takes/:id/native-world/v1": "owner",
  "GET /api/takes/:id/native-world/v1": "owner",
  "GET /api/takes/:id/native-world/v1/score": "owner",
  "GET /api/takes/:id/native-world/v1/compiled": "owner",
  "GET /api/takes/:id/native-world/v1/cells": "owner",
  "GET /api/takes/:id/native-world/v1/files/:digest": "owner",
  "GET /api/takes/:id/native-cad/step": "owner",
  "POST /api/takes/:id/review/comments": "owner",
  "GET /api/takes/:id/publication": "owner",
  "POST /api/takes/:id/publication": "owner",
  "GET /api/takes/:id/publication/preview": "owner",
  "GET /api/takes/:id/publication/archive": "owner",
  "HEAD /api/takes/:id/publication/archive": "owner",
  "GET /api/takes/:id/publication/files/*": "owner",
};

const registered = () =>
  [...new Set(createApp().routes.filter((r) => r.method !== "ALL").map((r) => `${r.method} ${r.path}`))];
const routesOf = (...kinds: Access[]) => Object.keys(ACCESS).filter((k) => kinds.includes(ACCESS[k]));
const split = (route: string) => {
  const at = route.indexOf(" ");
  return { method: route.slice(0, at), path: route.slice(at + 1) };
};
/** A concrete path for a route whose parameters do not matter. */
const placeholder = (path: string) => path.replace(/:[A-Za-z]+/g, "placeholder").replace(/\*$/, "placeholder.bin");

/**
 * The matrix sends more requests per user than the limiters allow in a minute.
 * Outside production the limiter runs without its binding (middleware/rateLimit.ts). It
 * is tested elsewhere, so these requests run without one.
 */
const unlimited = Object.create(env, {
  ...Object.fromEntries(
    ["RL_AUTH", "RL_GENERATION", "RL_DEFAULT", "RL_REVIEW", "RL_REVIEW_STRICT", "RL_REVIEW_ASSETS", "RL_MCP"].map(
      (name) => [name, { value: undefined }],
    ),
  ),
  PACKAGE_SHARING: { value: "on" },
  PACKAGE_RECIPIENT_CLAIMS: { value: "on" },
  EXPORT_VALIDATION_SECRET: { value: "synthetic-checker-secret-0123456789" },
  // Off by default (#1124), when these routes answer nobody.
  SPECKLE_IMPORT_ENABLED: { value: "on" },
  SPECKLE_ALLOWED_HOSTS: { value: "speckle.example.test" },
}) as typeof env;
async function send(path: string, init: RequestInit = {}, user?: TestUser) {
  const headers = new Headers(init.headers);
  if (user) headers.set("Cookie", user.cookie);
  const res = await app.fetch(new Request(TEST_ORIGIN + path, { redirect: "manual", ...init, headers }), unlimited);
  await flushTelemetry();
  return res;
}

// ---- Fixtures ---------------------------------------------------------------

const MARK = "SYNTHETIC-OWNER-ONLY";
const PNG = Uint8Array.from(atob(calibratedPhotoPng), (c) => c.charCodeAt(0));
/** What an evidence statement says about a picture. */
const statement = (fileId: string) => ({
  locator: { kind: "image", fileId, region: { left: 0, top: 0, right: 1, bottom: 1 } }, intent: { role: "context", description: "wall" }, outputIds: ["wall"], confidence: "unverified",
});
const GLB = providerGlb();
const WAV = encodeWav16([Float32Array.of(0, 0.5, 0, -0.5)], 48000);
const NOTE = new TextEncoder().encode(`${MARK} file bytes`);
const HEX = "a".repeat(64);
const PURCHASE = "cs_test_matrixOwner";

let alice: TestUser, bob: TestUser;
type Ids = Awaited<ReturnType<typeof ownerFixture>>;
let a: Ids;
let mine: { project: string; scene: string; take: string; object: string; task: string };
let queued: QueueBody[] = [];
/** The second user's answer per owner route, compared with the owner's own below. */
const refusals = new Map<string, string>();
const answer = async (res: Response) => {
  if (res.status < 400) return String(res.status);
  const text = await res.text();
  let error = "";
  try { error = (JSON.parse(text) as { error: string }).error; } catch { /* HEAD has no body */ }
  return `${res.status} ${error}`;
};

async function ok<T = { id: string }>(res: Response, label: string): Promise<T> {
  if (res.status >= 300) throw new Error(`${label}: ${res.status} ${await res.text()}`);
  return (await res.json()) as T;
}
const upload = (user: TestUser, project: string, bytes: Uint8Array, type = bytes === PNG ? "image/png" : "application/octet-stream", name = `${MARK}.png`) =>
  send(`/api/projects/${project}/files`, { method: "POST", headers: { "Content-Type": type, "X-Filename": name }, body: bytes }, user);
async function runQueue() {
  const messages = queued.splice(0).map((body, i) => ({
    id: `m${i}`, timestamp: new Date(), body, attempts: 1, ack() {}, retry() {},
  }));
  await handleQueueBatch({ queue: "test", messages, ackAll() {}, retryAll() {} } as unknown as MessageBatch<QueueBody>, env);
}

const row = { element: MARK, type: "prop", quantity: 1, size: { width: 1, depth: 1, height: 1 }, material: "Oak", sourcePhrase: null };
const cadBox = {
  version: 1, units: "m", name: MARK, source: { kind: "explicit-dimensions", phrase: "box", assumed: false },
  components: [{ id: "body", name: "Body", position: { x: 0, y: 0, z: 0 }, size: { width: 1, depth: 1, height: 1 }, material: null }],
  maximumSize: { width: 2, depth: 2, height: 2 },
};
const planar = {
  version: 2, units: "m", id: "panel", revision: 0, tolerance: 1e-6,
  workplane: { origin: [0, 0, 0], u: [1, 0, 0], v: [0, 1, 0] },
  profile: { id: "outline", outer: [[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]], holes: [] },
  extrusion: { id: "depth", distance: 0.1 }, pockets: [],
};
const nativeWorld = {
  version: 1, units: "m", id: "entrance", revision: 0,
  definitions: [{
    version: 1, units: "m", id: "frame", revision: 0, name: "Frame", kind: "frame",
    width: 3, height: 2, depth: 0.1, openingHeight: 1.5, openingWidth: 2,
  }],
  instances: [{ id: "one", parentId: null, definitionId: "frame", position: [6, 0, 5], rotation: [0, 0, 0], locked: false, materialOverrides: {} }],
};
const widen = {
  kind: "resize", target: "deck", axis: "width", mode: "absolute",
  quantity: { text: "2.5 m", locale: "en", evidence: "designer-supplied" },
};
const estimate = (label: string) => ({
  version: 1, label, currency: "CAD", asOf: "2026-01-01", previousId: null, exchangeRates: [],
  lines: [{
    id: "line", label: MARK, clientLabel: MARK, quantity: "1", unit: "each",
    quote: { basis: "supplier-quote", currency: "CAD", unitCost: "10.35", validUntil: "2026-01-10", source: MARK },
    leadDays: { minimum: 3, maximum: 5, basis: "supplier" }, internalNote: MARK,
  }],
});
const footprint = (fileId: string) => ({
  source: { fileId, width: 1280, height: 720 },
  camera: {
    id: "camera", fx: 700, fy: 700, cx: 640, cy: 360,
    position: [0, 3, 5], right: [1, 0, 0], down: [0, -0.8, 0.6], forward: [0, -0.6, -0.8],
  },
  scale: { anchor: "floor", metresPerUnit: 1 },
  observations: [{ id: "block", maskDigest: HEX, label: "Block", heightM: 1, corners: [[500, 400], [600, 400], [600, 460], [500, 460]] }],
});

/** One of everything a stored record can be, made through the API where a route makes it. */
async function ownerFixture(user: TestUser) {
  const scene = await createScene(user, { title: MARK });
  const project = scene.projectId;
  const mesh = `users/${user.id}/models/job-done.glb`;
  await env.BUCKET.put(mesh, GLB);
  expect((await edit(user, scene.id, [
    { type: "add", object: primitive("platform", "deck", { name: MARK }) },
    { type: "add", object: primitive("wall", "wall", { position: { x: 0, y: 1.5, z: 6 } }) },
    { type: "add", object: primitive("platform", "statue", { asset: mesh, position: { x: -7, y: 0.5, z: 0 } }) },
    { type: "set scene setting", key: NATIVE_COMPOSITION_KEY, value: nativeWorld },
  ])).status).toBe(200);
  const cad = await ok<{ objectId?: string }>(await send(`/api/scenes/${scene.id}/cad-parts/apply`, json("POST", {
    operationId: "cad-one", baseRevision: (await getScene(user, scene.id)).revision, spec: cadBox, position: { x: 7, y: 0.5, z: -5 },
  }), user), "cad");
  const cadObject = cad.objectId ?? (await getScene(user, scene.id)).objects.find((o) => o.kind === "native-cad")!.id;
  const take = (await ok(await send(`/api/scenes/${scene.id}/takes`, json("POST", { name: MARK }), user), "take")).id;
  const take2 = (await ok(await send(`/api/scenes/${scene.id}/takes`, json("POST", { name: `${MARK} 2` }), user), "take 2")).id;
  await ok(await send(`/api/takes/${take}/native-world/v1`, json("POST", {}), user), "native take");
  const native = await ok<{ manifest: { definitions: { recipe: { sha256: string } }[] } }>(
    await send(`/api/takes/${take}/native-world/v1`, {}, user), "native read");

  const link = await ok<{ link: { id: string }; token: string }>(
    await send(`/api/scenes/${scene.id}/review-links`, json("POST", { access: "comment", takeId: take }), user), "review link");
  const thread = (await ok(await send(`/api/review/${link.token}/comments`, json("POST", {
    authorName: MARK, body: MARK, objectId: "deck", anchor: { x: 0, y: 0, z: 0 },
  })), "review thread")).id;
  const notice = (await ok<{ notifications: { id: string }[] }>(await send("/api/notifications", {}, user), "notices")).notifications[0].id;
  const estimateId = (await ok(await send(`/api/projects/${project}/estimates`, json("POST", estimate(MARK)), user), "estimate")).id;
  const chat = (await ok(await send(`/api/projects/${project}/chats`, json("POST", { title: MARK }), user), "chat")).id;
  await ok(await send(`/api/projects/${project}/versions`, json("POST", { description: MARK }), user), "version");
  const task = (await ok(await send("/api/tasks", json("POST", { title: MARK, projectId: project }), user), "task")).id;
  const token = await ok<{ id: string; token: string }>(
    await send("/api/tokens", json("POST", { label: MARK, clientKind: "blender", sceneId: scene.id }), user), "token");
  const file = await ok(await upload(user, project, PNG), "file");
  const sound = await ok<{ assetId: string }>(await send(`/api/projects/${project}/sounds`, {
    method: "POST", headers: { "Content-Type": "audio/wav", "X-Filename": `${MARK}.wav` }, body: WAV,
  }, user), "sound");
  const asset = await ok<{ key: string }>(
    await send("/api/assets", { method: "POST", headers: { "Content-Type": "image/png" }, body: PNG }, user), "asset");
  await ok(await send(`/api/projects/${project}/brief-draft`, json("PUT", {
    baseVersion: 0, mutationId: "draft-one", brief: MARK, discipline: "stage", references: [{ kind: "file", fileId: file.id }],
  }), user), "draft");
  const breakdown = await ok(await send("/api/breakdowns/manual", json("POST", {
    projectId: project, brief: MARK, discipline: "stage", rows: [row],
  }), user), "breakdown");
  const failedBreakdown = await ok(await send("/api/breakdowns/manual", json("POST", {
    projectId: project, brief: `${MARK} failed`, discipline: "stage", rows: [row],
  }), user), "failed breakdown");
  const command = await ok<{ command?: { id: string }; id?: string }>(await send(`/api/scenes/${scene.id}/commands/apply`, json("POST", {
    instruction: MARK, calls: [{ tool: "move", input: { id: "wall", position: { x: 0, y: 1.5, z: 5.5 } } }],
  }), user), "command");

  const pkg = (await ok(await send(`/api/scenes/${scene.id}/exports`, json("POST", { kind: "engine", options: { target: "ue5", takeId: take } }), user), "export")).id;
  await runQueue();
  await ok(await send(`/api/exports/${pkg}/receipts`, json("POST", { recipient: MARK, purpose: "Review" }), user), "receipt");
  await ok(await send(`/api/exports/${pkg}/validation`, { method: "POST" }, user), "validation request");
  const packageLink = (await ok<{ link: { id: string } }>(await send(`/api/exports/${pkg}/links`, json("POST", { expiresInHours: 1, recipient: MARK }), user), "package link")).link.id;
  const forRunner = await packageForRunner(env, pkg), checked = forRunner.files[0].path;
  const validation = (await recordValidation(env, pkg, {
    path: checked, sha256: forRunner.digests.get(checked)!.sha256, packageSha256: forRunner.packageSha256, tool: MARK, toolVersion: "1",
    ranAt: new Date().toISOString(), checks: [{ name: "Errors", expected: 0, observed: 0 }], findings: [],
  })).id;
  const publication = await ok<{ files: { url: string }[] }>(
    await send(`/api/takes/${take}/publication`, json("POST", {}), user), "publication");
  const sheet = await ok<{ dimensions: { key: string }[] }>(
    await send(`/api/scenes/${scene.id}/objects/deck/build-sheet`, {}, user), "build sheet");

  const time = new Date().toISOString();
  const job = (id: string, kind: string, status: string, object: string, key: string | null = null) =>
    env.DB.prepare(
      `INSERT INTO generation_jobs (id, user_id, project_id, scene_id, object_id, kind, mode, prompt, status, provider, quality, r2_key, output_keys, request_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, '3D', ?, ?, 'tripo', 'draft', ?, ?, ?, ?, ?)`,
    ).bind(id, user.id, project, scene.id, object, kind, MARK, status, key, JSON.stringify(key ? [key] : []),
      JSON.stringify({ kind, provider: "tripo", quality: "draft", userId: user.id, sceneId: scene.id, objectId: object, prompt: MARK }), time, time);
  await env.DB.batch([
    env.DB.prepare("INSERT INTO sprints (id, user_id, name, status, start_date, end_date) VALUES ('sprint-a', ?, ?, 'active', '2026-01-01', '2026-01-14')").bind(user.id, MARK),
    env.DB.prepare("UPDATE breakdowns SET status = 'failed' WHERE id = ?").bind(failedBreakdown.id),
    job("job-done", "object", "succeeded", "deck", mesh),
    job("job-failed", "object", "failed", "deck"),
    job("job-queued", "object", "queued", "deck"),
    job("job-layout", "image_layout", "queued", "deck"),
    job("job-split", "segmentation", "queued", "statue"),
    env.DB.prepare(
      `INSERT INTO mcp_proposals (id, user_id, scene_id, token_id, client_kind, calls, rows, credits, revision)
       VALUES ('prop-a', ?, ?, ?, 'blender', '[]', '[]', 0, 1)`,
    ).bind(user.id, scene.id, token.id),
    env.DB.prepare(
      `INSERT INTO mcp_proposals (id, user_id, scene_id, token_id, client_kind, calls, rows, credits, revision)
       VALUES ('prop-b', ?, ?, ?, 'blender', '[]', '[]', 0, 1)`,
    ).bind(user.id, scene.id, token.id),
  ]);
  const source = (await ok(await send(`/api/projects/${project}/evidence/sources`, json("POST", { fileId: file.id, name: MARK }), user), "evidence source")).id;
  const read = async () => (await ok(await send(`/api/projects/${project}/evidence`, json("POST", {
    operationId: crypto.randomUUID(), sourceId: source, version: 1, text: MARK, decision: statement(file.id),
  }), user), "evidence")).id;
  const evidence = await read(), evidence2 = await read();
  const connection = (await ok<{ connectionId: string }>(await send("/api/connections", json("POST", {
    connector: "speckle", label: MARK, host: "speckle.example.test", sceneId: scene.id,
  }), user), "connection")).connectionId;
  await env.DB.batch([
    env.DB.prepare("INSERT INTO connector_previews (id, user_id, connection_id, scene_id, plan, expires_at) VALUES ('preview-a', ?, ?, ?, '{}', '2999-01-01')").bind(user.id, connection, scene.id),
    env.DB.prepare(`INSERT INTO live_link_inbox (id, user_id, scene_id, token_id, client_kind, take_id, return_digest, document, created_at)
      VALUES ('inbound-a', ?, ?, ?, 'blender', ?, ?, ?, ?)`).bind(user.id, scene.id, token.id, take, HEX, JSON.stringify({ note: MARK }), time),
  ]);
  const revision = (await getScene(user, scene.id)).revision;
  const edit1 = await ok<{ id: string; digest: string }>(
    await send(`/api/scenes/${scene.id}/workspace-edit/preview`, json("POST", { baseRevision: revision, action: widen }), user), "edit preview");
  const session = (await ok<{ session: { id: string } }>(await send("/api/sessions", json("POST", {
    operationId: crypto.randomUUID(), projectId: project, sceneId: scene.id, title: MARK,
  }), user), "work session")).session.id;
  const ask = async (text: string) => ok<{ question: { operationId: string }; waiting: { proposal: { id: string } } | null }>(
    await send(`/api/sessions/${session}/ask`, json("POST", { operationId: crypto.randomUUID(), text }), user), "work session question");
  await ask(MARK);
  const asked = await ask("make the wall 10 cm wider");
  await ok(await send(`/api/sessions/${session}/draft`, json("PUT", { version: 0, text: MARK, refs: [] }), user), "work session draft");
  await ok(await send(`/api/sessions/${session}/pins`, json("POST", { id: asked.question.operationId, text: MARK }), user), "work session pin");
  const creation = crypto.randomUUID();
  await ok(await send("/api/scenes/create", json("POST", {
    requestId: creation, project: { kind: "existing", id: project }, title: MARK, discipline: "stage",
  }), user), "creation receipt");
  const plan = (await ok<{ plan: { id: string } }>(await send("/api/plans", json("POST", {
    requestId: crypto.randomUUID(), text: "Create the lighting and a 20 second video", sceneId: scene.id,
  }), user), "plan")).plan.id;
  return {
    creation, connection, plan, validation, packageLink, session, proposal: asked.waiting!.proposal.id, turn: asked.question.operationId,
    edit: { id: edit1.id, digest: edit1.digest, quotedCredits: 0 }, publicationFile: publication.files[0].url, dimension: sheet.dimensions[0].key,
    project, estimate: estimateId, scene: scene.id, take, take2, cadObject, chat, task, sprint: "sprint-a", token: token.id, secret: token.token,
    file: file.id, sound: sound.assetId, asset: asset.key, mesh, breakdown: breakdown.id, failedBreakdown: failedBreakdown.id,
    command: command.command?.id ?? command.id!, pkg, link: link.link.id, linkToken: link.token, thread, notice,
    source, evidence, evidence2, nativeFile: native.manifest.definitions[0].recipe.sha256, revision,
  };
}

/** What each parameter means for a route, as the first user's ids. */
function ownerPath(route: string, f: Ids): string {
  const { path } = split(route);
  const special: Record<string, string> = {
    "GET /api/assets/*": `/api/assets/${f.asset}`,
    "DELETE /api/assets/*": `/api/assets/${f.asset}`,
    "GET /api/exports/:id/files/*": `/api/exports/${f.pkg}/files/engine/manifest.json`,
    "GET /api/takes/:id/publication/files/*": f.publicationFile,
    "POST /api/breakdowns/:id/retry": `/api/breakdowns/${f.failedBreakdown}/retry`,
    "POST /api/live-links/proposals/:id/reject": "/api/live-links/proposals/prop-b/reject",
    "POST /api/jobs/:id/retry": "/api/jobs/job-failed/retry",
    "POST /api/jobs/:id/cancel": "/api/jobs/job-queued/cancel",
    "GET /api/scenes/:id/cad-parts/:objectId/history": `/api/scenes/${f.scene}/cad-parts/${f.cadObject}/history`,
    "POST /api/scenes/:id/objects/:objectId/split": `/api/scenes/${f.scene}/objects/statue/split`,
    "POST /api/scenes/:id/objects/:objectId/split/:jobId/cancel": `/api/scenes/${f.scene}/objects/statue/split/job-split/cancel`,
    "PATCH /api/scenes/:id/objects/:objectId/build-sheet/dimensions/:key": `/api/scenes/${f.scene}/objects/deck/build-sheet/dimensions/${f.dimension}`,
    "DELETE /api/projects/:id/brief-draft": `/api/projects/${f.project}/brief-draft?version=1`,
  };
  if (special[route]) return special[route];
  const first: [string, string][] = [
    ["/api/deleted/projects/", f.project], ["/api/deleted/scenes/", f.scene],
    ["/api/projects/", f.project], ["/api/scenes/", f.scene], ["/api/scene-creations/", f.creation], ["/api/takes/", f.take], ["/api/tasks/", f.task],
    ["/api/sprints/", f.sprint], ["/api/tokens/", f.token], ["/api/live-links/proposals/", "prop-a"], ["/api/live-links/changes/", "inbound-a"], ["/api/connections/", f.connection], ["/api/live-links/", f.token],
    ["/api/breakdowns/", f.breakdown], ["/api/commands/", f.command], ["/api/exports/", f.pkg],
    ["/api/billing/credits/purchases/", PURCHASE], ["/api/notifications/", f.notice],
    ["/api/generate/jobs/", "job-done"], ["/api/jobs/", "job-done"], ["/api/review-links/", f.link], ["/api/chats/", f.chat], ["/api/plans/", f.plan], ["/api/sessions/", f.session],
  ];
  const id = first.find(([prefix]) => path.startsWith(prefix))?.[1];
  if (!id) throw new Error(`No fixture for ${route}`);
  return path
    .replace(/:(id|sceneId|chatId|sessionId)\b/, id)
    .replace(":operationId", f.turn).replace(":pinId", f.turn)
    .replace(":sequence", "1").replace(":result", f.validation).replace(":linkId", f.packageLink).replace(":fileId", f.file).replace(":assetId", f.sound).replace(":version", "1").replace(":objectId", "deck").replace(":worldId", "deck")
    .replace(":jobId", "job-layout").replace(":other", f.take2).replace(":digest", f.nativeFile)
    .replace(":previewId", "preview-a").replace(":estimateId", f.estimate).replace(":sourceId", f.source).replace(":evidenceId", f.evidence).replace(":format", "csv").replace(":threadId", f.thread).replace(":step", "video");
}

/** A body the route accepts, so a refusal is not a validation error. */
function ownerBody(route: string, f: Ids, revision = f.revision): unknown {
  const bodies: Record<string, unknown> = {
    "PATCH /api/projects/:id": { title: "changed" },
    "POST /api/live-links/:id/push": { sceneId: f.scene },
    "POST /api/live-links/:id/pull": { sceneId: f.scene },
    "POST /api/live-links/changes/:id/accept": { revision, returnDigest: HEX, changes: [{ id: "deck", field: "name" }] },
    "POST /api/connections/:id/previews": {
      sceneId: f.scene, projectId: "a1b2c3d4e5", modelId: "0f1e2d3c4b", versionId: "1111aaaa01", originOffset: { x: 0, y: 0, z: 0 },
    },
    "POST /api/connections/:id/previews/:previewId/decision": { decision: "decline" },
    "POST /api/projects/:id/chats": { title: "changed" },
    "POST /api/projects/:id/versions": { description: "changed" },
    "POST /api/projects/:id/scenes": { title: "changed" },
    "POST /api/projects/:id/sounds/:assetId/:version/release": { basis: "own", holder: "changed" },
    "POST /api/projects/:id/estimates": estimate("changed"),
    "POST /api/projects/:id/estimates/:estimateId/decisions": { number: 1, decision: "returned", note: "changed" },
    "PUT /api/projects/:id/brief-draft": { baseVersion: 1, mutationId: "draft-two", brief: "changed", discipline: null, references: [] },
    "POST /api/projects/:id/brief-draft/assertions": {
      baseVersion: 1, mutationId: crypto.randomUUID(),
      change: { kind: "bind", decision: {
        id: "assertion", locator: { kind: "brief-text", start: 0, end: 5 }, intent: { role: "context", description: "changed" },
        outputIds: ["output"], confidence: "unverified",
      } },
    },
    "POST /api/projects/:id/evidence/sources": { fileId: f.file },
    "POST /api/projects/:id/evidence/sources/:sourceId/versions": { baseVersion: 1, fileId: HEX },
    "POST /api/projects/:id/evidence/sources/:sourceId/approvals": { version: 1, purpose: "planning", audience: "changed", venue: "changed", outcome: "approved", expiresAt: null },
    "POST /api/projects/:id/evidence": { operationId: crypto.randomUUID(), sourceId: f.source, version: 1, text: "changed", decision: statement(f.file) },
    "POST /api/projects/:id/evidence/resolve": { keep: f.evidence, drop: f.evidence2, baseRevisions: { keep: 1, drop: 1 }, rationale: "changed" },
    "POST /api/projects/:id/evidence/:evidenceId/review": { baseRevision: 1, version: 1, decision: "confirm", rationale: "changed" },
    "POST /api/projects/:id/evidence/:evidenceId/correct": { operationId: crypto.randomUUID(), baseRevision: 1, version: 1, text: "changed", decision: statement(f.file), rationale: "changed" },
    "PUT /api/chats/:chatId/evidence-sources": { pins: [{ sourceId: f.source, version: 1 }] },
    "PATCH /api/chats/:chatId": { title: "changed" },
    "PATCH /api/scenes/:id": { title: "changed" },
    "PATCH /api/sessions/:id": { title: "changed" },
    "POST /api/sessions/:id/clear": { generation: 0 },
    "POST /api/sessions/:id/fork": { operationId: crypto.randomUUID(), through: 1 },
    "POST /api/sessions/:id/pins": { id: crypto.randomUUID(), text: "changed" },
    "PUT /api/sessions/:id/draft": { version: 1, text: "changed", refs: [] },
    "POST /api/sessions/:id/ask": { operationId: crypto.randomUUID(), text: "changed" },
    "POST /api/sessions/:id/proposal/recheck": { proposalId: f.proposal },
    "POST /api/sessions/:id/proposal/apply": { proposalId: f.proposal, revision },
    "POST /api/sessions/:id/proposal/reject": { proposalId: f.proposal },
    "POST /api/chats/:chatId/messages": { content: "changed" },
    "PATCH /api/tasks/:id": { title: "changed" },
    "PUT /api/tasks/:id/active-sprint": { sprintId: f.sprint },
    "PATCH /api/breakdowns/:id": { header: { period: "changed", mood: "", palette: [], performerCount: 0 } },
    "PATCH /api/takes/:id": { name: "changed" },
    "POST /api/takes/:id/scene": { requestId: crypto.randomUUID(), title: "changed" },
    "PUT /api/scenes/:id": { baseRevision: revision, objects: [] },
    "POST /api/scenes/:id/ops": { baseRevision: revision, ops: [{ type: "remove", id: "wall" }] },
    "POST /api/scenes/:id/commands/propose": { instruction: "changed" },
    "POST /api/scenes/:id/commands/recheck": {
      instruction: "changed", calls: [{ tool: "remove", input: { id: "wall" } }], reader: "model", baseRevision: revision,
    },
    "POST /api/scenes/:id/commands/apply": { instruction: "changed", calls: [{ tool: "remove", input: { id: "wall" } }] },
    "POST /api/scenes/:id/workspace-edit/preview": { baseRevision: revision, action: widen },
    "POST /api/scenes/:id/materials/init": { baseRevision: revision },
    "POST /api/scenes/:id/materials/replace": { baseRevision: revision, from: "Oak", to: null },
    "POST /api/scenes/:id/catalogue/replace": { baseRevision: revision, objectIds: ["deck"], itemId: "item", dryRun: true },
    "POST /api/scenes/:id/native-composition/preview": { baseRevision: revision, composition: { ...nativeWorld, revision: 1 } },
    "POST /api/scenes/:id/cad-parts/preview": { spec: cadBox },
    "POST /api/scenes/:id/cad-parts/step": { spec: cadBox },
    "POST /api/scenes/:id/cad-parts/native-preview": { spec: planar },
    "POST /api/scenes/:id/cad-parts/native-glb": { spec: planar },
    "POST /api/scenes/:id/cad-parts/fabrication-check": { spec: cadBox },
    "POST /api/scenes/:id/cad-parts/apply": { operationId: "cad-two", baseRevision: revision, spec: cadBox },
    "POST /api/scenes/:id/calibrated-layout/preview": footprint(f.file),
    "POST /api/scenes/:id/calibrated-layout/apply": { baseRevision: revision, objectIds: ["block"], calibration: footprint(f.file), previewDigest: HEX },
    "POST /api/scenes/:id/image-layouts": { assetKey: f.asset },
    "POST /api/scenes/:id/image-layouts/:jobId/apply": { baseRevision: revision, objectIds: ["block"] },
    "POST /api/scenes/:id/estimate": { objects: [{ objectId: "deck", quality: "draft" }] },
    "POST /api/scenes/:id/dress": { objectId: "deck", quality: "draft", provider: "tripo" },
    "POST /api/scenes/:id/dress-all": { objects: [{ objectId: "deck", quality: "draft", provider: "tripo" }] },
    "POST /api/jobs/:id/measure": { triangleCount: 12, bbox: { width: 1, depth: 1, height: 1 } },
    "PATCH /api/scenes/:id/objects/:objectId/build-sheet/dimensions/:key": { checked: true },
    "POST /api/scenes/:id/objects/:objectId/build-sheet/rebuild-exact": {
      size: { width: 2, depth: 2, height: 1 }, steps: 1, treadDepth: 0.3, riserHeight: 0.2, thickness: 0.02,
    },
    "POST /api/scenes/:id/exports/plan": { kind: "engine", options: { target: "ue5" } },
    "POST /api/scenes/:id/exports": { kind: "engine", options: { target: "ue5" } },
    "POST /api/exports/:id/links": { expiresInHours: 1 },
    "POST /api/exports/:id/receipts": { recipient: "changed", purpose: "Review" },
    "POST /api/exports/:id/receipts/:sequence/claims": {
      aspect: "geometry", files: ["engine/scene.glb"], receiver: { application: "Godot", version: "4.7.2", environment: "Linux" },
      test: "changed", result: "passed", observedLoss: "None", evidence: "software", reviewer: "changed",
    },
    "POST /api/exports/:id/receipts/:sequence/revoke": { reason: "changed" },
    "POST /api/scenes/:id/worlds": { source: "text", quality: "draft", prompt: "changed" },
    "POST /api/scenes/:id/worlds/scans": { key: `users/${alice.id}/worlds/scans/scan.ply` },
    "POST /api/scenes/:id/review-links": { access: "view" },
    "POST /api/scenes/:id/review/threads/:threadId/replies": { body: "changed" },
    "POST /api/takes/:id/review/comments": { body: "changed", objectId: "deck", anchor: { x: 0, y: 0, z: 0 } },
    "PUT /api/scenes/:id/viewpoints": { viewpoints: [] },
    "PATCH /api/plans/:id/steps/:step": { version: 1, values: { seconds: 10 } },
    "POST /api/plans/:id/scene": { version: 1, revision },
  };
  if (/workspace-edit\/(apply|cancel|undo)$/.test(route)) return f.edit;
  return bodies[route] ?? {};
}

function ownerRequest(route: string, f: Ids, revision?: number): [string, RequestInit] {
  const { method } = split(route);
  const path = ownerPath(route, f);
  if (route === "POST /api/projects/:id/files" || route === "PUT /api/projects/:id/files/:fileId/thumbnail")
    return [path, { method, headers: { "Content-Type": "image/png" }, body: PNG }];
  if (/^POST \/api\/projects\/:id\/sounds(\/:assetId)?$/.test(route))
    return [path, { method, headers: { "Content-Type": "audio/wav" }, body: WAV }];
  if (path.endsWith("/live")) return [path, { headers: { Upgrade: "websocket", Origin: TEST_ORIGIN } }];
  if (method === "GET" || method === "HEAD" || method === "DELETE") return [path, { method, headers: { Origin: TEST_ORIGIN } }];
  return [path, json(method, ownerBody(route, f, revision))];
}

/** Everything stored: every D1 row but request telemetry and sessions, and every R2 object. */
async function stored() {
  const skip = /^(sqlite_|_cf_|d1_|request_|auth_events|telemetry|sessions$)/;
  const { results: tables } = await env.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all<{ name: string }>();
  const rows: Record<string, unknown[]> = {};
  for (const { name } of tables) if (!skip.test(name)) rows[name] = (await env.DB.prepare(`SELECT * FROM "${name}"`).all()).results;
  const objects: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await env.BUCKET.list({ cursor });
    objects.push(...page.objects.map((o) => `${o.key} ${o.etag}`));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return { rows, objects };
}

/** What a response shows of the first user: marker text, account, storage prefix, token. */
async function leaks(res: Response) {
  if (res.webSocket) return ["an open socket"];
  const text = `${await res.text()} ${JSON.stringify([...res.headers])}`;
  return [MARK, alice.id, alice.email, a.secret, a.linkToken].filter((s) => s && text.includes(s));
}

beforeAll(async () => {
  await resetDatabase();
  // Nothing here may reach a provider: jobs are held in memory and any outbound call fails,
  // but for the owner's own purchase, which only Stripe holds.
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
    if (String(url) !== `https://api.stripe.com/v1/checkout/sessions/${PURCHASE}?expand[]=payment_intent`) throw new Error("No network in the access matrix");
    return Response.json({ id: PURCHASE, status: "open", payment_status: "unpaid", payment_intent: null, client_reference_id: alice.id, customer_email: alice.email, metadata: { purpose: "credit_top_up" } });
  });
  const queue = env.GENERATION_QUEUE as unknown as Queue<QueueBody>;
  vi.spyOn(queue, "send").mockImplementation(async (body) => { queued.push(body); return undefined as never; });
  vi.spyOn(queue, "sendBatch").mockImplementation(async (messages) => {
    for (const m of messages) queued.push(m.body as QueueBody);
    return undefined as never;
  });
  alice = await registerUser("matrix-owner@example.test");
  bob = await registerUser("matrix-other@example.test");
  a = await ownerFixture(alice);
  const scene = await createScene(bob, { title: "Second user" });
  expect((await edit(bob, scene.id, [{ type: "add", object: primitive("platform", "deck") }])).status).toBe(200);
  const take = await ok(await send(`/api/scenes/${scene.id}/takes`, json("POST", { name: "Second user" }), bob), "second take");
  const task = await ok(await send("/api/tasks", json("POST", { title: "mine" }), bob), "own task");
  mine = { project: scene.projectId, scene: scene.id, take: take.id, object: "deck", task: task.id };
});
afterAll(() => vi.restoreAllMocks());

// ---- The matrix -------------------------------------------------------------

describe("every registered route has one access class", () => {
  it("classifies each route, and only routes that exist", () => {
    const live = registered();
    expect(live.filter((r) => !ACCESS[r]), "routes without an access class: add them to ACCESS").toEqual([]);
    expect(Object.keys(ACCESS).filter((r) => !live.includes(r)), "classes for routes that no longer exist").toEqual([]);
  });

  it("agrees with the authenticator each path is given", () => {
    for (const route of Object.keys(ACCESS)) {
      const special = authenticatorFor(split(route).path)?.name;
      const claimed = AUTHENTICATORS.some((x) => x.name === ACCESS[route]) ? ACCESS[route] : undefined;
      expect(special, route).toBe(claimed);
    }
  });
});

describe("no session", () => {
  const refused = async (init: (method: string) => RequestInit) => {
    const wrong: string[] = [];
    for (const route of routesOf("session", "owner", "admin")) {
      const { method, path } = split(route);
      if (route === "POST /api/logout") continue; // Clears a cookie; answers the same with or without one.
      const res = await send(placeholder(path), init(method));
      if (res.status !== 401) wrong.push(`${route}: ${res.status}`);
    }
    return wrong;
  };
  const body = (method: string) => (method === "GET" || method === "HEAD" ? { method } : json(method, {}));

  it("is refused with 401 on every private route", async () => {
    expect(await refused(body)).toEqual([]);
  });

  it("is refused with 401 on every private route when it carries the owner's API token", async () => {
    expect(await refused((method) => {
      const init = body(method);
      const headers = new Headers(init.headers);
      headers.set("Authorization", `Bearer ${a.secret}`);
      return { ...init, headers };
    })).toEqual([]);
  });

  it("does not accept the owner's session where a token is required", async () => {
    for (const route of routesOf("link-token", "bearer", "signed-url", "node-key", "runner-key")) {
      const { method, path } = split(route);
      const res = await send(placeholder(path), body(method), alice);
      expect([400, 401, 403, 404, 405], `${route}: ${res.status}`).toContain(res.status);
      expect(await leaks(res), route).toEqual([]);
    }
  });
});

describe("another signed-in user", () => {
  it("is refused on every route naming the owner's record, sees nothing and changes nothing", async () => {
    const before = await stored();
    const wrong: string[] = [];
    for (const route of routesOf("owner")) {
      const res = await send(...ownerRequest(route, a), bob);
      const expected = route.endsWith(" /api/assets/*") ? 403 : 404;
      const status = res.status;
      refusals.set(route, await answer(res.clone()));
      const shown = await leaks(res);
      if (status !== expected || shown.length) wrong.push(`${route}: ${status} ${shown.join(", ")}`);
    }
    expect(wrong).toEqual([]);
    expect(await stored()).toEqual(before);
    expect(queued).toEqual([]);
  });

  it("is refused on every admin route", async () => {
    for (const route of routesOf("admin")) {
      const { method, path } = split(route);
      const res = await send(placeholder(path), method === "GET" ? {} : json(method, {}), bob);
      expect([403, 404], `${route}: ${res.status}`).toContain(res.status);
      expect(await leaks(res), route).toEqual([]);
    }
  });

  it("gets nothing of the owner's from its own lists, counts and searches", async () => {
    for (const route of routesOf("session").filter((r) => r.startsWith("GET "))) {
      const { path } = split(route);
      expect(await leaks(await send(path, {}, bob)), route).toEqual([]);
      expect(await leaks(await send(`${path}?q=${MARK}&search=${MARK}&sceneId=${a.scene}&scene=${a.scene}&projectId=${a.project}`, {}, bob)), route).toEqual([]);
    }
    const list = async (path: string, user: TestUser) => (await (await send(path, {}, user)).json()) as unknown[];
    for (const path of ["/api/projects", "/api/tasks", "/api/sprints", "/api/tokens", "/api/generate/jobs"])
      expect(JSON.stringify(await list(path, alice)), path).toContain(MARK);
    expect(await list("/api/projects", bob)).toHaveLength(1);
    expect(await list("/api/tasks", bob)).toMatchObject([{ id: mine.task }]);
    for (const path of ["/api/sprints", "/api/tokens", "/api/generate/jobs"])
      expect(await list(path, bob), path).toEqual([]);
  });
});


describe("another user's ids inside an own request", () => {
  /** Own parent record in the path, the first user's child id after it. */
  it("cannot reach the owner's record through an own project, scene or take", async () => {
    const before = await stored();
    const own = `/api/scenes/${mine.scene}`;
    const probes: [string, RequestInit?][] = [
      [`/api/projects/${mine.project}/files/${a.file}`],
      [`/api/projects/${mine.project}/files/${a.file}`, { method: "DELETE" }],
      [`${own}/image-layouts/job-layout`],
      [`${own}/image-layouts/job-layout/cancel`, json("POST", {})],
      [`${own}/image-layouts/job-layout/apply`, json("POST", { baseRevision: 1, objectIds: ["block"] })],
      [`${own}/objects/deck/split/job-split/cancel`, json("POST", {})],
      [`${own}/cad-parts/${a.cadObject}/history`],
      [`/api/projects/${mine.project}/evidence/sources/${a.source}`],
      [`/api/projects/${mine.project}/evidence/sources`, json("POST", { fileId: a.file })],
      [`/api/projects/${mine.project}/evidence/${a.evidence}/citation`],
      [`/api/projects/${mine.project}/evidence/resolve`, json("POST", { keep: a.evidence, drop: a.evidence2, baseRevisions: { keep: 1, drop: 1 }, rationale: "x" })],
      [`/api/projects/${mine.project}/evidence?chatId=${a.chat}`],
      [`/api/takes/${mine.take}/diff/${a.take}`],
      [`/api/takes/${a.take}/diff/${mine.take}`],
      [`/api/takes/${mine.take}/components/${a.take}`],
      [`/api/takes/${a.take}/components/${mine.take}`],
      [`${own}/viewpoints?takeId=${a.take}`],
      [`/api/dashboard/scenes?project=${a.project}`],
      [`${own}/calibrated-layout/preview`, json("POST", footprint(a.file))],
    ];
    const answered: string[] = [];
    for (const [path, init] of probes) {
      const res = await send(path, init, bob);
      expect(await leaks(res.clone()), path).toEqual([]);
      if (res.status < 400 || res.status >= 500) answered.push(`${path.replace(own, "")}: ${await res.text()}`);
    }
    // An object id means nothing outside its scene, so an unknown one has an empty history.
    expect(answered).toEqual([`/cad-parts/${a.cadObject}/history: []`]);
    // Object ids are only unique within a scene: "deck" in this user's scene shows none of the owner's runs for "deck".
    for (const path of [`${own}/objects/deck/candidates`, `${own}/objects/deck/split/jobs`, `${own}/dress/jobs`, `${own}/worlds/deck/jobs`, `${own}/jobs`]) {
      const res = await send(path, {}, bob);
      expect(res.status, path).toBe(200);
      expect(await res.text(), path).not.toMatch(/job-(done|failed|queued|layout|split)/);
    }
    expect(await stored()).toEqual(before);
  });

  it("cannot be named in a request body", async () => {
    const before = await stored();
    const own = `/api/scenes/${mine.scene}`, revision = (await getScene(bob, mine.scene)).revision;
    const probes: [string, string, unknown][] = [
      ["POST", "/api/tasks", { title: "x", projectId: a.project }],
      ["POST", "/api/tasks", { title: "x", sprintId: a.sprint }],
      ["PUT", `/api/tasks/${mine.task}/active-sprint`, { sprintId: a.sprint }],
      ["POST", "/api/tokens", { label: "x", clientKind: "other", sceneId: a.scene }],
      ["POST", "/api/tokens", { label: "x", clientKind: "other", projectId: a.project }],
      ["POST", "/api/generate", { prompt: "x", mode: "Image", projectId: a.project }],
      ["POST", "/api/iterate", { projectId: a.project, basePrompt: "x", changes: "y" }],
      ["POST", "/api/breakdowns", { projectId: a.project, brief: "x", discipline: "stage" }],
      ["POST", "/api/breakdowns/manual", { projectId: a.project, brief: "x", discipline: "stage", rows: [row] }],
      ["POST", "/api/breakdowns/deterministic", { projectId: a.project, brief: "x", discipline: "stage" }],
      ["POST", "/api/scenes/create", { requestId: crypto.randomUUID(), project: { kind: "existing", id: a.project }, title: "x", discipline: "stage" }],
      ["POST", "/api/sessions", { operationId: crypto.randomUUID(), projectId: a.project, sceneId: null, title: "x" }],
      ["POST", "/api/sessions", { operationId: crypto.randomUUID(), projectId: mine.project, sceneId: a.scene, title: "x" }],
      ["POST", `${own}/exports/plan`, { kind: "engine", options: { target: "ue5", takeId: a.take } }],
      ["POST", `${own}/exports`, { kind: "engine", options: { target: "ue5", takeId: a.take } }],
      ["POST", `${own}/review-links`, { access: "view", takeId: a.take }],
      ["PUT", `${own}/viewpoints`, { takeId: a.take, viewpoints: [] }],
      ["POST", `${own}/worlds`, { source: "image", quality: "draft", prompt: "x", referenceKey: a.asset }],
      ["POST", `${own}/worlds/scans`, { key: a.asset }],
      ["POST", `${own}/image-layouts`, { assetKey: a.asset }],
      ["POST", `${own}/dress`, { objectId: "deck", quality: "draft", provider: "tripo", referenceKey: a.asset }],
      ["PUT", `/api/projects/${mine.project}/brief-draft`, {
        baseVersion: 0, mutationId: "draft-other", brief: "x", discipline: null, references: [{ kind: "asset", key: a.asset }],
      }],
      ["PUT", `/api/projects/${mine.project}/brief-draft`, {
        baseVersion: 0, mutationId: "draft-other", brief: "x", discipline: null, references: [{ kind: "file", fileId: a.file }],
      }],
    ];
    const accepted: string[] = [];
    for (const [method, path, body] of probes) {
      const res = await send(path, json(method, body), bob);
      expect(await leaks(res.clone()), `${path} ${JSON.stringify(body)}`).toEqual([]);
      // A crash or an unavailable service is not a refusal.
      if (res.status < 400 || res.status >= 500) accepted.push(`${method} ${path} ${JSON.stringify(body)}: ${res.status} ${await res.text()}`);
    }
    expect(accepted).toEqual([]);
    expect(await stored()).toEqual(before);
    expect(queued).toEqual([]);
    expect((await getScene(bob, mine.scene)).revision).toBe(revision);
  });

  it("cannot pull the owner's bytes through an asset key in an own scene", async () => {
    const scene = await createScene(bob, { title: "Borrowed key" });
    const object = primitive("platform", "borrowed");
    expect((await edit(bob, scene.id, [{ type: "add", object }])).status).toBe(200);
    const { revision } = await getScene(bob, scene.id);
    for (const init of [
      json("POST", { baseRevision: revision, ops: [{ type: "add", object: { ...object, id: "second", asset: a.mesh } }] }),
      json("POST", { baseRevision: revision, ops: [{ type: "set asset", id: "borrowed", asset: a.mesh }] }),
    ]) {
      const res = await send(`/api/scenes/${scene.id}/ops`, init, bob);
      expect(res.status).toBe(400);
      expect(await leaks(res)).toEqual([]);
    }
    const replaced = await send(`/api/scenes/${scene.id}`, json("PUT", { baseRevision: revision, objects: [{ ...object, asset: a.mesh }] }), bob);
    expect(replaced.status).toBe(400);
    expect((await getScene(bob, scene.id)).revision).toBe(revision);

    // A take stored with such a key anyway (an old or damaged record) still yields nothing.
    const take = await ok(await send(`/api/scenes/${scene.id}/takes`, json("POST", { name: "Borrowed" }), bob), "take");
    const row = await env.DB.prepare("SELECT snapshot FROM takes WHERE id = ?").bind(take.id).first<{ snapshot: string }>();
    const snapshot = JSON.parse(row!.snapshot) as { objects: { asset: string | null }[] };
    snapshot.objects[0].asset = a.mesh;
    await env.DB.prepare("UPDATE takes SET snapshot = ? WHERE id = ?").bind(JSON.stringify(snapshot), take.id).run();
    const link = await ok<{ token: string }>(
      await send(`/api/scenes/${scene.id}/review-links`, json("POST", { access: "view", takeId: take.id }), bob), "link");
    expect(await leaks(await send(`/api/review/${link.token}`))).toEqual([]);
    expect((await send(`/api/review/${link.token}/assets/${encodeURIComponent(a.mesh)}`)).status).toBe(404);
    const made = await send(`/api/scenes/${scene.id}/exports`, json("POST", { kind: "engine", options: { target: "ue5", takeId: take.id } }), bob);
    expect(await leaks(made.clone())).toEqual([]);
    expect(made.status).toBe(202);
    const { id } = (await made.json()) as { id: string };
    await runQueue();
    const { objects } = await env.BUCKET.list({ prefix: `users/${bob.id}/exports/${id}/` });
    expect(objects.length).toBeGreaterThan(0);
    for (const { key } of objects) {
      const bytes = new Uint8Array(await (await env.BUCKET.get(key))!.arrayBuffer());
      expect(bytes, key).not.toEqual(GLB);
      expect(new TextDecoder("latin1").decode(bytes), key).not.toContain(alice.id);
    }
  });
});

describe("media reads and duplicates", () => {
  it("applies the owner check to range, conditional and download reads", async () => {
    const paths = [`/api/assets/${a.asset}`, `/api/projects/${a.project}/files/${a.file}`, `/api/projects/${a.project}/files/${a.file}?download=1`];
    for (const path of paths) {
      const owner = await send(path, { headers: { Range: "bytes=0-7" } }, alice);
      expect(owner.status, path).toBe(206);
      expect(new Uint8Array(await owner.arrayBuffer())).toEqual(PNG.slice(0, 8));
      const etag = owner.headers.get("etag")!;
      const variants: Record<string, string>[] = [
        { Range: "bytes=0-7" }, { "If-None-Match": etag }, { "If-None-Match": "*" }, { Range: "bytes=0-7", "If-Range": etag },
      ];
      for (const headers of variants) {
        const other = await send(path, { headers }, bob);
        expect([403, 404], path).toContain(other.status);
        expect(other.headers.get("etag"), path).toBeNull();
        expect(await leaks(other), path).toEqual([]);
        expect((await send(path, { headers })).status, path).toBe(401);
      }
    }
  });

  it("keeps identical bytes in two projects, and in two accounts, separate", async () => {
    const second = (await createScene(alice, { title: `${MARK} second project` })).projectId;
    const files = [[alice, a.project], [alice, second], [bob, mine.project]] as const;
    const ids: string[] = [];
    for (const [user, project] of files) ids.push((await ok(await upload(user, project, NOTE), "upload")).id);
    expect(new Set(ids).size).toBe(1); // The id is the digest, so it reveals nothing by itself.
    const read = (user: TestUser, project: string) => send(`/api/projects/${project}/files/${ids[0]}`, {}, user);
    // The same digest under another account's project is still refused.
    expect((await read(bob, a.project)).status).toBe(404);
    expect((await read(alice, mine.project)).status).toBe(404);
    // Deleting one copy leaves the other two.
    expect((await send(`/api/projects/${a.project}/files/${ids[0]}`, { method: "DELETE" }, alice)).status).toBe(204);
    expect((await read(alice, a.project)).status).toBe(404);
    expect((await read(alice, second)).status).toBe(200);
    expect((await read(bob, mine.project)).status).toBe(200);
    // Deleting the whole second project leaves the other account's copy.
    expect((await send(`/api/projects/${second}`, { method: "DELETE" }, alice)).status).toBe(204);
    expect((await read(alice, second)).status).toBe(404);
    expect((await read(bob, mine.project)).status).toBe(200);
  });

  it("stops a cached read when the session ends", async () => {
    const session = await registerUser("matrix-leaving@example.test");
    const asset = await ok<{ key: string }>(await send("/api/assets", { method: "POST", headers: { "Content-Type": "image/png" }, body: PNG }, session), "asset");
    const first = await send(`/api/assets/${asset.key}`, {}, session);
    const cached = { headers: { "If-None-Match": first.headers.get("etag")! } };
    await first.arrayBuffer();
    expect((await send(`/api/assets/${asset.key}`, cached, session)).status).toBe(304);
    expect((await send("/api/logout", json("POST", {}), session)).status).toBeLessThan(400);
    expect((await send(`/api/assets/${asset.key}`, cached, session)).status).toBe(401);
  });
});

describe("a review link", () => {
  const open = async (over: object = {}) =>
    (await ok<{ link: { id: string }; token: string }>(
      await send(`/api/scenes/${a.scene}/review-links`, json("POST", { access: "comment", takeId: a.take, ...over }), alice), "link"));
  const reads = (token: string) => [`/api/review/${token}`, `/api/review/${token}/comments`];
  async function firstAsset(token: string) {
    const page = await (await send(`/api/review/${token}`)).text();
    expect(page).not.toContain(`users/${alice.id}`);
    const { scene } = JSON.parse(page) as { scene: { objects: { id: string; asset: string | null }[] } };
    const ref = scene.objects.find((o) => o.id === "statue")!.asset!;
    const res = await send(`/api/review/${token}/assets/${ref}`);
    expect(res.status).toBe(200);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(GLB);
    return { path: `/api/review/${token}/assets/${ref}`, etag: res.headers.get("etag")! };
  }

  it("shows its take without a storage key, and nothing outside it", async () => {
    const { token } = await open();
    await firstAsset(token);
    // The owner's other uploads are not in the take, so the link cannot read them.
    for (const key of [a.asset, `users/${alice.id}/projects/${a.project}/files/${a.file}`]) {
      const res = await send(`/api/review/${token}/assets/${encodeURIComponent(key)}`);
      expect(res.status).toBe(404);
      expect(await leaks(res)).toEqual([]);
    }
  });

  it.each(["expired", "revoked"] as const)("that is %s while open stops every read, cached preview and write", async (how) => {
    const { link, token } = await open();
    const asset = await firstAsset(token);
    const cached = { headers: { "If-None-Match": asset.etag } };
    expect((await send(asset.path, cached)).status).toBe(304);
    if (how === "revoked") expect((await send(`/api/review-links/${link.id}`, { method: "DELETE" }, alice)).status).toBeLessThan(300);
    else await env.DB.prepare("UPDATE review_links SET expires_at = ? WHERE id = ?").bind(new Date(Date.now() - 1000).toISOString(), link.id).run();
    const comments = await env.DB.prepare("SELECT COUNT(*) AS n FROM review_comments").first("n");
    for (const [path, init] of [
      ...reads(token).map((p) => [p] as [string]), [asset.path], [asset.path, cached],
      [`/api/review/${token}/comments`, json("POST", { authorName: "Guest", body: "late" })],
      [`/api/review/${token}/decision`, json("POST", { decision: "approved", reviewerName: "Guest" })],
    ] as [string, RequestInit?][]) {
      const res = await send(path, init);
      expect([403, 404, 410], `${path}: ${res.status}`).toContain(res.status);
      expect(await leaks(res), path).toEqual([]);
    }
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM review_comments").first("n")).toBe(comments);
  });
});

/** Recently deleted (#353): hidden from everyone, its owner included, until it is restored. */
const KEPT = ["projects", "scenes", "takes", "review_links", "review_comments", "project_chats", "chat_messages", "breakdowns", "tasks"];
describe.each([["project", () => `/api/projects/${a.project}`], ["scene", () => `/api/scenes/${a.scene}`]] as const)("a deleted %s", (kind, path) => {
  // Records that belong to the account, not to the project or scene, and the way back.
  const apart = (route: string) => /\/api\/(billing|tasks|sprints|tokens|assets|deleted)\//.test(route) ||
    // Like a token, a connection can always be taken back.
    route === "DELETE /api/connections/:id" ||
    // The fixture's receipt is for another scene of the same project, and a work session outlives its scene.
    (kind === "scene" && /\/api\/(projects|chats|breakdowns|scene-creations|sessions)\//.test(route));
  it("answers its owner as unknown on every route, link and token, shows in no list, and comes back whole", async () => {
    const reads = routesOf("owner").filter((r) => r.startsWith("GET ") && !apart(r) && !r.endsWith("/live"));
    const statuses = async () => Promise.all(reads.map(async (r) => `${r}: ${(await send(...ownerRequest(r, a), alice)).status}`));
    const before = await statuses();
    const rows = (await stored()).rows;
    expect((await send(path(), { method: "DELETE", headers: { Origin: TEST_ORIGIN } }, alice)).status).toBe(204);

    const hidden = await stored(), wrong: string[] = [];
    for (const route of routesOf("owner").filter((r) => !apart(r))) {
      const res = await send(...ownerRequest(route, a), alice);
      const status = res.status, text = await res.text();
      // A creation receipt is the account's own. "Not found" there means nothing was saved, which
      // would be untrue (#543), so it says deleted, and nothing else.
      if (route === "GET /api/scene-creations/:id" && status === 200 && text === '{"state":"deleted"}') continue;
      if (status !== 404 || text.includes(MARK)) wrong.push(`${route}: ${status} ${text.slice(0, 120)}`);
    }
    // What belongs to the account still answers, without naming what is deleted. A token or a
    // connection names its scene still, so that it can be recognised and revoked. A work session stays,
    // and names its scene until that is deleted for good.
    // An export holds everything that is still stored, and marks what is deleted.
    const naming = ["GET /api/deleted", "GET /api/tokens", "GET /api/connections", ...(kind === "scene" ? ["GET /api/sessions"] : [])];
    for (const route of routesOf("session").filter((r) => r.startsWith("GET ") && !r.startsWith("GET /api/account/export") && !naming.includes(r))) {
      const res = await send(`${split(route).path}?sceneId=${a.scene}&scene=${a.scene}${kind === "project" ? `&projectId=${a.project}` : ""}`, {}, alice);
      const text = await res.text();
      const named = [a.scene, ...(kind === "project" ? [a.project] : [])].filter((id) => text.includes(id));
      if (named.length || res.status >= 500) wrong.push(`${route}: ${res.status} names ${named.join(", ")}: ${text.slice(0, 300)}`);
    }
    for (const p of [`/api/review/${a.linkToken}`, `/api/review/${a.linkToken}/comments`]) {
      const res = await send(p);
      if (res.status < 400 || (await res.text()).includes(MARK)) wrong.push(`${p}: ${res.status}`);
    }
    const mcp = await send("/api/mcp", { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${a.secret}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_scene", arguments: { sceneId: a.scene } } }) });
    if ((await mcp.text()).includes(MARK)) wrong.push(`mcp: ${mcp.status}`);
    expect(wrong).toEqual([]);
    const after = await stored();
    expect(after.objects).toEqual(hidden.objects);
    for (const table of KEPT) expect(after.rows[table], table).toEqual(hidden.rows[table]);

    expect(await (await send("/api/deleted", {}, bob)).json()).toMatchObject({ items: [] });
    expect((await send(`/api/deleted/${kind}s/${kind === "project" ? a.project : a.scene}/restore`, json("POST", {}), bob)).status).toBe(404);
    expect(await (await send("/api/deleted", {}, alice)).json()).toMatchObject({ items: expect.arrayContaining([expect.objectContaining({ kind, id: kind === "project" ? a.project : a.scene })]) });
    for (let twice = 0; twice < 2; twice++)
      expect((await send(`/api/deleted/${kind}s/${kind === "project" ? a.project : a.scene}/restore`, json("POST", {}), alice)).status).toBe(204);
    expect(await statuses()).toEqual(before);
    const back = (await stored()).rows;
    // Queued work was stopped; everything else is as it was.
    for (const table of KEPT)
      expect(back[table], table).toEqual(rows[table]);
    expect((await send(`/api/review/${a.linkToken}`)).status).toBe(200);
    // It asks every route several times, so it grows with them. A busy CI machine took 5.2 s.
  }, 20_000);
});

describe("the owner, with the same requests", () => {
  it("writes nothing for a transformation still queued when its scene is deleted", async () => {
    const scene = await createScene(alice, { title: MARK });
    expect((await edit(alice, scene.id, [{ type: "add", object: primitive("platform", "deck") }])).status).toBe(200);
    const { id } = await ok(await send(`/api/scenes/${scene.id}/exports`, json("POST", { kind: "engine", options: { target: "ue5" } }), alice), "export");
    expect(queued.length).toBeGreaterThan(0);
    expect((await send(`/api/scenes/${scene.id}`, { method: "DELETE" }, alice)).status).toBeLessThan(300);
    await runQueue();
    expect((await env.BUCKET.list({ prefix: `users/${alice.id}/exports/${id}/` })).objects).toEqual([]);
    expect((await send(`/api/exports/${id}`, {}, alice)).status).toBe(404);
  });

  // The owner may still meet a later stop (no provider configured, a stale revision); what matters is
  // that it is a different answer from the second user's. Last: it changes and then deletes the fixture.
  it("is never given the second user's refusal", async () => {
    expect(refusals.size).toBe(routesOf("owner").length);
    const last = ["DELETE /api/sessions/:id", "DELETE /api/scenes/:id", "DELETE /api/projects/:id"];
    const rank = (r: string) => (/^(GET|HEAD) /.test(r) ? 0 : last.includes(r) ? 4 + last.indexOf(r) : r.startsWith("DELETE ") ? 3 : r === "PUT /api/scenes/:id" ? 2 : 1);
    const wrong: string[] = [];
    for (const route of routesOf("owner").sort((x, y) => rank(x) - rank(y))) {
      const now = await send(`/api/scenes/${a.scene}`, {}, alice);
      const revision = now.status === 200 ? ((await now.json()) as { revision: number }).revision : 0;
      const got = await answer(await send(...ownerRequest(route, a, revision), alice));
      if (got === refusals.get(route) || /^(401|403|500)/.test(got)) wrong.push(`${route}: ${got}`);
    }
    expect(wrong).toEqual([]);
    // Two requests for every owner route. CI took 1.4 to 4.0 s, and once over 5 s: docs/ci.md ("Worker test phases").
  }, 15_000);
});
