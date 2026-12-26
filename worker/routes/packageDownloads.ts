/**
 * One package, or one published take (#1127), as a ZIP through a short-lived link (#1287). The signed link in
 * the path is the only credential; no session or token is read. Every use
 * checks again that the connection that asked for the link still holds the
 * export permission and reaches the scene, and that the package is still the
 * same account's. Anything else is the same 404.
 */
import { Hono } from "hono";
import type { AppEnv, Env } from "../env";
import { ApiError, notFound } from "../lib/errors";
import { readPackageLink, type PackageLink } from "../lib/packageDownloads";
import { verifySecrets } from "../lib/signingSecrets";
import { liveGrant } from "../services/mcp/access";
import { ownedScene } from "../services/scene";
import { requirePublication } from "../services/take-publish";
import { ownedPackage, packageArchive } from "./exports";
import { publicationArchive } from "./publications";

const gone = () => notFound("This download link has ended. Ask for a new one.");

async function allowed(env: Env, link: PackageLink, sceneId: string) {
  const grant = await liveGrant(env, link.userId, link.tokenId);
  if (!grant?.scopes.includes("export")) return false;
  const scene = await ownedScene(env.DB, sceneId, link.userId);
  return (!grant.sceneId || grant.sceneId === scene.id) && (!grant.projectId || grant.projectId === scene.project_id);
}

const packageDownloads = new Hono<AppEnv>();
packageDownloads.on(["GET", "HEAD"], "/api/package-downloads/:token", async (c) => {
  const link = await readPackageLink(verifySecrets(c.env), c.req.param("token"));
  if (!link) throw gone();
  try {
    const sceneId =
      link.kind === "export"
        ? (await ownedPackage(c.env.DB, link.id, link.userId)).scene_id
        : (await requirePublication(c.env, link.userId, link.id)).sceneId;
    if (!(await allowed(c.env, link, sceneId))) throw gone();
  } catch (e) {
    throw e instanceof ApiError ? gone() : e;
  }
  return (link.kind === "export" ? packageArchive : publicationArchive)(c.env, link.userId, link.id, c.req.method);
});

export default packageDownloads;
