/**
 * Deployment receipts (SCENO-INT-28, #608). Fixture-only: a stub fetch stands
 * in for a loopback deployment and temporary Git repositories hold the
 * migration history. Nothing leaves the process; nothing is deployed.
 */
import { pageHeaders } from "./page-headers";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { releaseBuild, RELEASE_CONTRACT } from "../../shared/release";
import { BUILD_CONTRACT, sha256Hex, type BuildManifest } from "./build-manifest";
import {
  HEALTH_CODES,
  RECEIPT_SCHEMA,
  canonical,
  healthReceipt,
  historyAt,
  identityReceipt,
  loopbackOrigin,
  receiptDigest,
  rollbackReceipt,
  validateReceipt,
  type IdentityReceipt,
} from "./receipt";

const roots: string[] = [];
after(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

// ---- A stub deployment answered by a fake fetch (no socket is opened) ----
const APP = 'document.getElementById("root").appendChild(document.createElement("main"));\n';
const BUILD: BuildManifest = { contract: BUILD_CONTRACT, buildId: "build-fixture-1", entry: "/assets/index-1.js", entrySha256: sha256Hex(APP) };
const ORIGIN = "http://127.0.0.1:8787";
const shell = (entry: string, buildId: string) =>
  `<!doctype html><html><head><meta name="scenographist-build" content="${buildId}"></head><body><div id="root"></div><script type="module" src="${entry}"></script></body></html>`;
interface Stub {
  environment: string;
  health: number;
  projects: number;
  shell: string;
  files: Record<string, [string, string]>;
  headers?: Record<string, string>;
}
const FRONT = { ...releaseBuild("frontend", "a".repeat(40), "2026-12-19T00:00:00.000Z"), artifactId: BUILD.buildId };
const API = releaseBuild("api", "b".repeat(40), "2026-12-19T00:00:00.000Z");
const healthy = (): Stub => ({
  environment: "production",
  health: 200,
  projects: 401,
  shell: shell(BUILD.entry, BUILD.buildId),
  files: {
    "/release.json": ["application/json", JSON.stringify({ contract: RELEASE_CONTRACT, release: FRONT })],
    "/api/release": ["application/json", JSON.stringify({ contract: RELEASE_CONTRACT, release: API })],
    "/api/capabilities": ["application/json", JSON.stringify({ contract: API.capabilityContract, checkedAt: "2026-12-19T00:00:00.000Z" })],
    "/build.json": ["application/json", JSON.stringify(BUILD)],
    [BUILD.entry]: ["text/javascript", APP],
  },
});
function stubFetch(stub: Stub, methods: string[] = []): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    methods.push(init?.method ?? "GET");
    const url = new URL(String(input instanceof Request ? input.url : input));
    assert.ok(loopbackOrigin(url.origin + "/"), "the stub only answers loopback URLs");
    const reply = (status: number, type: string, body: string, headers = {}) => new Response(body, { status, headers: { "Content-Type": type, ...headers } });
    if (url.pathname === "/api/health")
      return reply(stub.health, "application/json", JSON.stringify({ status: "ok", environment: stub.environment }));
    const file = stub.files[url.pathname];
    if (file) return reply(200, file[0], file[1]);
    if (url.pathname.startsWith("/api/")) return reply(stub.projects, "application/json", "{}");
    return reply(200, "text/html; charset=utf-8", stub.shell, stub.headers ?? pageHeaders());
  }) as typeof fetch;
}

// ---- Temporary Git repositories with a known migration history ----
function git(root: string, ...args: string[]) {
  const result = spawnSync("git", ["-C", root, ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_SYSTEM: "/dev/null",
      GIT_AUTHOR_NAME: "Fixture",
      GIT_AUTHOR_EMAIL: "fixture@example.test",
      GIT_AUTHOR_DATE: "2026-12-19T00:00:00Z",
      GIT_COMMITTER_NAME: "Fixture",
      GIT_COMMITTER_EMAIL: "fixture@example.test",
      GIT_COMMITTER_DATE: "2026-12-19T00:00:00Z",
    },
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}
const DO_V1 = '[[migrations]]\ntag = "v1"\nnew_sqlite_classes = ["SceneGraph"]\n';
const DO_V2 = '[[migrations]]\ntag = "v2"\nnew_sqlite_classes = ["GenerationJob"]\n';
/** Commits: v1 (two migrations) → v2 (adds 0003) → v3 (adds a Durable Object migration) → v4 (edits 0001). */
function history() {
  const root = mkdtempSync(join(tmpdir(), "receipt-test-"));
  roots.push(root);
  mkdirSync(join(root, "migrations"));
  const write = (path: string, text: string) => writeFileSync(join(root, path), text);
  const commit = (message: string) => {
    git(root, "add", "-A");
    git(root, "commit", "--quiet", "-m", message);
    return git(root, "rev-parse", "HEAD");
  };
  git(root, "init", "--quiet");
  write("wrangler.toml", `name = "fixture"\n${DO_V1}`);
  write("migrations/0001_first.sql", "CREATE TABLE first (id TEXT);");
  write("migrations/0002_second.sql", "CREATE TABLE second (id TEXT);");
  const v1 = commit("v1");
  write("migrations/0003_third.sql", "CREATE TABLE third (id TEXT);");
  const v2 = commit("v2");
  write("wrangler.toml", `name = "fixture"\n${DO_V1}${DO_V2}`);
  const v3 = commit("v3");
  write("migrations/0001_first.sql", "CREATE TABLE first (id TEXT, edited TEXT);");
  const v4 = commit("v4");
  return { root, v1, v2, v3, v4 };
}
const releaseAt = (root: string, ref: string, buildId = `build-${ref.slice(0, 8)}`) => {
  const h = historyAt(root, ref);
  const identity = identityReceipt(h.commit, { buildId, entry: BUILD.entry, entrySha256: BUILD.entrySha256 }, h);
  return { identity, d1: h.d1, durableObjects: h.durableObjects };
};

// ---- identity ----
test("an identity receipt binds the commit, build and migration history read from Git objects", () => {
  const h = history();
  const a = releaseAt(h.root, h.v2).identity;
  assert.deepEqual(validateReceipt(a), []);
  assert.equal(a.schema, RECEIPT_SCHEMA);
  assert.equal(a.mode, "fixture");
  assert.equal(a.commit, h.v2);
  assert.equal(a.migrations.d1Count, 3);
  assert.equal(a.migrations.durableObjectCount, 1);
  // Deterministic: the same commit and build give byte-identical receipts.
  assert.equal(canonical(releaseAt(h.root, h.v2).identity), canonical(a));
  // The working tree does not matter: an uncommitted migration is not seen.
  writeFileSync(join(h.root, "migrations/0099_uncommitted.sql"), "SELECT 1;");
  assert.equal(releaseAt(h.root, h.v2).identity.digest, a.digest);
  // Another commit or another build is another identity.
  assert.notEqual(releaseAt(h.root, h.v1).identity.digest, a.digest);
  assert.notEqual(releaseAt(h.root, h.v2, "build-other").identity.digest, a.digest);
});

test("identity refuses a short commit and an invalid build", () => {
  const h = history();
  const hist = historyAt(h.root, h.v1);
  assert.throws(() => identityReceipt(h.v1.slice(0, 12), BUILD, hist));
  assert.throws(() => identityReceipt(h.v1, { ...BUILD, entrySha256: "abc" }, hist));
  assert.throws(() => identityReceipt(h.v1, { ...BUILD, buildId: "has space" }, hist));
  assert.throws(() => historyAt(h.root, "no-such-ref"));
  assert.throws(() => historyAt(h.root, "--upload-pack=x"));
});

// ---- health ----
test("a healthy loopback deployment gives a passed health receipt, GET only", async () => {
  const h = history();
  const identity = releaseAt(h.root, h.v1, BUILD.buildId).identity;
  const methods: string[] = [];
  const r = await healthReceipt(identity, ORIGIN, "production", { request: stubFetch(healthy(), methods) });
  assert.deepEqual(validateReceipt(r), []);
  assert.equal(r.outcome, "passed");
  assert.equal(r.code, null);
  assert.equal(r.release, identity.digest);
  assert.equal(r.releasePair, "compatible");
  assert.deepEqual(r.checks, { health: true, unauthorized: true, spa: true, buildId: true, asset: true, deepLink: true, hydration: "not-run" });
  assert.ok(methods.length > 0 && methods.every((m) => m === "GET"));
});

test("each broken deployment fails with its own smoke code and keeps only the earlier checks", async () => {
  const h = history();
  const identity = releaseAt(h.root, h.v1, BUILD.buildId).identity;
  const cases: [string, (s: Stub) => void, string, string[]][] = [
    ["health down", (s) => (s.health = 503), "SMOKE_HEALTH", []],
    ["wrong environment", (s) => (s.environment = "preview"), "SMOKE_ENVIRONMENT", []],
    ["open API", (s) => (s.projects = 200), "SMOKE_ANONYMOUS_API", ["health"]],
    ["maintenance page", (s) => (s.shell = "<!doctype html><title>Maintenance</title>"), "SMOKE_SHELL", ["health", "unauthorized"]],
    ["page without security headers", (s) => (s.headers = {}), "SMOKE_PAGE_HEADERS", ["health", "unauthorized"]],
    ["other build id", (s) => (s.files["/build.json"][1] = JSON.stringify({ ...BUILD, buildId: "build-old" })), "SMOKE_BUILD_ID", ["health", "unauthorized", "spa"]],
    ["stale bundle", (s) => (s.files[BUILD.entry][1] = "void 0;\n"), "SMOKE_STALE_BUNDLE", ["health", "unauthorized", "spa", "buildId"]],
  ];
  for (const [name, breakIt, code, passed] of cases) {
    const stub = healthy();
    breakIt(stub);
    const r = await healthReceipt(identity, ORIGIN, "production", { request: stubFetch(stub) });
    assert.deepEqual(validateReceipt(r), [], name);
    assert.equal(r.outcome, "failed", name);
    assert.equal(r.code, code, name);
    const truthy = Object.entries(r.checks).filter(([, v]) => v === true).map(([k]) => k);
    assert.deepEqual(truthy, passed, name);
  }
});

test("a hydration failure keeps every static check and records the browser's code", async () => {
  const h = history();
  const identity = releaseAt(h.root, h.v1, BUILD.buildId).identity;
  const r = await healthReceipt(identity, ORIGIN, "production", {
    request: stubFetch(healthy()),
    hydrate: async () => ({ mounted: true, errors: 0, buildId: "build-old" }),
  });
  assert.equal(r.code, "SMOKE_BUILD_ID");
  assert.deepEqual(r.checks, { health: true, unauthorized: true, spa: true, buildId: true, asset: true, deepLink: true, hydration: "not-run" });
  const ok = await healthReceipt(identity, ORIGIN, "production", {
    request: stubFetch(healthy()),
    hydrate: async () => ({ mounted: true, errors: 0, buildId: BUILD.buildId }),
  });
  assert.equal(ok.outcome, "passed");
  assert.equal(ok.checks.hydration, "passed");
});

test("a refused connection is a failure with every check false, not a pass", async () => {
  const h = history();
  const identity = releaseAt(h.root, h.v1, BUILD.buildId).identity;
  const refused = (async () => {
    throw new TypeError("fetch failed");
  }) as typeof fetch;
  const r = await healthReceipt(identity, ORIGIN, "production", { request: refused });
  assert.equal(r.outcome, "failed");
  assert.equal(r.code, "SMOKE");
  assert.ok(Object.values(r.checks).every((v) => v === false || v === "not-run"));
  assert.ok(HEALTH_CODES.includes(r.code!));
});

test("health refuses any origin that is not loopback, before a request is made", async () => {
  const h = history();
  const identity = releaseAt(h.root, h.v1, BUILD.buildId).identity;
  const methods: string[] = [];
  for (const origin of [
    "https://scenographist.example",
    "http://10.0.0.1/",
    "http://127.0.0.1.example/",
    "http://user:pw@127.0.0.1/",
    "http://127.0.0.1/path",
    "https://127.0.0.1/",
    "not a url",
  ])
    await assert.rejects(healthReceipt(identity, origin, "production", { request: stubFetch(healthy(), methods) }), /loopback/);
  assert.equal(methods.length, 0);
  await assert.rejects(healthReceipt({ ...identity, mode: "live" } as unknown as IdentityReceipt, ORIGIN, "production", { request: stubFetch(healthy()) }));
});

// ---- rollback ----
test("rollback to a release with the same migrations is code-only", () => {
  const h = history();
  const a = releaseAt(h.root, h.v1, "build-a");
  const b = releaseAt(h.root, h.v1, "build-b");
  const r = rollbackReceipt(b, a);
  assert.deepEqual(validateReceipt(r), []);
  assert.equal(r.verdict, "code-only");
  assert.deepEqual(r.reasons, []);
  const same = rollbackReceipt(a, a);
  assert.equal(same.verdict, "code-only");
  assert.deepEqual(same.reasons, ["same-release"]);
});

test("rollback across an added D1 migration is blocked and names it", () => {
  const h = history();
  const r = rollbackReceipt(releaseAt(h.root, h.v2), releaseAt(h.root, h.v1));
  assert.deepEqual(validateReceipt(r), []);
  assert.equal(r.verdict, "blocked");
  assert.deepEqual(r.reasons, ["d1-migrations-added"]);
  assert.deepEqual(r.d1Added, ["0003_third.sql"]);
});

test("rollback across a Durable Object migration is blocked", () => {
  const h = history();
  const r = rollbackReceipt(releaseAt(h.root, h.v3), releaseAt(h.root, h.v2));
  assert.equal(r.verdict, "blocked");
  assert.deepEqual(r.reasons, ["durable-object-migrations-added"]);
  assert.equal(r.durableObjectsAdded, 1);
});

test("rollback across an edited migration reports diverged history", () => {
  const h = history();
  const r = rollbackReceipt(releaseAt(h.root, h.v4), releaseAt(h.root, h.v3));
  assert.equal(r.verdict, "blocked");
  assert.deepEqual(r.reasons, ["history-diverged"]);
});

test("rollback refuses history that does not match its identity receipt", () => {
  const h = history();
  const current = releaseAt(h.root, h.v2);
  const target = releaseAt(h.root, h.v1);
  assert.throws(() => rollbackReceipt(current, { ...target, d1: current.d1 }), /does not match/);
});

// ---- the closed validator ----
test("the validator refuses tampered, live, unknown-field and inconsistent receipts", () => {
  const h = history();
  const identity = releaseAt(h.root, h.v1).identity;
  const rollback = rollbackReceipt(releaseAt(h.root, h.v2), releaseAt(h.root, h.v1));
  const reseal = (v: Record<string, unknown>) => ({ ...v, digest: receiptDigest(v) });
  const bad: [string, unknown, string][] = [
    ["tampered commit", { ...identity, commit: "c".repeat(40) }, "digest-mismatch"],
    ["live mode", reseal({ ...identity, mode: "live" }), "mode"],
    ["unknown field", reseal({ ...identity, token: "x" }), "fields"],
    ["other schema", reseal({ ...identity, schema: "sceno.intelligence.deployment-receipt/v2" }), "schema"],
    ["unknown kind", reseal({ ...identity, kind: "deploy" }), "kind"],
    ["negative count", reseal({ ...identity, migrations: { ...identity.migrations, d1Count: -1 } }), "migrations"],
    ["code-only despite a migration", reseal({ ...rollback, verdict: "code-only" }), "verdict-inconsistent"],
    ["migration without its reason", reseal({ ...rollback, reasons: [] }), "verdict-inconsistent"],
    ["unsorted reasons", reseal({ ...rollback, reasons: ["durable-object-migrations-added", "d1-migrations-added"] }), "reasons"],
    ["unsafe migration name", reseal({ ...rollback, d1Added: ["../0003.sql"] }), "d1-added"],
    ["not an object", [], "not-an-object"],
  ];
  for (const [name, value, code] of bad) assert.ok(validateReceipt(value).includes(code), `${name}: ${validateReceipt(value).join(",")}`);
});

test("a health receipt that claims a pass with a failed check or a code is refused", async () => {
  const h = history();
  const identity = releaseAt(h.root, h.v1, BUILD.buildId).identity;
  const r = await healthReceipt(identity, ORIGIN, "production", { request: stubFetch(healthy()) });
  const reseal = (v: Record<string, unknown>) => ({ ...v, digest: receiptDigest(v) });
  assert.ok(validateReceipt(reseal({ ...r, checks: { ...r.checks, asset: false } })).includes("outcome-inconsistent"));
  assert.ok(validateReceipt(reseal({ ...r, code: "SMOKE_HEALTH" })).includes("outcome-inconsistent"));
  assert.ok(validateReceipt(reseal({ ...r, origin: "https://scenographist.example" })).includes("origin"));
  assert.ok(validateReceipt(reseal({ ...r, outcome: "failed", code: null })).includes("outcome-inconsistent"));
});

// ---- CLI ----
const cli = (root: string, ...args: string[]) =>
  spawnSync(process.execPath, ["--import", "tsx", "scripts/deployment/receipt.ts", "--root", root, ...args], { encoding: "utf8" });

test("the CLI writes identity and rollback receipts and exits 1 for a blocked rollback", () => {
  const h = history();
  const build = join(h.root, "build.json");
  writeFileSync(build, JSON.stringify(BUILD));
  const out = (name: string) => join(h.root, name);
  for (const [ref, name] of [[h.v1, "v1.json"], [h.v2, "v2.json"]]) {
    const r = cli(h.root, "identity", ref, build, out(name));
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(validateReceipt(JSON.parse(readFileSync(out(name), "utf8"))), []);
  }
  const blocked = cli(h.root, "rollback", out("v2.json"), out("v1.json"), out("rb.json"));
  assert.equal(blocked.status, 1, blocked.stderr);
  assert.equal(JSON.parse(readFileSync(out("rb.json"), "utf8")).verdict, "blocked");
  const same = cli(h.root, "rollback", out("v1.json"), out("v1.json"), out("same.json"));
  assert.equal(same.status, 0, same.stderr);
  const bad = cli(h.root, "identity", "not-a-commit", build, out("x.json"));
  assert.equal(bad.status, 2);
  assert.doesNotMatch(bad.stderr, /not-a-commit/);
});
