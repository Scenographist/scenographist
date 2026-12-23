/**
 * The build identity a deployment exposes (#474).
 *
 * `vite build` seals the client build: it hashes the entry script that
 * `index.html` loads, writes `<meta name="scenographist-build">` into the shell
 * and writes `build.json` next to it. Workers Static Assets serves both, so
 *
 *   GET /build.json  ->  { contract, buildId, entry, entrySha256 }
 *
 * is the deployed build's public version field. The Worker and its assets are
 * one deployed version, so the file identifies the whole deployment. The
 * runtime smoke compares it, the shell and the served entry script with the
 * local `dist/public/build.json` of the build that was deployed.
 *
 * The build id is `SCENOGRAPHIST_BUILD_ID` when set (for example a commit),
 * otherwise 16 hex characters derived from the shell and the entry digest: the
 * same sources give the same id, and any change to the bundle changes it.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildRelease } from "./release-build";
import { RELEASE_CONTRACT } from "../../shared/release";

export const BUILD_CONTRACT = "scenographist.build/v1";
export const BUILD_FILE = "build.json";
export const BUILD_META = "scenographist-build";
const BUILD_ID = /^[A-Za-z0-9._-]{1,64}$/;
const SHA256 = /^[0-9a-f]{64}$/;

export interface BuildManifest {
  contract: typeof BUILD_CONTRACT;
  buildId: string;
  /** Root-relative path of the entry script the shell loads. */
  entry: string;
  entrySha256: string;
}

export const sha256Hex = (data: Uint8Array | string) =>
  createHash("sha256").update(data).digest("hex");

function attributes(tag: string): Map<string, string> {
  const out = new Map<string, string>();
  // Array.from: the root tsconfig (no ES target) also compiles this file through vite.config.ts.
  Array.from(tag.matchAll(/([a-zA-Z-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'))?/g)).forEach((m) =>
    out.set(m[1].toLowerCase(), m[2] ?? m[3] ?? ""),
  );
  return out;
}

/** What an application shell says about itself; null fields when it is not one. */
export function describeShell(source: string) {
  // Markup inside an HTML comment is not part of the page (an unclosed comment runs to the end).
  const html = source.replace(/<!--[\s\S]*?(?:-->|$)/g, "");
  const scripts = Array.from(html.matchAll(/<script\b([^>]*)>/gi))
    .map((m) => attributes(m[1]))
    .filter((a) => a.get("type") === "module" && a.get("src"))
    .map((a) => a.get("src")!);
  const meta = Array.from(html.matchAll(/<meta\b([^>]*)>/gi))
    .map((m) => attributes(m[1]))
    .find((a) => a.get("name") === BUILD_META);
  return {
    /** The element React mounts into. */
    mount: /<div\b[^>]*\bid\s*=\s*["']root["']/i.test(html),
    /** The one module script the shell loads, or null when there is none or several. */
    entry: scripts.length === 1 ? scripts[0] : null,
    buildId: meta?.get("content") || null,
  };
}

/** A manifest of this contract with well-formed fields, or an error that names no content. */
export function parseBuildManifest(value: unknown): BuildManifest {
  const v = value as Partial<BuildManifest> | null;
  if (
    !v ||
    typeof v !== "object" ||
    v.contract !== BUILD_CONTRACT ||
    typeof v.buildId !== "string" ||
    !BUILD_ID.test(v.buildId) ||
    typeof v.entry !== "string" ||
    !/^\/[^/\\?#][^\\?#]*$/.test(v.entry) ||
    typeof v.entrySha256 !== "string" ||
    !SHA256.test(v.entrySha256)
  )
    throw new Error("Invalid build manifest");
  return { contract: BUILD_CONTRACT, buildId: v.buildId, entry: v.entry, entrySha256: v.entrySha256 };
}

export function readBuildManifest(file: string): BuildManifest {
  return parseBuildManifest(JSON.parse(readFileSync(file, "utf8")));
}

/**
 * Seal a finished client build in `outDir`: write the build id into the shell
 * and write build.json. Sealing the same directory again gives the same result.
 */
export function sealBuild(outDir: string, requestedId = process.env.SCENOGRAPHIST_BUILD_ID): BuildManifest {
  const shellPath = join(outDir, "index.html");
  const meta = new RegExp(`<meta name="${BUILD_META}"[^>]*>`, "g");
  const html = readFileSync(shellPath, "utf8").replace(meta, "");
  const shell = describeShell(html);
  if (!shell.mount || !shell.entry || !shell.entry.startsWith("/") || shell.entry.startsWith("//"))
    throw new Error("The client build has no single root-relative module entry script to seal.");
  const entryPath = join(outDir, ...shell.entry.split("/").filter(Boolean));
  if (!existsSync(entryPath)) throw new Error("The entry script named by the shell is not in the build.");
  const entrySha256 = sha256Hex(readFileSync(entryPath));
  if (requestedId !== undefined && requestedId !== "" && !BUILD_ID.test(requestedId))
    throw new Error("SCENOGRAPHIST_BUILD_ID must be 1-64 characters of letters, digits, dot, underscore or hyphen.");
  const buildId = requestedId || sha256Hex(`${html}\n${entrySha256}`).slice(0, 16);
  const manifest: BuildManifest = { contract: BUILD_CONTRACT, buildId, entry: shell.entry, entrySha256 };
  if (!/<\/head>/i.test(html)) throw new Error("The shell has no head element for the build id.");
  writeFileSync(shellPath, html.replace(/<\/head>/i, `<meta name="${BUILD_META}" content="${buildId}"></head>`));
  writeFileSync(join(outDir, BUILD_FILE), `${JSON.stringify(manifest, null, 2)}\n`);
  writeFileSync(join(outDir, "release.json"), `${JSON.stringify({contract:RELEASE_CONTRACT,release:{...buildRelease("frontend"),artifactId:buildId}},null,2)}\n`);
  return manifest;
}

/** Vite plugin: seal the build once its files are written. */
export function buildManifestPlugin() {
  return {
    name: "scenographist-build-manifest",
    apply: "build" as const,
    writeBundle(options: { dir?: string }) {
      if (options.dir) sealBuild(options.dir);
    },
  };
}
