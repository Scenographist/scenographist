/** Shared by the read-only browser checks of a served build: the right address, the right build, the right page. */
import assert from "node:assert/strict";
import { BUILD_FILE, describeShell, parseBuildManifest, sha256Hex } from "./build-manifest.ts";

export function targetOrigin(value) {
  const url = new URL(value);
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.username || url.password || url.pathname !== "/" || url.search || url.hash ||
    (url.protocol !== "https:" && !(url.protocol === "http:" && loopback))) {
    throw new Error("Use an HTTPS origin or a local loopback HTTP origin");
  }
  return url.origin;
}

function shellMatches(response, manifest, html, path, origin) {
  assert.equal(response?.url(), origin + path, `Unexpected navigation for ${path}`);
  assert.equal(response?.status(), 200, `The ${path} shell was unavailable`);
  assert.deepEqual(describeShell(html), { mount: true, entry: manifest.entry, buildId: manifest.buildId }, `Build mismatch on ${path}`);
}

export async function openBuildPage(page, origin, path, manifest) {
  const [entry, response] = await Promise.all([
    page.waitForResponse(res => res.url() === origin + manifest.entry && res.request().resourceType() === "script"),
    page.goto(origin + path, { waitUntil: "domcontentloaded" }),
  ]);
  assert.equal(entry.status(), 200, "The application entry script was unavailable");
  assert.equal(sha256Hex(await entry.body()), manifest.entrySha256, "The application entry script differs from the build manifest");
  shellMatches(response, manifest, await response.text(), path, origin);
}

export async function servedManifest(context, origin, expectedBuildId) {
  const response = await context.request.get(`${origin}/${BUILD_FILE}`, { maxRedirects: 0 });
  assert.equal(response.status(), 200, "The public build manifest was unavailable");
  const manifest = parseBuildManifest(await response.json());
  if (expectedBuildId) assert.equal(manifest.buildId, expectedBuildId, "The served build is not the requested build");
  return manifest;
}
