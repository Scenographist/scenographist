/**
 * Links to handoff packages (#1096). See services/export/links.ts.
 *
 * Owner routes (404 to anyone else):
 *   POST   /api/exports/:id/links            create; the secret is answered once
 *   GET    /api/exports/:id/links            list, with download counts
 *   GET    /api/exports/:id/links/:linkId    one link's downloads
 *   DELETE /api/exports/:id/links/:linkId    revoke
 *
 * Recipient routes, by the secret in the path and never by a session:
 *   GET  /api/package-links/:token           what is in the package
 *   POST /api/package-links/:token/unlock    password -> short-lived pass
 *   GET  /api/package-links/:token/archive   the package as a ZIP
 *   GET  /api/package-links/:token/files/*   one file
 *   POST /api/package-links/:token/claims    record a check (#1097), when PACKAGE_RECIPIENT_CLAIMS is "on"
 */
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { createMiddleware } from "hono/factory";
import { z } from "zod";
import type { AppEnv, Env } from "../env";
import { claimRequestSchema } from "../../shared/export/package-receipt";
import { ApiError, tooManyRequests, unauthorized } from "../lib/errors";
import { verifyPassword } from "../lib/password";
import { verifySecrets } from "../lib/signingSecrets";
import { rateLimit } from "../middleware/rateLimit";
import { signGrant, verifyGrant } from "../review/grant";
import { contentType } from "../services/export/handler";
import {
  createLink, downloads, listLinks, MAX_LINK_HOURS, noLink, openLink, recordDownload, revokeLink, sharedPackage, sharingOn, type LinkRow,
} from "../services/export/links";
import { recorded } from "../services/export/receipt-index";
import { addClaim, claims, loadPackage } from "../services/export/receipts";
import { recordRevoked } from "../services/withdrawals";
import { packageArchive } from "./exports";
import { parseBody } from "./projects";

const app = new Hono<AppEnv>();
const owner = "/api/exports/:id/links", open = "/api/package-links/:token";
const noStore = createMiddleware<AppEnv>(async (c, next) => { await next(); c.header("Cache-Control", "private, no-store"); });
for (const path of [owner, `${owner}/*`, open, `${open}/*`]) app.use(path, noStore);

const newLinkSchema = z.object({
  receipt: z.number().int().positive().optional(),
  recipient: z.string().trim().min(1).max(200).optional(),
  /** No default: how long a link should last is the owner's to say each time. */
  expiresInHours: z.number().positive().max(MAX_LINK_HOURS),
  password: z.string().min(4).max(200).optional(),
}).strict();

app.post(owner, rateLimit("RL_GENERATION"), async (c) => {
  const { pkg } = await loadPackage(c.env, c.get("userId"), c.req.param("id"));
  if (!sharingOn(c.env)) throw new ApiError(503, "Links to packages are not turned on here.");
  return c.json(await createLink(c.env, pkg, await parseBody(await c.req.json().catch(() => null), newLinkSchema)), 201);
});
app.get(owner, async (c) => {
  const { pkg } = await loadPackage(c.env, c.get("userId"), c.req.param("id"));
  return c.json({ available: sharingOn(c.env), links: await listLinks(c.env, pkg.id) });
});
app.get(`${owner}/:linkId`, async (c) => {
  const { pkg } = await loadPackage(c.env, c.get("userId"), c.req.param("id")), linkId = c.req.param("linkId");
  const link = (await listLinks(c.env, pkg.id)).find((l) => l.id === linkId);
  if (!link) throw new ApiError(404, "Link not found");
  return c.json({ link, downloads: await downloads(c.env, link.id) });
});
app.delete(`${owner}/:linkId`, async (c) => {
  const { pkg } = await loadPackage(c.env, c.get("userId"), c.req.param("id"));
  const link = await revokeLink(c.env, pkg.id, c.req.param("linkId"));
  await recordRevoked(c.env, pkg.user_id, { kind: "package-link", id: link.id });
  return c.json({ link });
});

/**
 * The link in the path and the package it opens now, then its password when it
 * has one. In that order, a link that no longer works never asks for a password.
 */
async function admitted(c: Context<AppEnv>) {
  const link = await openLink(c.env, c.req.param("token")!), shared = await sharedPackage(c.env, link);
  // The pass names this link, so one for another link or a review does not fit.
  if (link.password_hash && !(await verifyGrant(verifySecrets(c.env), link.id, c.req.header("X-Package-Grant") ?? c.req.query("grant"))))
    throw new ApiError(401, "This package needs a password.", { passwordRequired: true });
  return { link, ...shared };
}
/** Guesses are counted for the link too, so many addresses cannot share them out. */
async function limitGuesses(env: Env, link: LinkRow) {
  if (env.RL_REVIEW_STRICT?.limit && !(await env.RL_REVIEW_STRICT.limit({ key: `package-link:${link.id}` })).success) throw tooManyRequests();
}

app.post(`${open}/unlock`, rateLimit("RL_REVIEW_STRICT"), bodyLimit({ maxSize: 4096 }), async (c) => {
  const link = await openLink(c.env, c.req.param("token"));
  const { password } = await parseBody(await c.req.json().catch(() => null), z.object({ password: z.string().min(1).max(200) }).strict());
  await limitGuesses(c.env, link);
  await sharedPackage(c.env, link);
  if (link.password_hash && !(await verifyPassword(password, link.password_hash))) throw unauthorized("That password is not right.");
  return c.json(await signGrant(c.env.SESSION_SECRET, link.id));
});

app.get(open, rateLimit("RL_REVIEW"), async (c) => {
  const { link, receipt, digest, pkg } = await admitted(c);
  return c.json({
    recipient: link.recipient, purpose: receipt.purpose, expiresAt: link.expires_at,
    pack: pkg.kind, target: receipt.target, units: receipt.units, limitations: receipt.limitations,
    receipt: { digest, issuedAt: receipt.issuedAt }, mayRecordChecks: claimsOn(c.env),
    files: receipt.files.map(({ path, bytes, sha256, format, units, fidelity }) => ({ path, bytes, sha256, format, units, fidelity })),
  });
});

app.get(`${open}/archive`, rateLimit("RL_REVIEW"), async (c) => {
  const { link, pkg, digests } = await admitted(c);
  // Checked before it is counted, so a package too large for a ZIP is not a download.
  const send = await packageArchive(c.env, pkg, digests);
  // Asking about the file is not downloading it.
  if (c.req.method === "HEAD") return send(true);
  await recordDownload(c.env, link, null);
  return send();
});

app.get(`${open}/files/*`, rateLimit("RL_REVIEW_ASSETS"), async (c) => {
  const { link, files, digests, receipt } = await admitted(c);
  const path = decodeURIComponent(new URL(c.req.url).pathname.replace(/^\/api\/package-links\/[^/]+\/files\//, ""));
  const file = receipt.files.some((f) => f.path === path) ? files.find((f) => f.path === path) : undefined;
  const object = file && await c.env.BUCKET.get(file.r2_key);
  // Replaced since its digest was compared, a moment ago.
  if (!object || object.version !== digests.get(path)?.version) throw noLink();
  const headers = {
    "Content-Type": contentType(path), "Content-Length": String(object.size),
    "Content-Disposition": `attachment; filename="${path.split("/").pop()}"`,
  };
  if (c.req.method === "HEAD") {
    await object.body.cancel();
    return new Response(null, { headers });
  }
  await recordDownload(c.env, link, path);
  return new Response(object.body, { headers });
});

/** Checks one link may record. */
export const MAX_LINK_CLAIMS = 20;
const claimsOn = (env: Env) => env.PACKAGE_RECIPIENT_CLAIMS === "on";
app.post(`${open}/claims`, rateLimit("RL_REVIEW_STRICT"), bodyLimit({ maxSize: 64 * 1024 }), async (c) => {
  if (!claimsOn(c.env)) throw noLink();
  const { link, pkg, receipt, digest } = await admitted(c);
  const request = await parseBody(await c.req.json().catch(() => null), claimRequestSchema);
  if ((await claims(c.env, pkg, link.receipt)).filter((x) => x.link?.id === link.id).length >= MAX_LINK_CLAIMS)
    throw new ApiError(409, `This link has already recorded ${MAX_LINK_CLAIMS} checks.`);
  const claim = await recorded(c.env, pkg, () => addClaim(c.env, pkg, { receipt, digest }, request, { id: link.id, recipient: link.recipient }));
  return c.json({ source: claim.source, recordedAt: claim.recordedAt }, 201);
});

export default app;
