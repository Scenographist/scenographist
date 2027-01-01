import {
  readFileSync,
  readdirSync,
  existsSync,
  realpathSync,
  lstatSync,
} from "node:fs";
import { dirname, resolve, join } from "node:path";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import Ajv from "ajv";
import { boundedText } from "./files";
import ts from "typescript";
import { parse } from "smol-toml";
import {
  MANIFEST_PATH,
  MIGRATIONS_DIR,
  compareD1,
  compareDurableObjects,
  compareManifests,
  duplicateNumbers,
  durableObjectHistory,
  parseManifest,
  sha256,
  type D1Entry,
  type HistoryBase,
  type HistoryFinding,
  type Manifest,
} from "./history";
import { providers } from "../../worker/services/providers";
import { priceTable } from "../../worker/services/pricing";

export type Target = "local" | "preview" | "production";
export type Capability =
  | "breakdown"
  | "vision"
  | "world"
  | "sam3d"
  | "segmentation"
  | "cad"
  | "meshy"
  | "tripo";
export interface Finding {
  code: string;
  level: "error" | "warning" | "info";
  field: string;
  message: string;
}
export interface Intent {
  target: Exclude<Target, "local">;
  accountId: string;
  workerName: string;
  databaseId: string;
  bucketName: string;
  queueName: string;
  deadLetterQueue: string;
  publicOrigin: string;
  bucketJurisdiction?: string;
  newWorker?: boolean;
  /**
   * The Pages project that serves the public origin and passes /api to this
   * Worker (cloudflare-pages/). The Worker itself then has no public address.
   */
  pagesProject?: string;
}
export interface Options {
  root: string;
  config?: string;
  target: Target;
  intent?: Intent;
  secretNames?: string[];
  capabilities?: Capability[];
  /**
   * History of an independently chosen base commit (CI: the pull request base
   * or the previous main tip). "unavailable" means it was requested but could
   * not be read, which blocks rather than skips the comparison.
   */
  historyBase?: HistoryBase | "unavailable";
  register?: Record<string, { termsStatus: string }>;
  prices?: {
    kind: string;
    provider: string;
    quality: string;
    credits: number;
    minutes: number;
  }[];
}
export interface Report {
  target: Target;
  ok: boolean;
  remote: "not-checked" | "verified" | "incomplete";
  findings: Finding[];
  migrationDigest?: string;
  /** What the target database has applied; only after every other remote check passed. */
  applied?: { applied: number; pending: string[]; schemaSha256: string };
}
export interface Inspection {
  report: Report;
  effective: Record<string, any>;
  intent?: Intent;
  secretNames: string[];
  options: Options;
}
export const SECRET_NAMES = [
  "SESSION_SECRET",
  "SESSION_SECRET_PREVIOUS",
  "GOOGLE_CLIENT_SECRET",
  "X_CLIENT_SECRET",
  "STRIPE_SECRET_KEY",
  "STRIPE_WEBHOOK_SECRET",
  "MESHY_API_KEY",
  "TRIPO_API_KEY",
  "WORLDLABS_API_KEY",
  "SAM3D_API_KEY",
  // Optional (#126): hash of the first operator's address; see docs/super-admin.md.
  "SUPER_ADMIN_BOOTSTRAP_SHA256",
  // Optional (PRD8): shared secret for the deep readiness check, GET /api/ready.
  "READINESS_SECRET",
  // Optional (#1099): held by the registered checker of handoff packages.
  "EXPORT_VALIDATION_SECRET",
  // Optional (#1123): where operator alerts are posted.
  "ALERT_WEBHOOK_URL",
  "GOOGLE_CLIENT_ID",
  "X_CLIENT_ID",
] as const;
const NON_INHERITED = [
  "vars",
  "d1_databases",
  "r2_buckets",
  "queues",
  "durable_objects",
  "unsafe",
  "ai",
  "kv_namespaces",
  "services",
  "secrets_store_secrets",
  "vectorize",
  "hyperdrive",
];
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
export const placeholder = (v: unknown) =>
  typeof v !== "string" ||
  !v.trim() ||
  /^(?:0|-)+$/.test(v) ||
  /replace|placeholder|your[_ -]|example\.(?:com|org|invalid)|<|>/i.test(v);
const require = createRequire(import.meta.url);
const schema = JSON.parse(
  readFileSync(
    join(
      dirname(require.resolve("wrangler/package.json")),
      "config-schema.json",
    ),
    "utf8",
  ),
);
const validate = new Ajv({
  strict: false,
  allErrors: true,
  validateFormats: false,
  logger: false,
}).compile(schema);

function routeCovers(route: any, origin: URL) {
  const value = typeof route === "string" ? route : route?.pattern;
  if (typeof value !== "string" || value.length > 2048) return false;
  if (route?.custom_domain === true)
    return value.toLowerCase() === origin.hostname;
  let pattern = value.toLowerCase();
  if (pattern.startsWith("http://")) return false;
  pattern = pattern.replace(/^https:\/\//, "");
  if (!pattern.includes("/")) pattern += "/*";
  const subject = `${origin.host}/`;
  let p = 0,
    v = 0,
    star = -1,
    checkpoint = 0;
  while (v < subject.length) {
    if (pattern[p] === subject[v]) {
      p++;
      v++;
    } else if (pattern[p] === "*") {
      star = p++;
      checkpoint = v;
    } else if (star >= 0) {
      p = star + 1;
      v = ++checkpoint;
    } else return false;
  }
  while (pattern[p] === "*") p++;
  return p === pattern.length;
}

export function inspect(options: Options): Inspection {
  const findings: Finding[] = [];
  const add = (
    code: string,
    level: Finding["level"],
    field: string,
    message: string,
  ) => findings.push({ code, level, field, message });
  const remote = options.target !== "local";
  const configPath = resolve(options.root, options.config ?? "wrangler.toml");
  let raw: Record<string, any> = {};
  try {
    const text = boundedText(configPath);
    if (text.length > 1024 * 1024) throw new Error();
    raw = parse(text) as Record<string, any>;
  } catch {
    add(
      "CONFIG_PARSE",
      "error",
      "config",
      "Cannot read a valid bounded TOML configuration. Parser details are suppressed.",
    );
  }
  if (!validate(raw)) {
    add(
      "CONFIG_SCHEMA",
      "error",
      "config",
      "Configuration does not match the pinned Wrangler schema. Input values are suppressed.",
    );
    return {
      report: {
        target: options.target,
        ok: false,
        remote: "not-checked",
        findings,
      },
      effective: {},
      secretNames: [],
      options,
    };
  }
  let effective = { ...raw };
  if (remote) {
    const selected = raw.env?.[options.target];
    if (!selected)
      add(
        "ENV_MISSING",
        "error",
        "environment",
        "The explicit named environment is missing.",
      );
    effective = { ...raw, ...selected };
    for (const key of NON_INHERITED) effective[key] = selected?.[key];
    // Routes are inherited by Wrangler. This project requires explicit routing
    // for each remote target to prevent a preview from claiming production.
    if (
      !selected ||
      !Object.hasOwn(selected, "routes") ||
      !Object.hasOwn(selected, "workers_dev")
    )
      add(
        "ROUTING_EXPLICIT",
        "error",
        "routes",
        "Declare routes and workers_dev explicitly for this environment.",
      );
  }
  delete effective.env;
  function projectPath(path: string, relative: string) {
    if (path !== resolve(options.root, relative)) return false;
    let cursor = options.root;
    for (const part of relative.split("/")) {
      cursor = join(cursor, part);
      const stat = lstatSync(cursor, { throwIfNoEntry: false });
      if (stat?.isSymbolicLink()) return false;
      if (!stat) break;
    }
    return true;
  }
  const vars = effective.vars ?? {};
  for (const key of SECRET_NAMES)
    if (!key.endsWith("_CLIENT_ID") && Object.hasOwn(vars, key))
      add(
        "SECRET_IN_CONFIG",
        "error",
        "vars",
        "A secret belongs in secret storage, never plain configuration.",
      );
  const environment = remote ? "production" : "development";
  if (vars.ENVIRONMENT !== environment)
    add(
      "ENV_VALUE",
      "error",
      "vars.ENVIRONMENT",
      "Runtime environment does not match the target security policy. Preview also uses secure production cookies.",
    );
  if (
    !projectPath(
      resolve(dirname(configPath), effective.main ?? ""),
      "worker/index.ts",
    )
  )
    add(
      "ENTRYPOINT",
      "error",
      "main",
      "The Worker entry point must be worker/index.ts, not the retained Express server.",
    );
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(effective.compatibility_date ?? "") ||
    Number.isNaN(Date.parse(effective.compatibility_date)) ||
    (!Number.isNaN(Date.parse(effective.compatibility_date)) &&
      new Date(effective.compatibility_date).toISOString().slice(0, 10) !==
        effective.compatibility_date)
  )
    add(
      "COMPATIBILITY_DATE",
      "error",
      "compatibility_date",
      "A valid compatibility date is required.",
    );
  if (!effective.compatibility_flags?.includes("nodejs_compat"))
    add(
      "NODE_COMPAT",
      "error",
      "compatibility_flags",
      "The existing Worker requires nodejs_compat.",
    );
  if (
    effective.assets?.binding !== "ASSETS" ||
    effective.assets?.not_found_handling !== "single-page-application" ||
    !effective.assets?.run_worker_first?.includes("/api/*")
  )
    add(
      "ASSETS",
      "error",
      "assets",
      "ASSETS must serve the SPA while API paths reach the Worker first.",
    );
  if (
    !projectPath(
      resolve(dirname(configPath), effective.assets?.directory ?? ""),
      "dist/public",
    )
  )
    add(
      "ASSETS_DIRECTORY",
      "error",
      "assets",
      "Static assets must come from this project dist/public; private/source directories cannot be deployed as assets.",
    );
  const d1 = effective.d1_databases?.find((b: any) => b.binding === "DB");
  const bucket = effective.r2_buckets?.find((b: any) => b.binding === "BUCKET");
  const producer = effective.queues?.producers?.find(
    (b: any) => b.binding === "GENERATION_QUEUE",
  );
  const consumer = effective.queues?.consumers?.find(
    (b: any) => b.queue === producer?.queue,
  );
  const level = remote ? "error" : "warning";
  if (!d1) add("D1_BINDING", "error", "DB", "The database binding is missing.");
  else if (placeholder(d1.database_id) || !UUID.test(d1.database_id))
    add(
      "D1_ID",
      level,
      "DB",
      "A real D1 UUID is required for remote readiness.",
    );
  if (!bucket?.bucket_name || placeholder(bucket.bucket_name))
    add(
      "R2_BINDING",
      "error",
      "BUCKET",
      "An explicitly named asset bucket is required.",
    );
  if (!producer?.queue || !consumer)
    add(
      "QUEUE_BINDING",
      "error",
      "GENERATION_QUEUE",
      "A matching producer and consumer are required.",
    );
  if (
    !consumer?.dead_letter_queue ||
    consumer.dead_letter_queue === producer?.queue
  )
    add(
      "QUEUE_DLQ",
      "error",
      "queues",
      "A distinct dead-letter queue is required.",
    );
  else {
    const reader = effective.queues.consumers.find((x: any) => x.queue === consumer.dead_letter_queue);
    // The Worker tells the two queues apart by this ending, and would run a dead letter as new work.
    if (!String(consumer.dead_letter_queue).endsWith("-dlq"))
      add("QUEUE_DLQ_NAME", "error", "queues", "The name of the dead-letter queue must end in -dlq.");
    if (reader?.max_retries !== 100)
      add(
        "QUEUE_DLQ_READER",
        "error",
        "queues",
        "The dead-letter queue needs a reader with 100 retries, or lost messages go unnoticed.",
      );
  }
  if (
    consumer?.max_retries !== 3 ||
    consumer?.max_batch_size !== 5 ||
    consumer?.max_batch_timeout !== 5
  )
    add(
      "QUEUE_POLICY",
      "error",
      "queues",
      "Queue retry/batch settings must agree with the existing consumer policy.",
    );
  const bindings = effective.durable_objects?.bindings ?? [];
  try {
    const entry = resolve(dirname(configPath), effective.main ?? "");
    if (entry === resolve(options.root, "worker/index.ts")) {
      const text = boundedText(entry);
      if (text.length > 1024 * 1024) throw new Error();
      const source = ts.createSourceFile(
        "worker/index.ts",
        text,
        ts.ScriptTarget.Latest,
        true,
      );
      const names = new Set<string>();
      for (const statement of source.statements) {
        if (
          ts.isExportDeclaration(statement) &&
          statement.exportClause &&
          ts.isNamedExports(statement.exportClause)
        )
          for (const item of statement.exportClause.elements)
            names.add(item.name.text);
        if (
          ts.isClassDeclaration(statement) &&
          statement.modifiers?.some(
            (m) => m.kind === ts.SyntaxKind.ExportKeyword,
          ) &&
          statement.name
        )
          names.add(statement.name.text);
      }
      for (const name of ["GenerationJob", "SceneGraph", "WithdrawalLog", "UserFeed", "WorkSession"])
        if (!names.has(name))
          add(
            "DO_EXPORT",
            "error",
            "main",
            "The Worker entry point must explicitly export each configured Durable Object class.",
          );
    }
  } catch {
    add(
      "SOURCE_READ",
      "error",
      "main",
      "Cannot inspect the bounded Worker entry point.",
    );
  }
  const migrationClasses = (effective.migrations ?? []).flatMap(
    (m: any) => m.new_sqlite_classes ?? [],
  );
  for (const [name, cls] of [
    ["GENERATION_JOB", "GenerationJob"],
    ["SCENE_GRAPH", "SceneGraph"],
    ["WITHDRAWAL_LOG", "WithdrawalLog"],
    ["USER_FEED", "UserFeed"],
    ["WORK_SESSION", "WorkSession"],
  ]) {
    if (
      !bindings.some(
        (b: any) => b.name === name && b.class_name === cls && !b.script_name,
      )
    )
      add(
        "DO_BINDING",
        "error",
        name,
        "A local Worker Durable Object class binding is required.",
      );
    if (!migrationClasses.includes(cls))
      add(
        "DO_MIGRATION",
        "error",
        name,
        "The SQLite class must have its existing migration history.",
      );
  }
  const tags = (effective.migrations ?? []).map((m: any) => m.tag);
  if (new Set(tags).size !== tags.length || tags.some((t: any) => !t))
    add(
      "DO_TAG_DUPLICATE",
      "error",
      "migrations",
      "Durable Object migration tags must be unique and nonempty.",
    );
  const allNames = [
    effective.assets?.binding,
    effective.ai?.binding,
    ...(effective.d1_databases ?? []).map((x: any) => x.binding),
    ...(effective.r2_buckets ?? []).map((x: any) => x.binding),
    ...(effective.queues?.producers ?? []).map((x: any) => x.binding),
    ...bindings.map((x: any) => x.name),
    ...(effective.unsafe?.bindings ?? []).map((x: any) => x.name),
  ].filter(Boolean);
  if (new Set(allNames).size !== allNames.length)
    add(
      "BINDING_DUPLICATE",
      "error",
      "bindings",
      "Binding names must be unique across all configured resource types.",
    );
  for (const key of [
    "services",
    "hyperdrive",
    "vectorize",
    "browser",
    "dispatch_namespaces",
    "containers",
    "workflows",
    "vpc_services",
    "secrets_store_secrets",
  ])
    if (
      effective[key] &&
      (!Array.isArray(effective[key]) || effective[key].length)
    )
      add(
        "UNREVIEWED_BINDING",
        remote ? "error" : "warning",
        "bindings",
        "An additional binding type needs explicit preflight support before remote readiness can be claimed.",
      );
  const limits = [
    "RL_AUTH",
    "RL_GENERATION",
    "RL_DEFAULT",
    "RL_REVIEW_STRICT",
    "RL_REVIEW",
    "RL_REVIEW_ASSETS",
    "RL_MCP",
  ];
  const unsafe = effective.unsafe?.bindings ?? [];
  for (const name of limits)
    if (
      !unsafe.some(
        (b: any) =>
          b.name === name &&
          b.type === "ratelimit" &&
          b.simple?.limit > 0 &&
          b.simple?.period === 60,
      )
    )
      add(
        "RATE_BINDING",
        "error",
        name,
        "A configured rate limiter is required; production must not fail open.",
      );
  if (unsafe.some((binding: any) => binding.type !== "ratelimit"))
    add(
      "UNREVIEWED_BINDING",
      remote ? "error" : "warning",
      "unsafe",
      "Only reviewed rate-limit unsafe bindings are supported.",
    );
  const namespaces = unsafe
    .filter((b: any) => b.type === "ratelimit")
    .map((b: any) => String(b.namespace_id));
  if (new Set(namespaces).size !== namespaces.length)
    add(
      "RATE_NAMESPACE",
      "error",
      "unsafe",
      "Rate-limit namespaces must be distinct.",
    );
  // The merge gate inspects one target, so a migration directory that only
  // another environment names would escape the history comparison (#485).
  const otherDatabases = [
    ...(remote ? (raw.d1_databases ?? []) : []),
    ...Object.entries(raw.env ?? {}).flatMap(([name, value]: [string, any]) =>
      name === options.target ? [] : (value?.d1_databases ?? []),
    ),
  ];
  if (
    otherDatabases.some(
      (binding: any) =>
        !projectPath(
          resolve(dirname(configPath), binding?.migrations_dir ?? MIGRATIONS_DIR),
          MIGRATIONS_DIR,
        ),
    )
  )
    add(
      "MIGRATION_PATH",
      "error",
      "d1_databases",
      "Every environment must use this project migration directory, including environments other than the selected target.",
    );
  let migrationDigest: string | undefined;
  const migrationFiles: D1Entry[] = [];
  let migrationsRead = false;
  try {
    const directory = resolve(
      dirname(configPath),
      d1?.migrations_dir ?? MIGRATIONS_DIR,
    );
    if (!projectPath(directory, MIGRATIONS_DIR)) {
      add(
        "MIGRATION_PATH",
        "error",
        "migrations",
        "Only this project migration directory is accepted.",
      );
      throw new Error();
    }
    const files = readdirSync(directory)
      .filter((f) => f.endsWith(".sql"))
      .sort();
    if (!files.length) throw new Error();
    const hash = createHash("sha256");
    for (const file of files) {
      if (lstatSync(join(directory, file)).isSymbolicLink()) {
        add(
          "MIGRATION_SYMLINK",
          "error",
          "migrations",
          "SQL migration symlinks are not accepted.",
        );
        throw new Error();
      }
      if (!/^(\d+)_/.test(file))
        add(
          "MIGRATION_NAME",
          "error",
          "migrations",
          "Migration filenames require a numeric prefix.",
        );
      const bytes = readFileSync(join(directory, file));
      migrationFiles.push({ name: file, sha256: sha256(bytes) });
      hash.update(file).update("\0").update(bytes).update("\0");
    }
    for (const group of duplicateNumbers(files))
      if (group.historic)
        add(
          "MIGRATION_NUMBER_DUPLICATE",
          "warning",
          "migrations",
          "A migration numeric prefix is duplicated. Preserve applied filenames and reconcile full-name history before remote application.",
        );
      else
        add(
          "MIGRATION_NUMBER_DUPLICATE",
          "error",
          "migrations",
          "A new migration reuses an existing numeric prefix. Only the two recorded 0004 files may share a number; renumber the new migration.",
        );
    migrationsRead = true;
    migrationDigest = hash.digest("hex");
  } catch {
    add(
      "MIGRATION_FILES",
      "error",
      "migrations",
      "Cannot inspect a nonempty SQL migration directory.",
    );
  }
  // History preservation (#485, #486): the candidate must contain every
  // earlier D1 file byte for byte under its name, and must start with the whole
  // earlier Durable Object sequence. See docs/deployment.md for the bases.
  const history = (found: HistoryFinding[]) => {
    for (const f of found)
      if (!findings.some((x) => x.code === f.code && x.field === f.field))
        add(f.code, "error", f.field, f.message);
  };
  const objectHistory: unknown[] = Array.isArray(effective.migrations)
    ? effective.migrations
    : [];
  // Every target's sequence is compared, not only the selected one: CI runs a
  // single target, and an environment-level `migrations` key replaces the
  // inherited list for that environment alone (#486).
  const base = options.historyBase;
  const targets = [
    ...new Set([
      "local",
      ...Object.keys(raw.env ?? {}),
      ...Object.keys((base && base !== "unavailable" && base.config?.env) || {}),
    ]),
  ].filter((name) => name !== options.target);
  if (
    Object.values(raw.env ?? {}).some(
      (value: any) => value && Object.hasOwn(value, "migrations"),
    )
  )
    add(
      "DO_HISTORY_ENVIRONMENT",
      "error",
      "env.migrations",
      "A named environment declares its own Durable Object migrations. All targets share the one top-level history; remove the environment-level list.",
    );
  let manifest: Manifest | undefined;
  try {
    const path = resolve(options.root, MANIFEST_PATH);
    if (!projectPath(path, MANIFEST_PATH)) throw new Error();
    manifest = parseManifest(JSON.parse(boundedText(path)));
  } catch {
    add(
      "MIGRATION_MANIFEST",
      "error",
      MANIFEST_PATH,
      "The committed migration history manifest is missing or malformed.",
    );
  }
  if (manifest) {
    if (migrationsRead) {
      const d1 = compareD1(manifest.d1, migrationFiles);
      // A file the manifest does not list is either new or an entry the
      // manifest lost. Only the base commit can tell the two apart.
      const atBase = new Map(
        base && base !== "unavailable"
          ? base.d1.map((entry) => [entry.name, entry.sha256])
          : [],
      );
      const lost = new Set(
        migrationFiles
          .filter(
            (file) =>
              d1.additions.includes(file.name) &&
              atBase.get(file.name) === file.sha256,
          )
          .map((file) => file.name),
      );
      const misordered = new Set<string>();
      for (const finding of d1.findings) {
        if (finding.code !== "MIGRATION_ORDER") history([finding]);
        else if (lost.has(finding.field)) continue;
        else {
          misordered.add(finding.field);
          history([
            base && base !== "unavailable"
              ? finding
              : {
                  ...finding,
                  message:
                    "A D1 migration that the manifest does not record is numbered before the newest recorded one. If it is new, number it after the newest. If it already existed, the manifest lost its entry: restore that entry and leave the file as it is.",
                },
          ]);
        }
      }
      for (const name of d1.additions)
        if (lost.has(name))
          add(
            "MIGRATION_MANIFEST_INCOMPLETE",
            "error",
            name,
            "A D1 migration that exists unchanged at the base commit has no manifest entry. Restore the entry; the migration itself must not be renumbered.",
          );
        else if (!misordered.has(name))
          add(
            "MIGRATION_UNRECORDED",
            "error",
            name,
            "A D1 migration is not in the history manifest. Append it with npm run history:record.",
          );
    }
    history(compareDurableObjects(manifest.durableObjects, objectHistory));
    for (const name of targets)
      history(
        compareDurableObjects(
          manifest.durableObjects,
          durableObjectHistory(raw, name),
        ),
      );
    if (objectHistory.length > manifest.durableObjects.length)
      add(
        "DO_HISTORY_UNRECORDED",
        "error",
        "migrations",
        "A Durable Object migration is not in the history manifest. Append it with npm run history:record.",
      );
  }
  if (base === "unavailable")
    add(
      "HISTORY_BASE",
      "error",
      "history-base",
      "The requested base commit could not be read from Git, so migration history was not compared with it.",
    );
  else if (base) {
    if (migrationsRead) history(compareD1(base.d1, migrationFiles).findings);
    history(
      compareDurableObjects(
        durableObjectHistory(base.config, options.target),
        objectHistory,
      ),
    );
    for (const name of targets)
      history(
        compareDurableObjects(
          durableObjectHistory(base.config, name),
          durableObjectHistory(raw, name),
        ),
      );
    if (base.manifest && manifest)
      history(compareManifests(base.manifest, manifest));
  }
  const secretNames = options.secretNames ?? [];
  if (
    secretNames.some(
      (name) => !(SECRET_NAMES as readonly string[]).includes(name),
    )
  )
    add(
      "SECRET_METADATA",
      "error",
      "secrets",
      "Secret metadata must contain known names only, never values.",
    );
  if (!secretNames.includes("SESSION_SECRET"))
    add(
      "SESSION_SECRET",
      level,
      "SESSION_SECRET",
      "Session signing secret presence has not been established.",
    );
  if (
    remote &&
    (placeholder(effective.account_id) ||
      !/^[a-f0-9]{32}$/i.test(effective.account_id ?? ""))
  )
    add(
      "ACCOUNT_ID",
      "error",
      "account_id",
      "An explicit account ID is required; ambient login selection is insufficient.",
    );
  const intent = options.intent;
  if (
    intent &&
    (typeof intent !== "object" ||
      Object.keys(intent).some(
        (k) =>
          ![
            "target",
            "accountId",
            "workerName",
            "databaseId",
            "bucketName",
            "queueName",
            "deadLetterQueue",
            "publicOrigin",
            "bucketJurisdiction",
            "newWorker",
            "pagesProject",
          ].includes(k),
      ) ||
      [
        "accountId",
        "workerName",
        "databaseId",
        "bucketName",
        "queueName",
        "deadLetterQueue",
        "publicOrigin",
      ].some((k) => typeof (intent as any)[k] !== "string") ||
      (intent.newWorker !== undefined && typeof intent.newWorker !== "boolean") ||
      (intent.pagesProject !== undefined &&
        !(typeof intent.pagesProject === "string" && /^[a-z0-9][a-z0-9-]{0,57}$/.test(intent.pagesProject))))
  )
    add(
      "INTENT_SCHEMA",
      "error",
      "intent",
      "Deployment intent has an invalid shape. Input values are suppressed.",
    );
  if (remote) {
    if (!intent || intent.target !== options.target)
      add(
        "INTENT_REQUIRED",
        "error",
        "intent",
        "Supply a target-specific owner-reviewed deployment intent.",
      );
    else {
      if (
        (bucket?.jurisdiction ?? "default") !==
        (intent.bucketJurisdiction ?? "default")
      )
        add(
          "TARGET_MISMATCH",
          "error",
          "bucketJurisdiction",
          "Bucket jurisdiction differs from the reviewed intent.",
        );
      const pairs: [unknown, unknown, string][] = [
        [effective.account_id, intent.accountId, "account"],
        [effective.name, intent.workerName, "worker"],
        [d1?.database_id, intent.databaseId, "database"],
        [bucket?.bucket_name, intent.bucketName, "bucket"],
        [producer?.queue, intent.queueName, "queue"],
        [
          consumer?.dead_letter_queue,
          intent.deadLetterQueue,
          "deadLetterQueue",
        ],
        [vars.PUBLIC_ORIGIN, intent.publicOrigin, "origin"],
      ];
      for (const [actual, expected, field] of pairs)
        if (placeholder(expected) || actual !== expected)
          add(
            "TARGET_MISMATCH",
            "error",
            field,
            "Configured target does not match the reviewed intent. Values are suppressed.",
          );
    }
    try {
      const url = new URL(vars.PUBLIC_ORIGIN);
      if (
        url.protocol !== "https:" ||
        url.username ||
        url.password ||
        url.port ||
        url.hostname.length > 253 ||
        url.pathname !== "/" ||
        url.search ||
        url.hash ||
        placeholder(url.hostname) ||
        url.hostname === "localhost" ||
        /\.(?:test|invalid|example|localhost|local|internal)$/.test(
          url.hostname,
        ) ||
        /^[\d.]+$/.test(url.hostname) ||
        url.hostname.includes(":") ||
        !url.hostname.includes(".")
      )
        throw new Error();
      if (
        !intent?.pagesProject &&
        !(effective.workers_dev && url.hostname.endsWith(".workers.dev")) &&
        !effective.routes?.some((route: any) => routeCovers(route, url))
      )
        add(
          "ORIGIN_ROUTE",
          "error",
          "routes",
          "The reviewed public origin is not covered by the selected routing configuration.",
        );
    } catch {
      add(
        "PUBLIC_ORIGIN",
        "error",
        "PUBLIC_ORIGIN",
        "A real HTTPS origin without path, query or credentials is required.",
      );
    }
    if (intent?.pagesProject) {
      // A route on the origin would take live traffic away from Pages.
      if (effective.workers_dev || effective.routes?.length)
        add(
          "PAGES_ROUTE",
          "error",
          "routes",
          "Pages serves this origin, so the Worker must have no route or workers.dev endpoint of its own.",
        );
    } else if (!effective.workers_dev && !effective.routes?.length)
      add(
        "PUBLIC_ROUTE",
        "error",
        "routes",
        "No public route or workers.dev endpoint is enabled.",
      );
    if (effective.route !== undefined)
      add(
        "ROUTE_SINGULAR",
        "error",
        "routes",
        "Use explicit per-environment routes arrays; an inherited singular route is not accepted.",
      );
    // Preview resources and quotas must never silently reuse production.
    const other =
      raw.env?.[options.target === "preview" ? "production" : "preview"];
    if (other) {
      for (const [a, b, field] of [
        [effective.name, other.name, "worker"],
        [
          d1?.database_id,
          other.d1_databases?.find((x: any) => x.binding === "DB")?.database_id,
          "database",
        ],
        [
          bucket?.bucket_name,
          other.r2_buckets?.find((x: any) => x.binding === "BUCKET")
            ?.bucket_name,
          "bucket",
        ],
        [
          producer?.queue,
          other.queues?.producers?.find(
            (x: any) => x.binding === "GENERATION_QUEUE",
          )?.queue,
          "queue",
        ],
        [
          consumer?.dead_letter_queue,
          other.queues?.consumers?.[0]?.dead_letter_queue,
          "deadLetterQueue",
        ],
        [vars.PUBLIC_ORIGIN, other.vars?.PUBLIC_ORIGIN, "origin"],
      ])
        if (a && b && !placeholder(a) && a === b)
          add(
            "ENV_SHARED",
            "error",
            field,
            "Preview and production must use separate targets.",
          );
      const otherNs = (other.unsafe?.bindings ?? [])
        .filter((b: any) => b.type === "ratelimit")
        .map((b: any) => String(b.namespace_id));
      if (namespaces.some((id: string) => otherNs.includes(id)))
        add(
          "ENV_SHARED",
          "error",
          "unsafe",
          "Preview and production must not share rate-limit namespaces.",
        );
    }
  }
  const register: Record<string, { termsStatus: string }> =
      options.register ?? providers,
    prices = options.prices ?? priceTable;
  const required = new Set(options.capabilities ?? []);
  const capabilities: {
    id: Capability;
    provider: string;
    secret?: string;
    kind: string;
    quality: string;
    configured: boolean;
  }[] = [
    {
      id: "breakdown",
      provider: "workersai",
      kind: "breakdown",
      quality: "draft",
      configured: !!effective.ai,
    },
    {
      id: "vision",
      provider: "workersai-vision",
      kind: "breakdown",
      quality: "draft",
      configured: false,
    },
    {
      id: "world",
      provider: "worldlabs",
      secret: "WORLDLABS_API_KEY",
      kind: "world",
      quality: "draft",
      configured: secretNames.includes("WORLDLABS_API_KEY"),
    },
    {
      id: "sam3d",
      provider: "sam3d",
      secret: "SAM3D_API_KEY",
      kind: "image_layout",
      quality: "draft",
      configured: secretNames.includes("SAM3D_API_KEY"),
    },
    {
      id: "segmentation",
      provider: "tripo",
      secret: "TRIPO_API_KEY",
      kind: "segmentation",
      quality: "draft",
      configured: false,
    },
    {
      id: "tripo",
      provider: "tripo",
      secret: "TRIPO_API_KEY",
      kind: "object",
      quality: "draft",
      configured: secretNames.includes("TRIPO_API_KEY"),
    },
    {
      id: "meshy",
      provider: "meshy",
      secret: "MESHY_API_KEY",
      kind: "object",
      quality: "draft",
      configured: secretNames.includes("MESHY_API_KEY"),
    },
  ];
  for (const cap of capabilities) {
    const severity =
      remote && (required.has(cap.id) || cap.configured) ? "error" : "warning";
    if (register[cap.provider]?.termsStatus !== "confirmed")
      add(
        "PROVIDER_UNCONFIRMED",
        severity,
        cap.id,
        "Provider register clearance is unconfirmed or blocked; historical shipped exceptions do not establish deployment acceptance.",
      );
    for (const quality of ["world", "meshy", "tripo"].includes(cap.id)
      ? ["draft", "final"]
      : [cap.quality]) {
      const price = prices.find(
        (p) =>
          p.kind === cap.kind &&
          p.provider === cap.provider &&
          p.quality === quality,
      );
      if (
        !price ||
        !Number.isFinite(price.credits) ||
        price.credits <= 0 ||
        !Number.isFinite(price.minutes) ||
        price.minutes <= 0
      )
        add(
          "PROVIDER_PRICE",
          severity,
          cap.id,
          "A finite positive owner-approved product quote is missing. No price is inferred.",
        );
    }
    if (required.has(cap.id) && cap.secret && !secretNames.includes(cap.secret))
      add(
        "PROVIDER_SECRET",
        remote ? "error" : "warning",
        cap.id,
        "Required provider credential presence is not established.",
      );
    if (
      required.has(cap.id) &&
      ["breakdown", "vision"].includes(cap.id) &&
      effective.ai?.binding !== "AI"
    )
      add(
        "AI_BINDING",
        remote ? "error" : "warning",
        cap.id,
        "The required AI binding is missing.",
      );
  }
  if (required.has("sam3d") || secretNames.includes("SAM3D_API_KEY")) {
    try {
      const u = new URL(vars.SAM3D_ENDPOINT);
      if (
        u.username ||
        u.password ||
        u.origin !== "https://api.runpod.ai" ||
        !/^\/v2\/[A-Za-z0-9_-]+\/?$/.test(u.pathname) ||
        u.search ||
        u.hash
      )
        throw new Error();
    } catch {
      add(
        "SAM3D_ENDPOINT",
        level,
        "SAM3D_ENDPOINT",
        "A valid RunPod HTTPS endpoint is required.",
      );
    }
  }
  for (const [client, secret] of [
    ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"],
    ["X_CLIENT_ID", "X_CLIENT_SECRET"],
  ]) {
    const hasClient = !!vars[client] || secretNames.includes(client);
    if (hasClient !== secretNames.includes(secret))
      add(
        "OAUTH_PAIR",
        level,
        "oauth",
        "An OAuth client id and secret must be configured together.",
      );
  }
  if (
    secretNames.includes("STRIPE_SECRET_KEY") !==
    secretNames.includes("STRIPE_WEBHOOK_SECRET")
  )
    add(
      "BILLING_PAIR",
      level,
      "billing",
      "Stripe API and webhook credentials must be configured together.",
    );
  if (required.has("cad"))
    add(
      "CAD_UNIMPLEMENTED",
      remote ? "error" : "warning",
      "cad",
      "Zoo text-to-CAD has no executable provider integration. Existing local strict parametric STEP is separate. Product/data permission, quote, host/runtime and credentials remain owner requirements.",
    );
  if (vars.AI_GATEWAY_ID && !effective.ai)
    add(
      "GATEWAY_WITHOUT_AI",
      "error",
      "AI_GATEWAY_ID",
      "Gateway configuration requires an AI binding.",
    );
  if (!vars.AI_GATEWAY_ID)
    add(
      "GATEWAY_OPTIONAL",
      "info",
      "AI_GATEWAY_ID",
      "AI Gateway is not configured; no gateway routing is claimed.",
    );
  if (required.has("world") || secretNames.includes("WORLDLABS_API_KEY"))
    add(
      "WORLD_RETIREMENT",
      "warning",
      "world",
      "Owner must reconcile the documented World API retirement and real-output acceptance before enabling this capability.",
    );
  add(
    "LIVE_ACCEPTANCE",
    "info",
    "providers",
    "Metadata and configuration do not establish live model access, GPU performance, licensing acceptance or provider quality.",
  );
  const report: Report = {
    target: options.target,
    ok: !findings.some((f) => f.level === "error"),
    remote: "not-checked",
    findings,
    migrationDigest,
  };
  return { report, effective, intent, secretNames, options };
}

export function parseSecretNames(value: unknown): string[] {
  if (!Array.isArray(value)) throw new Error("Invalid secret metadata");
  const names = value.map((item) =>
    typeof item === "string"
      ? item
      : item &&
          typeof item === "object" &&
          Object.keys(item).every((k) => ["name", "type"].includes(k)) &&
          typeof item.name === "string"
        ? item.name
        : null,
  );
  if (
    names.some(
      (n) => n === null || !(SECRET_NAMES as readonly string[]).includes(n),
    )
  )
    throw new Error("Invalid secret metadata");
  return [...new Set(names as string[])];
}
export function exitCode(report: Report) {
  return !report.ok
    ? 1
    : report.target !== "local" && report.remote !== "verified"
      ? 2
      : 0;
}
