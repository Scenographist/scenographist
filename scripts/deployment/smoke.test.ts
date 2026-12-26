/**
 * Release smoke (#474) against a local stub server on 127.0.0.1. Each negative
 * control is a deployment that used to pass (healthy JSON, 401 for anonymous
 * projects, some HTML at the root) and must now fail with its own message.
 * Synthetic content only; nothing leaves the loopback interface.
 */
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { API_BUILD_HEADER, apiBuildStamp, releaseBuild, RELEASE_CONTRACT } from "../../shared/release";
import {
  BUILD_CONTRACT,
  describeShell,
  parseBuildManifest,
  sealBuild,
  sha256Hex,
  type BuildManifest,
} from "./build-manifest";
import { pageHeaders } from "./page-headers";
import { PAGE_HEADERS, SMOKE_MESSAGES, SmokeError, browserHydration, browserHydrationFor, parseSmokeArgs, smoke, type SmokeCode } from "./smoke";

const APP = 'document.getElementById("root").appendChild(document.createElement("main"));\n';
const OLD_APP = 'document.getElementById("root").appendChild(document.createElement("aside"));\n';
const THROWS = 'throw new Error("synthetic broken entry script");\n';
const INERT = "void 0;\n";
const MAINTENANCE = "<!doctype html><html><head><title>Maintenance</title></head><body><h1>Back soon</h1></body></html>";

const shellFor = (entry: string, buildId: string) =>
  `<!doctype html><html><head><meta name="scenographist-build" content="${buildId}"></head><body><div id="root"></div><script type="module" crossorigin src="${entry}"></script></body></html>`;
const manifestFor = (buildId: string, entry: string, code: string): BuildManifest => ({
  contract: BUILD_CONTRACT,
  buildId,
  entry,
  entrySha256: sha256Hex(code),
});

/** The build the operator deployed and expects to find. */
const EXPECTED = manifestFor("build-2026-12-13-b", "/assets/index-new.js", APP);
const FRONT_RELEASE = {...releaseBuild("frontend","a".repeat(40),"2026-12-15T00:00:00.000Z"),artifactId:EXPECTED.buildId};
const API_RELEASE = releaseBuild("api","b".repeat(40),"2026-12-15T00:00:00.000Z");

interface Deployment {
  schema?: string;
  environment: string;
  projectsStatus: number;
  stamps?: Record<string, string>;
  /** Served for the root and, like the SPA fallback, for every path with no file. */
  shell: string;
  /** Static files by path: [content type, body]. */
  files: Record<string, [string, string]>;
  /** Sent with the shell. */
  headers: Record<string, string>;
}
const correct = (code = APP): Deployment => {
  const manifest = manifestFor(EXPECTED.buildId, EXPECTED.entry, code);
  return {
    environment: "production",
    projectsStatus: 401,
    shell: shellFor(manifest.entry, manifest.buildId),
    headers: pageHeaders(),
    files: {
      "/release.json": ["application/json", JSON.stringify({contract:RELEASE_CONTRACT,release:FRONT_RELEASE})],
      "/api/release": ["application/json", JSON.stringify({contract:RELEASE_CONTRACT,release:API_RELEASE})],
      "/api/capabilities": ["application/json", JSON.stringify({contract:API_RELEASE.capabilityContract,checkedAt:"2026-12-15T00:00:00.000Z"})],
      "/build.json": ["application/json", JSON.stringify(manifest)],
      [manifest.entry]: ["text/javascript", code],
    },
  };
};

let server: Server;
let origin = "";
let deployment: Deployment = correct();
const methods: string[] = [];

before(async () => {
  server = createServer((req, res) => {
    methods.push(req.method ?? "");
    const path = new URL(req.url ?? "/", "http://stub.invalid").pathname;
    const send = (status: number, type: string, body: string) => {
      const stamp = deployment.stamps?.[path];
      res.writeHead(status, { "Content-Type": type, ...(stamp ? { [API_BUILD_HEADER]: stamp } : {}) });
      res.end(body);
    };
    if (path === "/api/health")
      return send(200, "application/json", JSON.stringify({ status: "ok", environment: deployment.environment, schema: deployment.schema, timestamp: "2026-12-13T00:00:00.000Z" }));
    const file = deployment.files[path];
    if (file) return send(200, file[0], file[1]);
    if (path.startsWith("/api/"))
      return send(deployment.projectsStatus, "application/json", JSON.stringify({ error: "Authentication required" }));
    for (const [name, value] of Object.entries(deployment.headers)) res.setHeader(name, value);
    return send(200, "text/html; charset=utf-8", deployment.shell);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("stub server has no port");
  origin = `http://127.0.0.1:${address.port}`;
});
after(async () => {
  await new Promise<void>((done) => server.close(() => done()));
});

const run = (d: Deployment, environment = "production", hydrate: Parameters<typeof smoke>[3] = {}) => {
  deployment = d;
  return smoke(origin, environment, fetch, { build: EXPECTED, hydrate: null, ...hydrate });
};
const failsWith = async (promise: Promise<unknown>, code: SmokeCode) => {
  await assert.rejects(promise, (error: unknown) => {
    assert(error instanceof SmokeError, `expected a SmokeError, got ${String(error)}`);
    assert.equal(error.code, code);
    assert.equal(error.message, SMOKE_MESSAGES[code]);
    return true;
  });
};

test("a correct deployment passes, with GET requests only", async () => {
  methods.length = 0;
  const result = await run(correct());
  assert.equal(result.releasePair?.state,"compatible");
  assert.deepEqual(result.releasePair?.frontend,FRONT_RELEASE);
  assert.deepEqual(result.releasePair?.api,API_RELEASE);
  assert.deepEqual(result, {
    releasePair: result.releasePair,
    health: true,
    unauthorized: true,
    spa: true,
    pageHeaders: Object.fromEntries(PAGE_HEADERS.map((name) => [name, pageHeaders()[name]])),
    buildId: true,
    asset: true,
    deepLink: true,
    hydration: "not-run",
  });
  assert.equal(methods.length, 9);
  assert(methods.every((m) => m === "GET"));
});

test("negative control: a page without its security headers fails as SMOKE_PAGE_HEADERS", async () => {
  await failsWith(run({ ...correct(), headers: {} }), "SMOKE_PAGE_HEADERS");
  for (const name of PAGE_HEADERS) {
    const { [name]: _, ...rest } = pageHeaders();
    await failsWith(run({ ...correct(), headers: rest }), "SMOKE_PAGE_HEADERS");
  }
  // A policy is there, but others may frame the page.
  const policy = pageHeaders()["Content-Security-Policy"].replace("frame-ancestors 'self'", "frame-ancestors *");
  await failsWith(run({ ...correct(), headers: { ...pageHeaders(), "Content-Security-Policy": policy } }), "SMOKE_PAGE_HEADERS");
});

test("negative control: a maintenance page at the root fails as SMOKE_SHELL", async () => {
  // Healthy JSON, 401 for anonymous projects, 200 text/html at the root: the old three assertions all held.
  await failsWith(run({ ...correct(), shell: MAINTENANCE }), "SMOKE_SHELL");
  // Still a maintenance page when the previous build's files are left in place.
  await failsWith(run({ ...correct(), shell: MAINTENANCE, files: correct().files }), "SMOKE_SHELL");
});

test("negative control: a stale bundle fails as SMOKE_STALE_BUNDLE", async () => {
  // The previous build's shell and entry are still served under the new build id.
  const old = manifestFor(EXPECTED.buildId, "/assets/index-old.js", OLD_APP);
  await failsWith(
    run({ ...correct(), shell: shellFor(old.entry, old.buildId), files: { "/build.json": ["application/json", JSON.stringify(old)], [old.entry]: ["text/javascript", OLD_APP] } }),
    "SMOKE_STALE_BUNDLE",
  );
  // Same entry name, older bytes (a cache that kept the previous file).
  const d = correct();
  d.files[EXPECTED.entry] = ["text/javascript", OLD_APP];
  await failsWith(run(d), "SMOKE_STALE_BUNDLE");
});

test("the shell must name the build's entry exactly, and so must the deployed manifest", async () => {
  // Same path and bytes, but another URL: only the entry comparison can see it.
  await failsWith(run({ ...correct(), shell: shellFor(`${EXPECTED.entry}?v=old`, EXPECTED.buildId) }), "SMOKE_STALE_BUNDLE");
  await failsWith(run({ ...correct(), shell: shellFor(`${EXPECTED.entry}#old`, EXPECTED.buildId) }), "SMOKE_STALE_BUNDLE");
  // The shell and the served bytes are right, but the deployed manifest names another entry.
  const d = correct();
  d.files["/build.json"] = ["application/json", JSON.stringify({ ...EXPECTED, entry: "/assets/index-other.js" })];
  await failsWith(run(d), "SMOKE_STALE_BUNDLE");
});

test("shell markup inside an HTML comment is not a shell", async () => {
  // A maintenance page that kept the old shell commented out, build meta included.
  const commented = `<!doctype html><html><head><meta name="scenographist-build" content="${EXPECTED.buildId}"></head><body><h1>Back soon</h1><!-- <div id="root"></div><script type="module" src="${EXPECTED.entry}"></script> --></body></html>`;
  await failsWith(run({ ...correct(), shell: commented }), "SMOKE_SHELL");
  assert.deepEqual(describeShell(commented), { mount: false, entry: null, buildId: EXPECTED.buildId });
  // An unclosed comment hides everything after it.
  assert.deepEqual(describeShell(`<html><head></head><body><!-- <div id="root"></div><script type="module" src="/a.js"></script>`), { mount: false, entry: null, buildId: null });
  // A comment elsewhere does not hide the real shell.
  assert.equal((await run({ ...correct(), shell: shellFor(EXPECTED.entry, EXPECTED.buildId).replace("<body>", "<body><!-- note -->") })).spa, true);
});

test("negative control: a broken script fails as SMOKE_BROKEN_SCRIPT", async () => {
  // The entry file is gone, so the SPA fallback answers 200 text/html for it.
  const missing = correct();
  delete missing.files[EXPECTED.entry];
  await failsWith(run(missing), "SMOKE_BROKEN_SCRIPT");
  const wrongType = correct();
  wrongType.files[EXPECTED.entry] = ["text/plain", APP];
  await failsWith(run(wrongType), "SMOKE_BROKEN_SCRIPT");
  const empty = correct();
  empty.files[EXPECTED.entry] = ["text/javascript", ""];
  await failsWith(run(empty), "SMOKE_BROKEN_SCRIPT");
});

test("negative control: the wrong build id fails as SMOKE_BUILD_ID", async () => {
  const other = manifestFor("build-2026-12-12-a", EXPECTED.entry, APP);
  await failsWith(
    run({ ...correct(), shell: shellFor(other.entry, other.buildId), files: { ...correct().files, "/build.json": ["application/json", JSON.stringify(other)] } }),
    "SMOKE_BUILD_ID",
  );
  // No build manifest at all: the fallback shell answers for /build.json.
  const none = correct();
  delete none.files["/build.json"];
  await failsWith(run(none), "SMOKE_BUILD_ID");
  // The manifest names the build but the shell is another build's.
  await failsWith(run({ ...correct(), shell: shellFor(EXPECTED.entry, "build-2026-12-12-a") }), "SMOKE_BUILD_ID");
});

test("negative control: the wrong environment fails as SMOKE_ENVIRONMENT", async () => {
  await failsWith(run({ ...correct(), environment: "development" }), "SMOKE_ENVIRONMENT");
  await failsWith(run(correct(), "preview"), "SMOKE_ENVIRONMENT");
});

test("a database without this Worker's migrations fails as SMOKE_SCHEMA, and an earlier Worker's silence does not", async () => {
  await failsWith(run({ ...correct(), schema: "behind" }), "SMOKE_SCHEMA");
  for (const schema of ["current", "unknown", undefined]) assert.equal((await run({ ...correct(), schema })).health, true);
});

test("each negative control has its own message", () => {
  const codes: SmokeCode[] = ["SMOKE_SHELL", "SMOKE_STALE_BUNDLE", "SMOKE_BROKEN_SCRIPT", "SMOKE_BUILD_ID", "SMOKE_ENVIRONMENT"];
  assert.equal(new Set(codes.map((c) => SMOKE_MESSAGES[c])).size, codes.length);
});

test("an anonymous API that answers 200 fails as SMOKE_ANONYMOUS_API", async () => {
  await failsWith(run({ ...correct(), projectsStatus: 200 }), "SMOKE_ANONYMOUS_API");
});

test("the expected build is required: the smoke cannot run without it", async () => {
  deployment = correct();
  await failsWith(smoke(origin, "production", fetch), "SMOKE_EXPECTED_BUILD");
  await failsWith(smoke(origin, "production", fetch, { build: { ...EXPECTED, entrySha256: "not-a-digest" } }), "SMOKE_EXPECTED_BUILD");
});

test("a deep link that is not this build's shell fails as SMOKE_DEEP_LINK", async () => {
  const d = correct();
  d.files["/projects"] = ["text/html", MAINTENANCE];
  await failsWith(run(d), "SMOKE_DEEP_LINK");
});

test("hydration: mounted passes; not mounted, a page error or another build fails", async () => {
  const seen: string[] = [];
  const probe = (answer: { mounted: boolean; errors: number; buildId: string | null }) => ({
    hydrate: async (url: URL) => {
      seen.push(url.pathname);
      return answer;
    },
  });
  assert.equal((await run(correct(), "production", probe({ mounted: true, errors: 0, buildId: EXPECTED.buildId }))).hydration, "passed");
  assert.deepEqual(seen, ["/projects"]);
  await failsWith(run(correct(), "production", probe({ mounted: false, errors: 0, buildId: EXPECTED.buildId })), "SMOKE_NOT_HYDRATED");
  await failsWith(run(correct(), "production", probe({ mounted: false, errors: 1, buildId: EXPECTED.buildId })), "SMOKE_BROKEN_SCRIPT");
  await failsWith(run(correct(), "production", probe({ mounted: true, errors: 0, buildId: "build-2026-12-12-a" })), "SMOKE_BUILD_ID");
  // Something was rendered, but the page also threw: not a working build.
  await failsWith(run(correct(), "production", probe({ mounted: true, errors: 5, buildId: EXPECTED.buildId })), "SMOKE_BROKEN_SCRIPT");
});

test("leaving hydrate out does not skip hydration: only an explicit null does", async () => {
  // No usable browser for this call, so the default probe must fail loudly instead of reporting not-run.
  const saved = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH = join(tmpdir(), "scenographist-no-such-chromium");
  try {
    deployment = correct();
    await failsWith(smoke(origin, "production", fetch, { build: EXPECTED }), "SMOKE_HYDRATION_UNAVAILABLE");
    await failsWith(smoke(origin, "production", fetch, { build: EXPECTED, hydrate: undefined }), "SMOKE_HYDRATION_UNAVAILABLE");
  } finally {
    if (saved === undefined) delete process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
    else process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH = saved;
  }
  assert.equal((await smoke(origin, "production", fetch, { build: EXPECTED, hydrate: null })).hydration, "not-run");
});

// A real browser: Chromium for Playwright must be installed. With
// SCENOGRAPHIST_SMOKE_HYDRATE=1 (CI) these always run, and fail when no browser
// starts. Elsewhere they are skipped where PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
// names no Chromium, and say so; the mapping above is still covered with a stand-in probe.
const chromiumPath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
const noBrowser =
  process.env.SCENOGRAPHIST_SMOKE_HYDRATE === "1" || (chromiumPath && existsSync(chromiumPath))
    ? false
    : "no Chromium at PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH and SCENOGRAPHIST_SMOKE_HYDRATE is not 1";
const servedWith = (code: string): { d: Deployment; build: BuildManifest } => {
  const build = manifestFor(EXPECTED.buildId, EXPECTED.entry, code);
  return { d: correct(code), build };
};

test("browser: the deep link of a correct deployment hydrates", { skip: noBrowser }, async () => {
  const { d, build } = servedWith(APP);
  deployment = d;
  methods.length = 0;
  const result = await smoke(origin, "production", fetch, { build, hydrate: browserHydration });
  assert.equal(result.hydration, "passed");
  assert(methods.every((m) => m === "GET"));
});

test("browser negative control: an entry script with the right digest that throws fails as SMOKE_BROKEN_SCRIPT", { skip: noBrowser }, async () => {
  // Every static check passes: the served bytes are exactly the expected build's.
  const { d, build } = servedWith(THROWS);
  deployment = d;
  assert.equal((await smoke(origin, "production", fetch, { build, hydrate: null })).asset, true);
  await failsWith(smoke(origin, "production", fetch, { build, hydrate: browserHydrationFor(3_000) }), "SMOKE_BROKEN_SCRIPT");
});

test("browser negative control: an entry script that mounts nothing fails as SMOKE_NOT_HYDRATED", { skip: noBrowser, timeout: 60_000 }, async () => {
  const { d, build } = servedWith(INERT);
  deployment = d;
  await failsWith(smoke(origin, "production", fetch, { build, hydrate: browserHydrationFor(3_000) }), "SMOKE_NOT_HYDRATED");
});

test("browser negative control: an entry script that renders and then throws fails as SMOKE_BROKEN_SCRIPT", { skip: noBrowser }, async () => {
  const { d, build } = servedWith(APP + THROWS);
  deployment = d;
  await failsWith(smoke(origin, "production", fetch, { build, hydrate: browserHydrationFor(3_000) }), "SMOKE_BROKEN_SCRIPT");
});

test("browser negative control: an application mounted into a hidden #root fails as SMOKE_NOT_HYDRATED", { skip: noBrowser, timeout: 60_000 }, async () => {
  // A maintenance page that kept a hidden mount element and the module script: every static check passes.
  const { d, build } = servedWith(APP);
  d.shell = d.shell.replace('<div id="root">', '<h1>Back soon</h1><div id="root" hidden>');
  deployment = d;
  assert.equal((await smoke(origin, "production", fetch, { build, hydrate: null })).deepLink, true);
  await failsWith(smoke(origin, "production", fetch, { build, hydrate: browserHydrationFor(3_000) }), "SMOKE_NOT_HYDRATED");
});

test("command line: prints the failing check's own code, and says when hydration was left out", async () => {
  const dir = mkdtempSync(join(tmpdir(), "scenographist-smoke-cli-"));
  try {
    const buildFile = join(dir, "build.json");
    writeFileSync(buildFile, JSON.stringify(EXPECTED));
    // Asynchronous, so this process's stub server can answer the child.
    const cli = (...args: string[]) =>
      new Promise<{ status: number | null; stdout: string; stderr: string }>((done) => {
        const child = spawn(process.execPath, ["--import", "tsx", join(import.meta.dirname, "smoke.ts"), ...args], { cwd: join(import.meta.dirname, "../..") });
        let stdout = "", stderr = "";
        child.stdout.on("data", (c) => (stdout += c));
        child.stderr.on("data", (c) => (stderr += c));
        child.once("close", (status) => done({ status, stdout, stderr }));
      });
    deployment = correct();
    const passed = await cli(origin, "production", "--build", buildFile, "--static-only");
    assert.equal(passed.status, 0, passed.stderr);
    assert.match(passed.stdout, /structural checks passed for build build-2026-12-13-b/);
    assert.doesNotMatch(passed.stdout, /paired smoke passed/);
    const apiFile = join(dir, "api.json");
    writeFileSync(apiFile, JSON.stringify({ contract: RELEASE_CONTRACT, release: API_RELEASE }));
    writeFileSync(join(dir, "release.json"), JSON.stringify({ contract: RELEASE_CONTRACT, release: FRONT_RELEASE }));
    stampDeployment(API_RELEASE);
    const staticPair = await cli(origin, "production", "--build", buildFile, "--api-release", apiFile, "--static-only");
    assert.equal(staticPair.status, 1);
    assert.doesNotMatch(staticPair.stdout, /paired smoke passed/);
    assert.match(passed.stdout, /Hydration was NOT run \(--static-only\)/);
    deployment = { ...correct(), shell: MAINTENANCE };
    const maintenance = await cli(origin, "production", "--build", buildFile, "--static-only");
    assert.equal(maintenance.status, 1);
    assert.match(maintenance.stderr, /^ERROR SMOKE_SHELL: The root is not the application shell/);
    deployment = { ...correct(), environment: "development" };
    const environment = await cli(origin, "production", "--build", buildFile, "--static-only");
    assert.equal(environment.status, 1);
    assert.match(environment.stderr, /^ERROR SMOKE_ENVIRONMENT: /);
    // No readable build.json: refused before any request.
    methods.length = 0;
    const noBuild = await cli(origin, "production", "--build", join(dir, "missing.json"), "--static-only");
    assert.equal(noBuild.status, 1);
    assert.match(noBuild.stderr, /^ERROR SMOKE_EXPECTED_BUILD: /);
    assert.equal(methods.length, 0);
    const usage = await cli(origin, "production", "--remote");
    assert.equal(usage.status, 1);
    assert.match(usage.stderr, /^ERROR SMOKE: /);
    for (const r of [passed, maintenance, environment, noBuild, usage]) assert.doesNotMatch(r.stdout + r.stderr, /127\.0\.0\.1|Back soon/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  assert.deepEqual(parseSmokeArgs(["https://app.example.test", "preview", "--build", "x.json", "--static-only"]), {
    origin: "https://app.example.test",
    environment: "preview",
    buildFile: "x.json",
    staticOnly: true,
  });
  assert.equal(parseSmokeArgs(["https://app.example.test"]).staticOnly, false);
  assert.throws(() => parseSmokeArgs(["https://app.example.test", "--no-such-flag"]));
});

test("sealing a build writes the id into the shell and build.json with the entry's SHA-256", () => {
  const dir = mkdtempSync(join(tmpdir(), "scenographist-build-seal-"));
  try {
    mkdirSync(join(dir, "assets"));
    writeFileSync(join(dir, "assets/index-abc.js"), APP);
    writeFileSync(join(dir, "index.html"), '<!doctype html><html><head><title>t</title></head><body><div id="root"></div><script type="module" crossorigin src="/assets/index-abc.js"></script></body></html>');
    const sealed = sealBuild(dir, "");
    assert.match(sealed.buildId, /^[0-9a-f]{16}$/);
    assert.equal(sealed.entry, "/assets/index-abc.js");
    assert.equal(sealed.entrySha256, sha256Hex(APP));
    assert.deepEqual(parseBuildManifest(JSON.parse(readFileSync(join(dir, "build.json"), "utf8"))), sealed);
    assert.deepEqual(describeShell(readFileSync(join(dir, "index.html"), "utf8")), { mount: true, entry: sealed.entry, buildId: sealed.buildId });
    // Sealing again changes nothing; a changed bundle changes the id; an explicit id is used as given.
    assert.deepEqual(sealBuild(dir, ""), sealed);
    assert.equal(readFileSync(join(dir, "index.html"), "utf8").match(/scenographist-build/g)?.length, 1);
    writeFileSync(join(dir, "assets/index-abc.js"), OLD_APP);
    assert.notEqual(sealBuild(dir, "").buildId, sealed.buildId);
    assert.equal(sealBuild(dir, "commit-0123abc").buildId, "commit-0123abc");
    assert.throws(() => sealBuild(dir, "not a valid id"));
    writeFileSync(join(dir, "index.html"), MAINTENANCE);
    assert.throws(() => sealBuild(dir, ""), /no single root-relative module entry/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  assert.deepEqual(describeShell(MAINTENANCE), { mount: false, entry: null, buildId: null });
});

test('an incompatible API refuses with both allowlisted release records, while missing attribution is explicit',async()=>{
  const mixed=correct();mixed.files['/api/release']=['application/json',JSON.stringify({contract:RELEASE_CONTRACT,release:{...API_RELEASE,apiContract:'scenographist.api/v2'}})];
  await assert.rejects(run(mixed),(error:unknown)=>{assert(error instanceof SmokeError);assert.equal(error.code,'SMOKE_RELEASE_PAIR');assert.equal(error.releasePair?.frontend.artifactId,FRONT_RELEASE.artifactId);assert.equal(error.releasePair?.api.artifactId,API_RELEASE.artifactId);return true;});
  const missing=correct();delete missing.files['/api/release'];
  assert.equal((await run(missing)).releasePair?.state,'unknown');
});

test("strict release smoke holds when the same-contract Worker differs from its build expectation", async () => {
  deployment = correct();
  const other = releaseBuild("api", "c".repeat(40), "2026-12-16T00:00:00.000Z");
  deployment.files["/api/release"][1] = JSON.stringify({ contract: RELEASE_CONTRACT, release: other });
  await assert.rejects(
    smoke(origin, "production", fetch, { build: EXPECTED, apiRelease: API_RELEASE, hydrate: null }),
    (error: unknown) => error instanceof SmokeError && error.code === "SMOKE_RELEASE_PAIR" &&
      error.releasePair?.reason === "api_expected_release_mismatch",
  );
});


function stampDeployment(api = API_RELEASE) {
  const stamp = apiBuildStamp(api)!;
  deployment.stamps = Object.fromEntries(["/api/release", "/api/health", "/api/capabilities"].map((path) => [path, stamp]));
}

test("the pinned pair rejects responses from a different build and accepts the pinned rollback", async () => {
  const newApi = releaseBuild("api", "c".repeat(40), "2026-12-16T00:00:00.000Z");
  const pins = { build: EXPECTED, frontendRelease: FRONT_RELEASE, apiRelease: API_RELEASE, hydrate: null };
  deployment = correct();
  stampDeployment();
  assert.equal((await smoke(origin, "production", fetch, pins)).releasePair?.apiBinding, "confirmed");

  deployment.stamps!["/api/health"] = apiBuildStamp(newApi)!;
  await assert.rejects(smoke(origin, "production", fetch, pins),
    (error: unknown) => error instanceof SmokeError && error.releasePair?.reason === "api_response_build_mismatch");
  delete deployment.stamps!["/api/health"];
  await assert.rejects(smoke(origin, "production", fetch, pins),
    (error: unknown) => error instanceof SmokeError && error.releasePair?.reason === "api_response_build_unknown");
  stampDeployment();
  deployment.stamps!["/api/capabilities"] = apiBuildStamp(API_RELEASE, "11111111-1111-4111-8111-111111111111")!;
  await assert.rejects(smoke(origin, "production", fetch, pins),
    (error: unknown) => error instanceof SmokeError && error.releasePair?.reason === "api_response_build_mismatch");

  // Once the old compatible build is served again, it can be checked against
  // its original pins. No data mutation or traffic change is made by smoke.
  deployment = correct();
  stampDeployment();
  const restored = await smoke(origin, "production", fetch, pins);
  assert.equal(restored.releasePair?.state, "compatible");
  assert.equal(restored.releasePair?.api.revision, API_RELEASE.revision);
});

test("old and new frontend and Worker candidates qualify only as their pinned pairs", async () => {
  const nextBuild = manifestFor("build-2026-12-13-c", "/assets/index-v3.js", OLD_APP);
  const nextFront = {
    ...releaseBuild("frontend", "c".repeat(40), "2026-12-16T00:00:00.000Z"),
    artifactId: nextBuild.buildId,
  };
  const nextApi = releaseBuild("api", "d".repeat(40), "2026-12-16T00:00:00.000Z");
  const hydrate = async () => ({ mounted: true, errors: 0, buildId: nextBuild.buildId });
  function loadPair(build: BuildManifest, front: typeof FRONT_RELEASE, code: string, api: typeof API_RELEASE) {
    deployment = correct();
    deployment.shell = shellFor(build.entry, build.buildId);
    deployment.files["/build.json"][1] = JSON.stringify(build);
    deployment.files[build.entry] = ["text/javascript", code];
    deployment.files["/release.json"][1] = JSON.stringify({ contract: RELEASE_CONTRACT, release: front });
    deployment.files["/api/release"][1] = JSON.stringify({ contract: RELEASE_CONTRACT, release: api });
    stampDeployment(api);
  }
  loadPair(nextBuild, nextFront, OLD_APP, nextApi);
  assert.equal((await smoke(origin, "production", fetch, {
    build: nextBuild, frontendRelease: nextFront, apiRelease: nextApi, hydrate,
  })).hydration, "passed");
  loadPair(nextBuild, nextFront, OLD_APP, API_RELEASE);
  await assert.rejects(smoke(origin, "production", fetch, {
    build: nextBuild, frontendRelease: nextFront, apiRelease: nextApi, hydrate,
  }), (error: unknown) => error instanceof SmokeError && error.releasePair?.reason === "api_expected_release_mismatch");
  loadPair(EXPECTED, FRONT_RELEASE, APP, nextApi);
  await assert.rejects(smoke(origin, "production", fetch, {
    build: EXPECTED, frontendRelease: FRONT_RELEASE, apiRelease: API_RELEASE,
  }), (error: unknown) => error instanceof SmokeError && error.releasePair?.reason === "api_expected_release_mismatch");
  loadPair(EXPECTED, FRONT_RELEASE, APP, API_RELEASE);
  const rolledBack = await smoke(origin, "production", fetch, {
    build: EXPECTED, frontendRelease: FRONT_RELEASE, apiRelease: API_RELEASE,
    hydrate: async () => ({ mounted: true, errors: 0, buildId: EXPECTED.buildId }),
  });
  assert.equal(rolledBack.releasePair?.state, "compatible");
  assert.equal(rolledBack.hydration, "passed");
});
