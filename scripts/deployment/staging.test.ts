import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { parse } from "smol-toml";
import { inspect } from "./preflight";
// @ts-expect-error plain JavaScript, so that it runs before anything is installed
import { allowedCommand, allowedRequest, listed, NAMES, OLD, pagesConfig, RELEASE, stagingConfig, stagingIntent, steps } from "./staging.mjs";

const ACCOUNT = "a".repeat(32), DATABASE = "22222222-2222-4222-8222-222222222222";
const known = { accountId: ACCOUNT, databaseId: DATABASE, origin: "https://scenographist-staging.pages.dev" };
const FILES = ["0013_a.sql", ...Array.from({ length: 21 }, (_, i) => `${String(i + 14).padStart(4, "0")}_b.sql`), "0037_password_resets.sql"];

/** A stand-in for the disk, Cloudflare and the commands. It fails the command whose text matches `failing`. */
function standIn(options: { confirm?: boolean; existing?: boolean } = {}) {
  const disk = new Map<string, string>(), made = new Set<string>(), log: string[] = [], sent: string[] = [], said: string[] = [];
  const cloud = { database: options.existing ?? false, version: null as string | null, revision: null as string | null, pending: [...FILES], pages: null as string | null, failing: null as RegExp | null, arrives: true };
  let versions = 0;
  const base = "/work", file = (p: string) => p.replace(base, "");
  for (const checkout of ["release", "staging-old"]) {
    disk.set(`${base}/${checkout}/node_modules`, "");
    disk.set(`${base}/${checkout}/wrangler.toml`, readFileSync("wrangler.toml", "utf8"));
  }
  const world = {
    base, tools: `${base}/release-tools`, accountId: undefined,
    say: (t: string) => { said.push(t); }, exists: (p: string) => disk.has(p), read: (p: string) => disk.get(p)!,
    write: (p: string, t: string) => { disk.set(p, t); }, copy: (_: string, to: string) => { disk.set(to, ""); }, link: () => {},
    pause: async () => { cloud.pages = "old"; }, confirm: async () => { if (options.confirm === false) throw new Error("no"); },
    probe: async () => ({ healthy: cloud.pages !== null && cloud.arrives, revision: cloud.revision }),
    async run(cwd: string, name: string, args: string[]) {
      const text = `${file(cwd)} ${name} ${args.map(file).join(" ")}`;
      log.push(text);
      if (cloud.failing?.test(text)) return { code: 1, output: "" };
      if (/ migrations list /.test(text)) return { code: 0, output: cloud.pending.map(f => `│ ${f} │`).join("\n") };
      if (/operate\.ts migrate/.test(text)) cloud.pending = cwd.endsWith("release") ? [] : cloud.pending;
      if (/operate\.ts deploy/.test(text)) { cloud.version = `v${++versions}`; cloud.revision = cwd.endsWith("release") ? RELEASE : null; }
      if (/pages deploy/.test(text)) cloud.pages = /release/.test(text) ? "release" : "old";
      if (/ rollback /.test(text)) { cloud.version = args[args.indexOf("rollback") + 1]; cloud.revision = null; }
      return { code: 0, output: "" };
    },
    async request(method: string, path: string, body?: any) {
      if (method === "POST") { sent.push(`${path.replace(ACCOUNT, "A")} ${body.name ?? body.queue_name}`); made.add(body.name ?? body.queue_name); return {}; }
      if (path.startsWith("/accounts?")) return [{ id: ACCOUNT }];
      if (path.includes("/d1/database")) return [{ name: "scenographist-production", uuid: "live" }, ...(made.has(NAMES.database) || cloud.database ? [{ name: NAMES.database, uuid: DATABASE }] : [])];
      if (path.includes("/r2/")) return made.has(NAMES.bucket) ? {} : null;
      if (path.includes("/queues")) return [...made].map(queue_name => ({ queue_name }));
      if (path.includes("/pages/")) return made.has(NAMES.pages) ? { subdomain: "scenographist-staging.pages.dev", production_branch: "main" } : null;
      return cloud.version ? { deployments: [{ versions: [{ version_id: cloud.version }] }] } : null;
    },
  };
  return { all: steps(world), cloud, log, sent, said, disk };
}

test("only the five staging creations and commands that name staging are sent", () => {
  const db = `/accounts/${ACCOUNT}/d1/database`;
  assert.ok(allowedRequest("GET", db));
  assert.ok(allowedRequest("POST", db, { name: "scenographist-preview" }));
  for (const [method, path, body] of [["POST", db, { name: "scenographist-production" }], ["POST", db, { name: "scenographist-preview", more: 1 }],
    ["DELETE", `${db}/${DATABASE}`, undefined], ["PUT", db, { name: "scenographist-preview" }], ["POST", `${db}/x/query`, { name: "scenographist-preview" }]] as const)
    assert.equal(allowedRequest(method, path, body), false, `${method} ${path}`);
  assert.ok(allowedCommand(["d1", "export", "--env", "preview"]));
  for (const args of [["d1", "export"], ["d1", "export", "--env", "production"], ["--env", "preview", "--env", "production"], ["--env", "preview", "--env", "other"],
    ["--env", "preview", "--env=other"], ["pages", "deploy", "--project-name", "scenographist"], ["--env", "preview", "--output", "scenographist-production"]])
    assert.equal(allowedCommand(args), false, args.join(" "));
});

test("the files it writes pass the deploy check for staging and leave production empty", () => {
  try {
    const text = stagingConfig(readFileSync("wrangler.toml", "utf8"), known), before: any = parse(readFileSync("wrangler.toml", "utf8")), after: any = parse(text);
    assert.deepEqual(after.env.production, before.env.production);
    assert.equal(after.env.preview.d1_databases[0].database_id, DATABASE);
    assert.equal(after.env.preview.vars.PUBLIC_ORIGIN, known.origin);
    const pages: any = parse(pagesConfig("release"));
    assert.equal(pages.services[0].service, after.env.preview.name);
    assert.equal(pages.name, NAMES.pages);
    writeFileSync("staging-test.local.toml", text);
    const { report } = inspect({ root: process.cwd(), config: "staging-test.local.toml", target: "preview", intent: stagingIntent(known, true), secretNames: ["SESSION_SECRET"], capabilities: [] } as any);
    assert.deepEqual(report.findings.filter(f => f.level === "error"), []);
  } finally { rmSync("staging-test.local.toml", { force: true }); }
});

test("the whole rehearsal runs in order, forwards, back and forwards again", async () => {
  const w = standIn();
  await w.all.create();
  assert.deepEqual(w.sent, ["/accounts/A/d1/database scenographist-preview", "/accounts/A/r2/buckets scenographist-preview-assets",
    "/accounts/A/queues scenographist-preview-generation", "/accounts/A/queues scenographist-preview-generation-dlq", "/accounts/A/pages/projects scenographist-staging"]);
  await w.all.old();
  assert.equal(w.cloud.version, "v1");
  await w.all.release();
  assert.equal(w.cloud.revision, RELEASE);
  const order = ["d1 export", "operate.ts migrate", "operate.ts deploy", "pages deploy", "smoke:deployment"].map(s => w.log.findLastIndex(l => l.includes(s)));
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  await w.all.back();
  assert.equal(w.cloud.version, "v1");
  await w.all.release();
  assert.equal(w.cloud.revision, RELEASE);
  assert.equal(w.log.filter(l => l.includes("d1 export")).length, 1);
  assert.ok(!w.log.some(l => /scenographist-production|--env production|--target production/.test(l)));
});

test("a step that stops half way can be run again", async () => {
  for (const failing of [/operate\.ts migrate/, /operate\.ts deploy/, /pages deploy/, /cli\.ts/]) {
    const w = standIn();
    await w.all.create();
    w.cloud.failing = failing;
    await assert.rejects(w.all.old());
    w.cloud.failing = null;
    await w.all.old();
    w.cloud.failing = failing;
    await assert.rejects(w.all.release());
    if (failing.source.includes("migrate")) w.cloud.pending.splice(0, 5);
    w.cloud.failing = null;
    await w.all.release();
    assert.equal(w.cloud.pages, "release");
  }
});

test("it stops before a change when something is not as expected", async () => {
  await assert.rejects(standIn({ existing: true }).all.create(), /exist already/);
  await assert.rejects(standIn().all.old(), /Run `create` first/);
  const no = standIn({ confirm: false });
  await assert.rejects(no.all.create());
  assert.deepEqual(no.sent, []);
  const w = standIn();
  await w.all.create();
  await assert.rejects(w.all.release(), /Run `old` first/);
  await w.all.old();
  w.cloud.pending = FILES.slice(1);
  await assert.rejects(w.all.release(), /Expected 23 migrations/);
  assert.equal(w.cloud.version, "v1");
  w.cloud.pending = [...FILES];
  w.cloud.failing = /d1 export/;
  await assert.rejects(w.all.release());
  assert.equal(w.cloud.pending.length, 23);
});

test("it reads each migration name once, and knows both commits", () => {
  assert.deepEqual(listed("│ 0014_b.sql │\n0013_a.sql 0014_b.sql"), ["0013_a.sql", "0014_b.sql"]);
  assert.match(RELEASE, /^a182cc46/);
  assert.match(OLD, /^4489feba/);
});
