import { test, afterEach } from "node:test";
import { pageHeaders } from "./page-headers";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  mkdirSync,
  rmSync,
  copyFileSync,
  symlinkSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { parse, stringify } from "smol-toml";
import {
  inspect,
  exitCode,
  parseSecretNames,
  type Intent,
  type Options,
} from "./preflight";
import { MANIFEST_PATH, sha256 } from "./history";
import { verifyRemote } from "./remote";
import { argumentsFor, render } from "./cli";
import { plan } from "./operate";
import { operationEnvironment } from "./wrangler";
import { smoke } from "./smoke";
import { localConfiguration } from "./local";
import { priceTable } from "../../worker/services/pricing";
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});
const project = resolve(import.meta.dirname, "../..");
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "s08-preflight-test-"));
  roots.push(root);
  const config = parse(
    readFileSync(join(project, "wrangler.toml"), "utf8"),
  ) as Record<string, any>;
  mkdirSync(join(root, "migrations"));
  writeFileSync(
    join(root, "migrations/0001_initial.sql"),
    "CREATE TABLE known (id TEXT);",
  );
  mkdirSync(join(root, "worker"));
  writeFileSync(
    join(root, "worker/index.ts"),
    'export {GenerationJob} from "./g"; export {SceneGraph} from "./s"; export {WithdrawalLog} from "./w"; export {UserFeed} from "./u"; export {WorkSession} from "./k";',
  );
  const env = config.env.preview;
  // Authored policy fixtures, never live terms/pricing changes. Owner readiness
  // improvements in the actual register must not break negative-case tests.
  env.vars = { ENVIRONMENT: "production" };
  delete env.ai;
  env.routes = [];
  env.name = "scenographist-preview";
  env.account_id = "a".repeat(32);
  env.d1_databases[0].database_id = "11111111-1111-4111-8111-111111111111";
  env.vars.PUBLIC_ORIGIN = "https://scenographist-preview.owner.workers.dev";
  env.workers_dev = true;
  const intent: Intent = {
    target: "preview",
    accountId: env.account_id,
    workerName: env.name,
    databaseId: env.d1_databases[0].database_id,
    bucketName: env.r2_buckets[0].bucket_name,
    queueName: env.queues.producers[0].queue,
    deadLetterQueue: env.queues.consumers[0].dead_letter_queue,
    publicOrigin: env.vars.PUBLIC_ORIGIN,
  };
  const save = () =>
    writeFileSync(join(root, "wrangler.toml"), stringify(config));
  save();
  // The committed history manifest (#485/#486) for this synthetic project.
  mkdirSync(join(root, "deployment"));
  writeFileSync(
    join(root, MANIFEST_PATH),
    JSON.stringify({
      version: 1,
      d1: [
        {
          name: "0001_initial.sql",
          sha256: sha256("CREATE TABLE known (id TEXT);"),
        },
      ],
      durableObjects: structuredClone(config.migrations),
    }),
  );
  const options: Options = {
    root,
    target: "preview",
    intent,
    secretNames: ["SESSION_SECRET"],
    register: {
      meshy: { termsStatus: "unconfirmed" },
      tripo: { termsStatus: "confirmed" },
      worldlabs: { termsStatus: "confirmed" },
      workersai: { termsStatus: "unconfirmed" },
      "workersai-vision": { termsStatus: "unconfirmed" },
      sam3d: { termsStatus: "unconfirmed" },
    },
    prices: priceTable.filter(
      (row) => row.kind !== "segmentation" && row.kind !== "image_layout",
    ),
  };
  return { root, config, env, intent, save, options };
}
const codes = (options: Options) =>
  inspect(options)
    .report.findings.filter((x) => x.level === "error")
    .map((x) => x.code);
test("current local configuration passes and remote environments require reviewed intent", () => {
  const local = inspect({ root: project, target: "local" }).report;
  assert.equal(local.ok, true);
  assert.equal(exitCode(local), 0);
  for (const target of ["preview", "production"] as const) {
    const remote = inspect({ root: project, target }).report;
    assert.equal(exitCode(remote), 1);
    assert(remote.findings.some((f) => f.code === "INTENT_REQUIRED"));
  }
});
test("valid offline configuration is not remote readiness", () => {
  const f = fixture(),
    r = inspect(f.options).report;
  assert.equal(r.ok, true);
  assert.equal(exitCode(r), 2);
  assert.equal(r.remote, "not-checked");
  assert.match(r.migrationDigest!, /^[a-f0-9]{64}$/);
});
for (const [name, mutate, expected] of [
  [
    "missing environment",
    (f: any) => delete f.config.env.preview,
    "ENV_MISSING",
  ],
  [
    "missing explicit database",
    (f: any) => delete f.env.d1_databases,
    "D1_BINDING",
  ],
  [
    "zero database",
    (f: any) =>
      (f.env.d1_databases[0].database_id =
        "00000000-0000-0000-0000-000000000000"),
    "D1_ID",
  ],
  ["missing bucket", (f: any) => delete f.env.r2_buckets, "R2_BINDING"],
  [
    "missing producer",
    (f: any) => (f.env.queues.producers = []),
    "QUEUE_BINDING",
  ],
  [
    "missing DLQ",
    (f: any) => delete f.env.queues.consumers[0].dead_letter_queue,
    "QUEUE_DLQ",
  ],
  [
    "same source and DLQ",
    (f: any) =>
      (f.env.queues.consumers[0].dead_letter_queue =
        f.env.queues.producers[0].queue),
    "QUEUE_DLQ",
  ],
  [
    "nothing reads the DLQ",
    (f: any) => f.env.queues.consumers.pop(),
    "QUEUE_DLQ_READER",
  ],
  [
    "a DLQ reader that gives up at once",
    (f: any) => (f.env.queues.consumers[1].max_retries = 0),
    "QUEUE_DLQ_READER",
  ],
  [
    "a DLQ the Worker cannot recognise",
    (f: any) => (f.env.queues.consumers[0].dead_letter_queue = f.env.queues.consumers[1].queue = "lost-messages"),
    "QUEUE_DLQ_NAME",
  ],
  [
    "wrong queue retries",
    (f: any) => (f.env.queues.consumers[0].max_retries = 100),
    "QUEUE_POLICY",
  ],
  [
    "missing DO",
    (f: any) => (f.env.durable_objects.bindings = []),
    "DO_BINDING",
  ],
  [
    "missing DO migration",
    (f: any) => (f.config.migrations = []),
    "DO_MIGRATION",
  ],
  [
    "duplicate DO tags",
    (f: any) => (f.config.migrations[1].tag = "v1"),
    "DO_TAG_DUPLICATE",
  ],
  ["missing limiter", (f: any) => f.env.unsafe.bindings.pop(), "RATE_BINDING"],
  [
    "shared limiter namespace",
    (f: any) =>
      (f.env.unsafe.bindings[1].namespace_id =
        f.env.unsafe.bindings[0].namespace_id),
    "RATE_NAMESPACE",
  ],
  [
    "insecure preview cookies",
    (f: any) => (f.env.vars.ENVIRONMENT = "development"),
    "ENV_VALUE",
  ],
  [
    "wrong entry point",
    (f: any) => (f.config.main = "server/index.ts"),
    "ENTRYPOINT",
  ],
  [
    "invalid date",
    (f: any) => (f.config.compatibility_date = "2026-02-31"),
    "COMPATIBILITY_DATE",
  ],
  [
    "wrong target name",
    (f: any) => (f.env.name = "some-other-worker"),
    "TARGET_MISMATCH",
  ],
  [
    "wrong account",
    (f: any) => (f.env.account_id = "b".repeat(32)),
    "TARGET_MISMATCH",
  ],
  ["no explicit routing", (f: any) => delete f.env.routes, "ROUTING_EXPLICIT"],
  [
    "origin credentials",
    (f: any) => (f.env.vars.PUBLIC_ORIGIN = "https://secret@real.invalid/"),
    "PUBLIC_ORIGIN",
  ],
  [
    "origin path",
    (f: any) => (f.env.vars.PUBLIC_ORIGIN = "https://real.test/path"),
    "PUBLIC_ORIGIN",
  ],
  [
    "shared preview/prod bucket",
    (f: any) =>
      (f.config.env.production.r2_buckets[0].bucket_name =
        f.env.r2_buckets[0].bucket_name),
    "ENV_SHARED",
  ],
  [
    "plaintext signing secret",
    (f: any) => (f.env.vars.SESSION_SECRET = "never-print-this-secret"),
    "SECRET_IN_CONFIG",
  ],
] as const)
  test(`detects ${name}`, () => {
    const f = fixture();
    mutate(f);
    f.save();
    assert(codes(f.options).includes(expected));
  });
test("strict schema and parser diagnostics never reveal source or invalid property names", () => {
  const f = fixture();
  writeFileSync(join(f.root, "wrangler.toml"), 'secret = "SUPER-PRIVATE\n');
  const report = inspect(f.options).report;
  assert(report.findings.some((x) => x.code === "CONFIG_PARSE"));
  assert(!render(report, true).includes("SUPER-PRIVATE"));
  f.config["SUPER-PRIVATE-KEY"] = "SUPER-PRIVATE-VALUE";
  f.save();
  const r = inspect(f.options).report;
  assert(r.findings.some((x) => x.code === "CONFIG_SCHEMA"));
  assert(!render(r, true).includes("SUPER-PRIVATE"));
});
test("migration digests change with content and preserve applied filenames", () => {
  const f = fixture();
  const before = inspect(f.options).report.migrationDigest;
  writeFileSync(join(f.root, "migrations/0001_second.sql"), "SELECT 1;");
  const r = inspect(f.options).report;
  assert.notEqual(r.migrationDigest, before);
  assert(r.findings.some((x) => x.code === "MIGRATION_NUMBER_DUPLICATE"));
  assert.equal(
    readFileSync(join(f.root, "migrations/0001_initial.sql"), "utf8"),
    "CREATE TABLE known (id TEXT);",
  );
});
test("optional blocked capabilities are visible, while requested ones fail closed", () => {
  const f = fixture();
  assert.equal(inspect(f.options).report.ok, true);
  for (const cap of ["sam3d", "segmentation", "cad", "vision"] as const)
    assert.equal(
      inspect({ ...f.options, capabilities: [cap] }).report.ok,
      false,
    );
  assert(
    codes({ ...f.options, capabilities: ["cad"] }).includes(
      "CAD_UNIMPLEMENTED",
    ),
  );
});
test("configured legacy provider exceptions do not establish deployment clearance", () => {
  const f = fixture();
  assert(
    codes({
      ...f.options,
      secretNames: ["SESSION_SECRET", "MESHY_API_KEY"],
    }).includes("PROVIDER_UNCONFIRMED"),
  );
  f.env.ai = { binding: "AI" };
  f.save();
  assert(codes(f.options).includes("PROVIDER_UNCONFIRMED"));
});
test("the optional super admin bootstrap secret is a known name and never a plain variable", () => {
  const f = fixture();
  const codes = (options: Options) =>
    inspect(options).report.findings.map((x) => x.code);
  const withSecret = codes({
    ...f.options,
    secretNames: ["SESSION_SECRET", "SUPER_ADMIN_BOOTSTRAP_SHA256"],
  });
  assert(!withSecret.includes("SECRET_METADATA"));
  assert.deepEqual(
    withSecret,
    codes({ ...f.options, secretNames: ["SESSION_SECRET"] }),
  );
  assert.deepEqual(
    parseSecretNames([{ name: "SUPER_ADMIN_BOOTSTRAP_SHA256", type: "secret_text" }]),
    ["SUPER_ADMIN_BOOTSTRAP_SHA256"],
  );
  // The rotation window secret must not make the preflight refuse the account.
  assert(
    !codes({
      ...f.options,
      secretNames: ["SESSION_SECRET", "SESSION_SECRET_PREVIOUS"],
    }).includes("SECRET_METADATA"),
  );
  assert.deepEqual(
    parseSecretNames([{ name: "SESSION_SECRET_PREVIOUS", type: "secret_text" }]),
    ["SESSION_SECRET_PREVIOUS"],
  );
  f.env.vars = { ...f.env.vars, SUPER_ADMIN_BOOTSTRAP_SHA256: "0".repeat(64) };
  f.save();
  assert(codes(f.options).includes("SECRET_IN_CONFIG"));
});
test("normal Tripo object configuration does not invent a segmentation price", () => {
  const f = fixture();
  const r = inspect({
    ...f.options,
    secretNames: ["SESSION_SECRET", "TRIPO_API_KEY"],
  }).report;
  assert.equal(r.ok, true);
  assert(
    r.findings.some(
      (x) =>
        x.code === "PROVIDER_PRICE" &&
        x.field === "segmentation" &&
        x.level === "warning",
    ),
  );
});
test("missing and invalid required quote rows are rejected without repricing", () => {
  const f = fixture();
  for (const value of [undefined, NaN, Infinity, -1, 0]) {
    const prices =
      value === undefined
        ? []
        : [
            {
              kind: "world",
              provider: "worldlabs",
              quality: "draft",
              credits: value,
              minutes: 1,
            },
          ];
    assert(
      codes({
        ...f.options,
        capabilities: ["world"],
        prices,
        secretNames: ["SESSION_SECRET", "WORLDLABS_API_KEY"],
      }).includes("PROVIDER_PRICE"),
    );
  }
});
test("secret metadata accepts names and Wrangler metadata only, not secret values", () => {
  assert.deepEqual(
    parseSecretNames([{ name: "SESSION_SECRET", type: "secret_text" }]),
    ["SESSION_SECRET"],
  );
  for (const data of [
    { SESSION_SECRET: "private" },
    [{ name: "SESSION_SECRET", value: "private" }],
    ["private-value"],
  ])
    assert.throws(() => parseSecretNames(data));
});
test("CLI errors suppress malformed file content and argument values", () => {
  const f = fixture();
  writeFileSync(join(f.root, "bad.json"), "SUPER-PRIVATE");
  const result = spawnSync(
    process.execPath,
    [
      "--import",
      "tsx",
      join(project, "scripts/deployment/cli.ts"),
      "--intent",
      join(f.root, "bad.json"),
    ],
    { cwd: project, encoding: "utf8" },
  );
  assert.equal(result.status, 1);
  assert(!`${result.stdout}${result.stderr}`.includes("SUPER-PRIVATE"));
});
test("mutation plans reject implicit/local targets and require reviewed online intent", () => {
  for (const args of [
    [],
    ["--target", "local"],
    ["--target", "production"],
    ["--target", "preview", "--online"],
  ])
    assert.throws(() => plan("deploy", args));
  const f = fixture();
  writeFileSync(join(f.root, "intent.json"), JSON.stringify(f.intent));
  const args = ["--target", "preview", "--intent", "intent.json", "--online"];
  const p = plan("deploy", args, f.root);
  assert.equal(p.commands.length, 2);
  assert(p.commands[1].args.includes("--env"));
  assert(p.commands[1].args.includes("preview"));
  // Only a production build learns its address, for the sitemap of public Help.
  assert.deepEqual(p.commands[0].env, {});
  assert.deepEqual(plan("deploy", ["--target", "production", ...args.slice(2)], f.root).commands[0].env, { PUBLIC_ORIGIN: f.intent.publicOrigin });
  assert.throws(() => plan("create", args, f.root));
});
test("deploy never applies D1 migrations; they are a separate, earlier migrate step", () => {
  // The Worker may depend on new schema (migration 0013_admin.sql adds the
  // session columns every sign-in writes), and `deploy` does not migrate. The
  // operator runs `migrate` first; docs/deployment.md and docs/super-admin.md
  // state this order. If deploy ever starts migrating, revisit both.
  const f = fixture();
  writeFileSync(join(f.root, "intent.json"), JSON.stringify(f.intent));
  const args = ["--target", "preview", "--intent", "intent.json", "--online"];
  const deploy = plan("deploy", args, f.root).commands.map((c) => c.args.join(" "));
  assert(deploy.every((line) => !/\bmigrations\b/.test(line)));
  // migrate.ts applies them, to the same named target (applied.test.ts).
  const migrate = plan("migrate", args, f.root);
  assert.deepEqual(migrate.commands, []);
  assert.deepEqual(migrate.where.slice(-3), ["--env", "preview", "--remote"]);
});
test("every migration a feature doc says to apply before its Worker is in the deployment order", () => {
  // docs/deployment.md is what the operator reads before `migrate` and
  // `deploy`; a migration a Worker cannot run without must be named there.
  const docs = join(project, "docs");
  const order = readFileSync(join(docs, "deployment.md"), "utf8")
    .split("\n")
    .find((line) => line.startsWith("**Order: migrate, then deploy.**"));
  assert(order, "docs/deployment.md has no migrate-then-deploy paragraph");
  const required = new Set<string>();
  for (const name of readdirSync(docs).filter((n) => n.endsWith(".md"))) {
    const text = readFileSync(join(docs, name), "utf8").replace(/\s+/g, " ");
    // Each "Migration `NNNN_*.sql` ..." passage runs to the next one.
    for (const passage of text.split(/(?=Migration `\d{4}_)/).slice(1)) {
      const m = /^Migration `(\d{4}_[a-z0-9_]+\.sql)`/.exec(passage);
      if (m && passage.slice(0, 600).includes("Apply it before deploying a Worker")) required.add(m[1]);
    }
  }
  assert(required.has("0025_export_dispatch.sql"), "the doc scan found nothing");
  for (const migration of required) assert(order.includes(`\`${migration}\``), `${migration} is missing from docs/deployment.md`);
});
test("the SESSION_SECRET rotation steps say where the old value has to come from", () => {
  // Cloudflare stores Worker secrets write-only, so step 1 (copy the current
  // value into SESSION_SECRET_PREVIOUS) only works for an owner who already
  // holds that value. The section has to say so before the steps, and say
  // what happens otherwise, or the reader skips to step 2 and breaks every
  // token that is already out.
  const text = readFileSync(join(project, "docs", "deployment.md"), "utf8");
  const start = text.indexOf("\n## Rotating SESSION_SECRET\n");
  assert(start >= 0, "docs/deployment.md has no rotation section");
  const section = text.slice(start + 1, text.indexOf("\n## ", start + 1));
  const firstStep = section.indexOf("\n1. ");
  assert(firstStep >= 0, "the rotation section has no numbered steps");
  const before = section.slice(0, firstStep).replace(/\s+/g, " ");
  assert.match(before, /Cloudflare cannot show/, "say that the stored value cannot be read back");
  assert.match(before, /your own secret store/, "say where the old value must come from");
  assert.match(before, /do not have it/i, "say what to do without the old value");
});
function fakeApi(
  f: ReturnType<typeof fixture>,
  override?: (url: URL) => Response | undefined,
) {
  const calls: { url: URL; init: RequestInit }[] = [];
  const request = async (input: any, init: any) => {
    const url = new URL(String(input));
    calls.push({ url, init });
    const response = override?.(url);
    if (response) return response;
    let result: any;
    if (url.pathname.endsWith("/settings"))
      result = {
        bindings: [
          { name: "DB", type: "d1", database_id: f.intent.databaseId },
          {
            name: "BUCKET",
            type: "r2_bucket",
            bucket_name: f.intent.bucketName,
          },
          { name: "GENERATION_QUEUE", type: "queue", queue_id: "source-id" },
          {
            name: "SCENE_GRAPH",
            type: "durable_object_namespace",
            class_name: "SceneGraph",
          },
          {
            name: "GENERATION_JOB",
            type: "durable_object_namespace",
            class_name: "GenerationJob",
          },
          { name: "ASSETS", type: "assets" },
          { name: "ENVIRONMENT", type: "plain_text", text: "production" },
          {
            name: "PUBLIC_ORIGIN",
            type: "plain_text",
            text: f.intent.publicOrigin,
          },
          ...f.env.unsafe.bindings,
        ],
      };
    else if (url.pathname.endsWith("/secrets"))
      result = [{ name: "SESSION_SECRET", type: "secret_text" }];
    else if (url.pathname.includes("/d1/database/"))
      result = { uuid: f.intent.databaseId, name: f.env.d1_databases[0].database_name };
    else if (url.pathname.includes("/r2/buckets/"))
      result = { name: f.intent.bucketName };
    else if (url.pathname.endsWith("/queues"))
      result = [
        { queue_name: f.intent.queueName, queue_id: "source-id" },
        { queue_name: f.intent.deadLetterQueue, queue_id: "dlq-id" },
      ];
    else if (url.pathname.endsWith("/queues/source-id"))
      result = {
        consumers: [
          {
            script_name: f.intent.workerName,
            dead_letter_queue: f.intent.deadLetterQueue,
          },
        ],
      };
    else if (url.pathname.endsWith("/workers/subdomain"))
      result = { subdomain: "owner" };
    else if (url.pathname.endsWith("/subdomain")) result = { enabled: true };
    else throw new Error("Unexpected test request");
    return Response.json({
      success: true,
      result,
      result_info: { page: 1, total_pages: 1 },
    });
  };
  return { request: request as typeof fetch, calls };
}
test("online verification is GET-only, bounded to reviewed account and secret-free reports", async () => {
  const f = fixture(),
    api = fakeApi(f);
  const report = await verifyRemote(
    inspect({ ...f.options, secretNames: [] }),
    "NEVER-PRINT-TOKEN",
    api.request,
  );
  assert.equal(report.ok, true);
  assert.equal(report.remote, "verified");
  assert.equal(exitCode(report), 0);
  for (const call of api.calls) {
    assert.equal(call.init.method, "GET");
    assert.equal(call.init.redirect, "error");
    assert(
      call.url.pathname.startsWith(
        `/client/v4/accounts/${f.intent.accountId}/`,
      ),
    );
  }
  assert(!JSON.stringify(report).includes("NEVER-PRINT-TOKEN"));
});
test("placeholder or mismatched targets never make any remote request", async () => {
  const f = fixture();
  f.intent.accountId = "b".repeat(32);
  let called = false;
  const report = await verifyRemote(inspect(f.options), "token", (async () => {
    called = true;
    throw new Error();
  }) as typeof fetch);
  assert.equal(report.ok, false);
  assert.equal(called, false);
});
for (const status of [401, 403, 404, 429, 500])
  test(`remote HTTP ${status} never proves absence/readiness or prints provider details`, async () => {
    const f = fixture(),
      api = fakeApi(f, () =>
        Response.json({ private: "DO-NOT-LOG" }, { status }),
      );
    const r = await verifyRemote(
      inspect(f.options),
      "private-token",
      api.request,
    );
    assert.equal(r.ok, false);
    assert.equal(r.remote, "incomplete");
    assert(!JSON.stringify(r).includes("DO-NOT-LOG"));
  });
test("malformed API data and wrong deployed bindings are blocked", async () => {
  const f = fixture();
  for (const response of [
    new Response("PRIVATE-BROKEN-JSON"),
    Response.json({ success: true, result: { bindings: [] } }),
  ]) {
    const api = fakeApi(f, (url) =>
      url.pathname.endsWith("/settings") ? response : undefined,
    );
    const r = await verifyRemote(inspect(f.options), "token", api.request);
    assert.equal(r.ok, false);
    assert(!JSON.stringify(r).includes("PRIVATE-BROKEN-JSON"));
  }
});
test("runtime smoke uses only public GETs and verifies denial, environment and SPA", async () => {
  const methods: string[] = [];
  // #474: bare HTML at the root no longer passes; the stub is a whole deployment of one build.
  const code = "document.getElementById('root').append('ok');";
  const build = {
    contract: "scenographist.build/v1",
    buildId: "preflight-fixture",
    entry: "/assets/index-fixture.js",
    entrySha256: createHash("sha256").update(code).digest("hex"),
  };
  const request = (async (input: any, init: any) => {
    methods.push(init.method);
    const url = new URL(String(input));
    return url.pathname === "/api/health"
      ? Response.json({ status: "ok", environment: "production" })
      : url.pathname === "/api/projects"
        ? Response.json({ error: "auth" }, { status: 401 })
        : url.pathname === "/build.json"
          ? Response.json(build)
          : url.pathname === build.entry
            ? new Response(code, { headers: { "Content-Type": "text/javascript" } })
            : new Response(
                `<!doctype html><head><meta name="scenographist-build" content="${build.buildId}"></head><div id="root"></div><script type="module" src="${build.entry}"></script>`,
                { headers: { "Content-Type": "text/html", ...pageHeaders() } },
              );
  }) as typeof fetch;
  const result = await smoke("http://127.0.0.1:4180", "production", request, { build, hydrate: null });
  assert.deepEqual(
    { health: result.health, unauthorized: result.unauthorized, spa: result.spa },
    { health: true, unauthorized: true, spa: true },
  );
  assert.equal(result.releasePair?.state,"unknown");
  assert.deepEqual(result, { releasePair:result.releasePair, pageHeaders:result.pageHeaders, health: true, unauthorized: true, spa: true, buildId: true, asset: true, deepLink: true, hydration: "not-run" });
  assert(methods.every((m) => m === "GET"));
  await assert.rejects(smoke("https://token@host.test", "production", request, { build, hydrate: null }), /Invalid smoke origin/);
});

test("ambient account and environment cannot retarget an approved operation", () => {
  const env = operationEnvironment(
    {
      CLOUDFLARE_ACCOUNT_ID: "wrong",
      CF_ACCOUNT_ID: "wrong",
      CLOUDFLARE_ENV: "production",
      CF_API_TOKEN: "legacy",
      CLOUDFLARE_API_KEY: "global-key",
      SESSION_SECRET: "ambient-worker-key",
    },
    "approved",
  );
  assert.equal(env.CLOUDFLARE_ACCOUNT_ID, "approved");
  assert.equal(env.CF_ACCOUNT_ID, undefined);
  assert.equal(env.CLOUDFLARE_ENV, undefined);
  assert.equal(env.CF_API_TOKEN, undefined);
  assert.equal(env.CLOUDFLARE_API_KEY, undefined);
  assert.equal(env.SESSION_SECRET, undefined);
});
test("remote registration checks use all advertised pages before inferring a missing queue", async () => {
  const f = fixture();
  const base = fakeApi(f);
  let pages = 0;
  const request = (async (input: any, init: any) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/queues")) {
      pages++;
      return Response.json({
        success: true,
        result:
          pages === 1
            ? [{ queue_name: "unrelated", queue_id: "irrelevant" }]
            : [
                { queue_name: f.intent.queueName, queue_id: "source-id" },
                { queue_name: f.intent.deadLetterQueue, queue_id: "dlq-id" },
              ],
        result_info: { total_pages: 2 },
      });
    }
    return base.request(input, init);
  }) as typeof fetch;
  const report = await verifyRemote(inspect(f.options), "token", request);
  assert.equal(report.ok, true);
  assert.equal(pages, 2);
});
test("initial Worker absence requires explicit reviewed bootstrap intent, not a truthy string", async () => {
  const f = fixture();
  (f.intent as any).newWorker = "yes";
  assert(codes(f.options).includes("INTENT_SCHEMA"));
  f.intent.newWorker = true;
  const api = fakeApi(f, (url) =>
    url.pathname.endsWith("/settings")
      ? Response.json({ private: "not found" }, { status: 404 })
      : undefined,
  );
  const r = await verifyRemote(inspect(f.options), "token", api.request);
  assert.equal(r.ok, true);
  assert(r.findings.some((x) => x.code === "WORKER_INITIAL"));
  writeFileSync(join(f.root, "intent.json"), JSON.stringify(f.intent));
  assert.throws(() =>
    plan(
      "deploy",
      ["--target", "preview", "--intent", "intent.json", "--online"],
      f.root,
    ),
  );
});
test("SAM host endpoint credentials/query/ports cannot be hidden in nominal HTTPS config", () => {
  const f = fixture();
  for (const url of [
    "https://secret@api.runpod.ai/v2/id",
    "https://api.runpod.ai:444/v2/id",
    "https://api.runpod.ai/v2/id?token=private",
    "http://api.runpod.ai/v2/id",
  ]) {
    f.env.vars.SAM3D_ENDPOINT = url;
    f.save();
    assert(
      codes({ ...f.options, capabilities: ["sam3d"] }).includes(
        "SAM3D_ENDPOINT",
      ),
    );
    assert(
      !render(
        inspect({ ...f.options, capabilities: ["sam3d"] }).report,
        true,
      ).includes(url),
    );
  }
});
test("OAuth and billing credentials cannot be half configured", () => {
  const f = fixture();
  assert(
    codes({
      ...f.options,
      secretNames: ["SESSION_SECRET", "GOOGLE_CLIENT_SECRET"],
    }).includes("OAUTH_PAIR"),
  );
  assert(
    codes({
      ...f.options,
      secretNames: ["SESSION_SECRET", "STRIPE_SECRET_KEY"],
    }).includes("BILLING_PAIR"),
  );
});
test("a disabled worker endpoint is not inferred from the account subdomain", async () => {
  const f = fixture(),
    api = fakeApi(f, (url) =>
      url.pathname.includes("/scripts/") && url.pathname.endsWith("/subdomain")
        ? Response.json({ success: true, result: { enabled: false } })
        : undefined,
    );
  const r = await verifyRemote(inspect(f.options), "token", api.request);
  assert.equal(r.ok, false);
  assert(r.findings.some((x) => x.code === "LIVE_ROUTE"));
});
test("oversized health data fails without returning response contents", async () => {
  const request = (async () => new Response("x".repeat(65537), { headers: { "Content-Type": "application/json" } })) as typeof fetch;
  const build = { buildId: "preflight-fixture", entry: "/assets/index-fixture.js", entrySha256: "0".repeat(64) };
  await assert.rejects(smoke("https://app.owner.com", "production", request, { build, hydrate: null }), /Response body too large/);
});
test("duplicate cross-type bindings are rejected before Wrangler or API access", () => {
  const f = fixture();
  f.env.r2_buckets.push({ ...f.env.r2_buckets[0], binding: "DB" });
  f.save();
  assert(codes(f.options).includes("BINDING_DUPLICATE"));
});
test("a bounded incomplete inventory never asserts that a queue is absent", async () => {
  const f = fixture(),
    base = fakeApi(f);
  let pages = 0;
  const request = (async (input: any, init: any) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/queues")) {
      pages++;
      return Response.json({
        success: true,
        result: [{ queue_name: "unrelated", queue_id: "x" }],
        result_info: { total_pages: 100 },
      });
    }
    return base.request(input, init);
  }) as typeof fetch;
  const r = await verifyRemote(inspect(f.options), "token", request);
  assert.equal(pages, 20);
  assert(r.findings.some((x) => x.code === "CF_PAGINATION"));
  assert(!r.findings.some((x) => x.code === "RESOURCE_MISSING"));
});
test("gateway inventory honors pagination without treating the first page as complete", async () => {
  const f = fixture();
  f.env.ai = { binding: "AI" };
  f.env.vars.AI_GATEWAY_ID = "approved";
  f.save();
  const base = fakeApi(f);
  let pages = 0;
  const request = (async (input: any, init: any) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/ai-gateway/gateways")) {
      pages++;
      return Response.json({
        success: true,
        result: pages === 1 ? [] : [{ id: "approved" }],
        result_info: { total_pages: 2 },
      });
    }
    return base.request(input, init);
  }) as typeof fetch;
  const r = await verifyRemote(inspect(f.options), "token", request);
  assert.equal(pages, 2);
  assert(!r.findings.some((x) => x.code === "GATEWAY_MISSING"));
});

test("named environment cannot override the verified entry point or migration history unnoticed", () => {
  const f = fixture();
  f.env.main = "server/index.ts";
  f.save();
  assert(codes(f.options).includes("ENTRYPOINT"));
  delete f.env.main;
  f.env.migrations = [];
  f.save();
  assert(codes(f.options).includes("DO_MIGRATION"));
});
test("configured Durable Object classes must be exported by the actual entry point", () => {
  const f = fixture();
  writeFileSync(join(f.root, "worker/index.ts"), "export class Unrelated {}");
  assert(codes(f.options).includes("DO_EXPORT"));
});
test("operator CLI refuses missing targets without starting a build or exposing ambient credentials", () => {
  const result = spawnSync(
    process.execPath,
    [
      "--import",
      "tsx",
      join(project, "scripts/deployment/operate.ts"),
      "deploy",
    ],
    {
      cwd: project,
      encoding: "utf8",
      env: { ...process.env, CLOUDFLARE_API_TOKEN: "TOKEN-CANARY-PRIVATE" },
    },
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /TARGET_REQUIRED/);
  assert(!`${result.stdout}${result.stderr}`.includes("TOKEN-CANARY-PRIVATE"));
  assert(!result.stdout.includes("building"));
});
test("R2 jurisdiction is pinned to intent and passed as metadata-request scope", async () => {
  const f = fixture();
  f.env.r2_buckets[0].jurisdiction = "eu";
  f.save();
  assert(codes(f.options).includes("TARGET_MISMATCH"));
  f.intent.bucketJurisdiction = "eu";
  const api = fakeApi(f),
    report = await verifyRemote(inspect(f.options), "token", api.request);
  assert.equal(report.ok, true);
  const request = api.calls.find((c) =>
    c.url.pathname.includes("/r2/buckets/"),
  )!;
  assert.equal(
    new Headers(request.init.headers).get("cf-r2-jurisdiction"),
    "eu",
  );
});
test("oversized private files are rejected without reading/reporting their contents", () => {
  const f = fixture();
  writeFileSync(join(f.root, "large.json"), "PRIVATE-CANARY".repeat(90000));
  assert.throws(() => argumentsFor(["--intent", "large.json"], f.root));
  const result = spawnSync(
    process.execPath,
    [
      "--import",
      "tsx",
      join(project, "scripts/deployment/cli.ts"),
      "--intent",
      join(f.root, "large.json"),
    ],
    { cwd: project, encoding: "utf8" },
  );
  assert.equal(result.status, 1);
  assert(!`${result.stdout}${result.stderr}`.includes("PRIVATE-CANARY"));
});

test("private/source assets and external migration directories are never deployment inputs", () => {
  const f = fixture();
  f.config.assets.directory = ".";
  f.save();
  assert(codes(f.options).includes("ASSETS_DIRECTORY"));
  f.config.assets.directory = "dist/public";
  f.env.d1_databases[0].migrations_dir = ".";
  f.save();
  assert(codes(f.options).includes("MIGRATION_PATH"));
});
test("migration symlinks cannot pull an unrelated SQL backup into deployment", () => {
  const f = fixture();
  writeFileSync(join(f.root, "private.sql"), "PRIVATE-CANARY");
  symlinkSync(
    join(f.root, "private.sql"),
    join(f.root, "migrations/0002_link.sql"),
  );
  const r = inspect(f.options).report;
  assert(r.findings.some((x) => x.code === "MIGRATION_SYMLINK"));
  assert(!render(r, true).includes("PRIVATE-CANARY"));
});

test("unsafe binding escape hatches cannot re-enable remote services in local development", () => {
  const f = fixture();
  f.config.unsafe.bindings.push({ name: "INJECTED_AI", type: "ai" });
  f.save();
  const local = localConfiguration(f.root);
  assert(
    local.unsafe.bindings.every((binding: any) => binding.type === "ratelimit"),
  );
  f.env.unsafe.bindings.push({ name: "INJECTED_AI", type: "ai" });
  f.save();
  assert(codes(f.options).includes("UNREVIEWED_BINDING"));
});
test("a reviewed origin must actually be covered by the selected configured route", () => {
  const f = fixture();
  f.env.vars.PUBLIC_ORIGIN = "https://app.owner.com";
  f.intent.publicOrigin = f.env.vars.PUBLIC_ORIGIN;
  f.env.workers_dev = false;
  f.env.routes = [{ pattern: "wrong.owner.com", custom_domain: true }];
  f.save();
  assert(codes(f.options).includes("ORIGIN_ROUTE"));
  f.env.routes = [{ pattern: "app.owner.com", custom_domain: true }];
  f.save();
  assert.equal(inspect(f.options).report.ok, true);
});
function behindPages() {
  const f = fixture();
  f.env.vars.PUBLIC_ORIGIN = "https://app.owner.com";
  f.intent.publicOrigin = f.env.vars.PUBLIC_ORIGIN;
  f.env.workers_dev = false;
  f.env.routes = [];
  f.save();
  return f;
}
test("a Worker behind Pages needs no route, only when the intent names the Pages project", () => {
  const f = behindPages();
  assert(codes(f.options).includes("ORIGIN_ROUTE"));
  assert(codes(f.options).includes("PUBLIC_ROUTE"));
  for (const wrong of ["", "../other", "Name", 5, true]) {
    (f.intent as any).pagesProject = wrong;
    assert(codes(f.options).includes("INTENT_SCHEMA"));
  }
  f.intent.pagesProject = "scenographist";
  assert.equal(inspect(f.options).report.ok, true);
  // A route would take the site's traffic away from Pages.
  f.env.routes = [{ pattern: "app.owner.com", custom_domain: true }];
  f.save();
  assert(codes(f.options).includes("PAGES_ROUTE"));
  f.env.routes = [];
  f.env.workers_dev = true;
  f.save();
  assert(codes(f.options).includes("PAGES_ROUTE"));
});
test("the named Pages project must serve the origin and pass /api to this Worker", async () => {
  const f = behindPages();
  f.intent.pagesProject = "scenographist";
  const base = "/pages/projects/scenographist";
  const bound = (service: unknown) => ({ production: { services: { SCENOGRAPHIST_API: service } } });
  const worker = { service: f.intent.workerName, environment: "production" };
  const good: Record<string, any> = {
    name: "scenographist",
    subdomain: "scenographist.pages.dev",
    domains: ["scenographist.pages.dev", "app.owner.com"],
    production_branch: "main",
    uses_functions: true,
    canonical_deployment: { environment: "production", uses_functions: true },
    deployment_configs: bound(worker),
  };
  const run = async (project: unknown, domain: unknown = { name: "app.owner.com", status: "active" }, workers: unknown = []) => {
    const api = fakeApi(f, (url) => {
      const answer = (result: unknown) => (result instanceof Response ? result : Response.json({ success: true, result }));
      if (url.pathname.endsWith(base)) return answer(project);
      if (url.pathname.endsWith(`${base}/domains/app.owner.com`)) return answer(domain);
      if (url.pathname.endsWith("/workers/domains")) return answer(workers);
      return undefined;
    });
    const report = await verifyRemote(inspect(f.options), "token", api.request);
    const errors = report.findings.filter((x) => x.level === "error").map((x) => `${x.code} ${x.field}`);
    assert.equal(report.ok, errors.length === 0);
    return errors;
  };
  assert.deepEqual(await run(good), []);
  // Older answers leave out the environment; it is then the production one.
  assert.deepEqual(await run({ ...good, deployment_configs: bound({ service: f.intent.workerName, entrypoint: null }) }), []);

  assert.deepEqual(await run({ ...good, domains: ["scenographist.pages.dev"] }), ["LIVE_ROUTE pagesProject"]);
  for (const status of ["initializing", "pending", "deactivated", "blocked", "error", undefined])
    assert.deepEqual(await run(good, { name: "app.owner.com", status }), ["LIVE_ROUTE pagesProject"], String(status));
  for (const production_branch of ["master", undefined])
    assert.deepEqual(await run({ ...good, production_branch }), ["PAGES_BRANCH pagesProject"]);
  for (const change of [
    { canonical_deployment: null },
    { canonical_deployment: { environment: "preview", uses_functions: true } },
    { canonical_deployment: { environment: "production", uses_functions: false } },
    { canonical_deployment: { environment: "production" }, uses_functions: null },
  ]) assert.deepEqual(await run({ ...good, ...change }), ["PAGES_DEPLOYMENT pagesProject"]);
  for (const deployment_configs of [
    undefined, {}, bound(undefined), bound({ ...worker, service: "another-worker" }),
    bound({ ...worker, environment: "staging" }), bound({ ...worker, entrypoint: "Admin" }),
    // Right only for previews: production passes nothing on.
    { preview: bound(worker).production, production: { services: {} } },
    { preview: bound(worker).production },
  ]) assert.deepEqual(await run({ ...good, deployment_configs }), ["LIVE_BINDING SCENOGRAPHIST_API"]);
  // Whichever Worker has the address, Pages does not get its visitors.
  for (const service of [f.intent.workerName, "another-worker"])
    for (const hostname of ["app.owner.com", "App.Owner.com."])
      assert.deepEqual(await run(good, undefined, [null, { hostname, service }]), ["PAGES_ROUTE routes"]);
  assert.deepEqual(await run(good, undefined, [null, { hostname: "other.owner.com" }]), []);
  for (const workers of [null, {}, "app.owner.com"])
    assert.deepEqual(await run(good, undefined, workers), ["CF_SHAPE origin"]);
  for (const domain of [null, { name: "other.owner.com", status: "active" }])
    assert.deepEqual(await run(good, domain), ["LIVE_ROUTE pagesProject"]);

  for (const project of [null, [], "scenographist", {}, { ...good, name: "other" }, { ...good, domains: "app.owner.com" }])
    assert.deepEqual(await run(project), ["CF_SHAPE pagesProject"]);
  for (const [status, code] of [[403, "CF_PERMISSION"], [404, "RESOURCE_MISSING"], [503, "CF_READ"]] as const) {
    const refused = () => new Response("private", { status });
    assert.deepEqual(await run(refused()), [`${code} pagesProject`]);
    assert.deepEqual(await run(good, refused()), [`${code} pagesProject`]);
    assert.deepEqual(await run(good, undefined, refused()), [`${code} origin`]);
  }
  assert.deepEqual(await run(new Response("<html>")), ["CF_READ pagesProject"]);
});
test("a Pages project on its own pages.dev address has no separate domain to check", async () => {
  const f = behindPages();
  f.env.vars.PUBLIC_ORIGIN = "https://scenographist-staging.pages.dev";
  f.intent.publicOrigin = f.env.vars.PUBLIC_ORIGIN;
  f.intent.pagesProject = "scenographist-staging";
  f.save();
  const api = fakeApi(f, (url) =>
    url.pathname.endsWith("/workers/domains") ? Response.json({ success: true, result: [] })
    : url.pathname.endsWith("/pages/projects/scenographist-staging") ? Response.json({ success: true, result: {
        name: "scenographist-staging", subdomain: "scenographist-staging.pages.dev", domains: ["scenographist-staging.pages.dev"],
        production_branch: "main", canonical_deployment: { environment: "production", uses_functions: true },
        deployment_configs: { production: { services: { SCENOGRAPHIST_API: { service: f.intent.workerName, environment: "production" } } } },
      } })
    : undefined);
  assert.equal((await verifyRemote(inspect(f.options), "token", api.request)).ok, true);
});
test("a first deploy behind Pages passes with a warning, and only until the Worker exists", async () => {
  const f = behindPages();
  f.env.vars.PUBLIC_ORIGIN = f.intent.publicOrigin = "https://scenographist-staging.pages.dev";
  f.intent.pagesProject = "scenographist-staging";
  f.save();
  const empty: Record<string, any> = {
    name: "scenographist-staging", subdomain: "scenographist-staging.pages.dev", domains: ["scenographist-staging.pages.dev"],
    production_branch: "main", uses_functions: null, canonical_deployment: null, deployment_configs: { production: {} },
  };
  const run = async (project: unknown, exists: boolean) => {
    const api = fakeApi(f, (url) =>
      url.pathname.endsWith("/settings") && !exists ? new Response(null, { status: 404 })
      : url.pathname.endsWith("/workers/domains") ? Response.json({ success: true, result: [] })
      : url.pathname.endsWith("/pages/projects/scenographist-staging") ? Response.json({ success: true, result: project })
      : undefined);
    const report = await verifyRemote(inspect(f.options), "token", api.request);
    return report.findings.filter((x) => x.level === "error" || x.code === "PAGES_INITIAL").map((x) => x.code);
  };
  const notReady = ["PAGES_DEPLOYMENT", "LIVE_BINDING"];
  assert.deepEqual(await run(empty, true), notReady);
  assert.deepEqual(await run(empty, false), ["RESOURCE_MISSING", ...notReady]);
  f.intent.newWorker = true;
  assert.deepEqual(await run(empty, false), ["PAGES_INITIAL"]);
  // The word alone is not enough once the Worker exists.
  assert.deepEqual(await run(empty, true), notReady);
  // Neither does it excuse a project that already passes /api to another Worker, or the wrong branch.
  const other = { production: { services: { SCENOGRAPHIST_API: { service: "another-worker" } } } };
  assert.deepEqual(await run({ ...empty, deployment_configs: other }, false), ["PAGES_INITIAL", "LIVE_BINDING"]);
  assert.deepEqual(await run({ ...empty, production_branch: "master" }, false), ["PAGES_BRANCH", "PAGES_INITIAL"]);
  // A project that has a deployment is not at its first deploy, nor is one that does not say.
  const canonical_deployment = { environment: "production", uses_functions: true };
  assert.deepEqual(await run({ ...empty, canonical_deployment }, false), ["LIVE_BINDING"]);
  assert.deepEqual(await run({ ...empty, canonical_deployment: { ...canonical_deployment, uses_functions: false } }, false), notReady);
  assert.deepEqual(await run({ ...empty, canonical_deployment: undefined }, false), notReady);
});
test("a mistyped production Worker is never a first deploy behind Pages", async () => {
  const f = behindPages();
  f.config.env.production = { ...structuredClone(f.env), name: "scenographist-prodution" };
  delete f.config.env.preview; // Its resources would count as shared.
  f.intent.target = f.options.target = "production";
  f.intent.workerName = "scenographist-prodution";
  f.intent.pagesProject = "scenographist";
  f.intent.newWorker = true;
  f.save();
  const inspection = inspect(f.options);
  assert.deepEqual(codes(f.options), []);
  const api = fakeApi(f, (url) =>
    url.pathname.endsWith("/settings") ? new Response(null, { status: 404 })
    : url.pathname.endsWith("/workers/domains") ? Response.json({ success: true, result: [] })
    : url.pathname.endsWith("/pages/projects/scenographist") ? Response.json({ success: true, result: {
        name: "scenographist", subdomain: "scenographist.pages.dev", domains: ["scenographist.pages.dev", "app.owner.com"],
        production_branch: "main", uses_functions: null, canonical_deployment: null, deployment_configs: { production: {} },
      } })
    : url.pathname.endsWith("/domains/app.owner.com") ? Response.json({ success: true, result: { name: "app.owner.com", status: "active" } })
    : undefined);
  const report = await verifyRemote(inspection, "token", api.request);
  assert.deepEqual(report.findings.filter((x) => x.level === "error").map((x) => x.code), ["PAGES_DEPLOYMENT", "LIVE_BINDING"]);
  assert.equal(report.ok, false);
  assert.match(render(report), /^Deployment preflight: production; first deploy; blocked;/);
});
test("a database with the reviewed id but another name is refused", async () => {
  const f = fixture();
  for (const name of ["scenographist-production", undefined]) {
    const api = fakeApi(f, (url) =>
      url.pathname.includes("/d1/database/") ? Response.json({ success: true, result: { uuid: f.intent.databaseId, name } }) : undefined);
    const report = await verifyRemote(inspect(f.options), "token", api.request);
    assert.deepEqual(report.findings.filter((x) => x.level === "error").map((x) => x.code), ["D1_NAME"]);
  }
  // No name on either side is not a match.
  delete f.env.d1_databases[0].database_name;
  f.save();
  const report = await verifyRemote(inspect(f.options), "token", fakeApi(f).request);
  assert(report.findings.some((x) => x.level === "error" && x.code === "D1_NAME"));
});
test("an inherited singular route cannot silently override the explicitly selected routing policy", () => {
  const f = fixture();
  f.config.route = "production.owner.com/*";
  f.save();
  assert(codes(f.options).includes("ROUTE_SINGULAR"));
});
test("disabled custom domains are not declared routable based on their name alone", async () => {
  const f = fixture();
  f.env.vars.PUBLIC_ORIGIN = "https://app.owner.com";
  f.intent.publicOrigin = f.env.vars.PUBLIC_ORIGIN;
  f.env.workers_dev = false;
  f.env.routes = [{ pattern: "app.owner.com", custom_domain: true }];
  f.save();
  const base = fakeApi(f),
    request = (async (input: any, init: any) =>
      new URL(String(input)).pathname.endsWith("/workers/domains")
        ? Response.json({
            success: true,
            result: [
              {
                service: f.intent.workerName,
                hostname: "app.owner.com",
                enabled: false,
              },
            ],
          })
        : base.request(input, init)) as typeof fetch;
  const r = await verifyRemote(inspect(f.options), "token", request);
  assert.equal(r.ok, false);
  assert(r.findings.some((x) => x.code === "LIVE_ROUTE"));
});
test("online checks cannot trust a stale file claiming remote secret names", () => {
  const f = fixture();
  writeFileSync(join(f.root, "intent.json"), JSON.stringify(f.intent));
  writeFileSync(join(f.root, "names.json"), JSON.stringify(["SESSION_SECRET"]));
  const options = argumentsFor(
    [
      "--target",
      "preview",
      "--intent",
      "intent.json",
      "--secret-names",
      "names.json",
      "--online",
    ],
    f.root,
  );
  assert.deepEqual(options.secretNames, []);
});
test("initial deployment requires the session secret in the actual upload file", () => {
  const f = fixture();
  f.intent.newWorker = true;
  writeFileSync(join(f.root, "intent.json"), JSON.stringify(f.intent));
  writeFileSync(join(f.root, "names.json"), JSON.stringify(["SESSION_SECRET"]));
  writeFileSync(join(f.root, "empty.json"), "{}");
  assert.throws(() =>
    plan(
      "deploy",
      [
        "--target",
        "preview",
        "--intent",
        "intent.json",
        "--secret-names",
        "names.json",
        "--secrets-file",
        "empty.json",
        "--online",
      ],
      f.root,
    ),
  );
});

test("placeholder account ids and disabled public routing remain negative fixtures", () => {
  const f = fixture();
  f.env.account_id = "0".repeat(32);
  f.save();
  assert(codes(f.options).includes("ACCOUNT_ID"));
  f.env.account_id = f.intent.accountId;
  f.env.workers_dev = false;
  f.save();
  assert(codes(f.options).includes("PUBLIC_ROUTE"));
});
