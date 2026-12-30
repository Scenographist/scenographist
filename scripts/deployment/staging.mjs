/**
 * The staging rehearsal of docs/first-release-runbook.md as a few commands:
 *
 *   prepare  makes the checkouts; needs no Cloudflare access
 *   create   makes the staging database, bucket, queues and Pages project
 *   old      puts the 8 December version there, so there is something to go back to
 *   release  puts release 1 over it: copy of the database, migrations, Worker, front end, smoke
 *   back     goes back to the 8 December version; `release` then releases again
 *
 * Every name it writes to is a constant below. A write that names anything else is refused
 * before it is sent, because the account also holds production and other products.
 * It needs only Node, so it runs before anything is installed.
 */
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

export const RELEASE = "a182cc46541ea7843041fdb375f8bb75e189850f";
export const OLD = "4489febadc783990fa0b67038d40c048bb729c26";
export const NAMES = {
  worker: "scenographist-preview",
  database: "scenographist-preview",
  bucket: "scenographist-preview-assets",
  queue: "scenographist-preview-generation",
  deadLetterQueue: "scenographist-preview-generation-dlq",
  pages: "scenographist-staging",
};
/** Migrations that release 1 adds: 0013 to 0037. */
export const PENDING = 23;
const PRODUCTION_DATABASE = "scenographist-production";
const API = "https://api.cloudflare.com/client/v4";
export class Stop extends Error {}
const stop = (message) => { throw new Stop(message); };

// ---- what may be sent ----------------------------------------------------------

const CREATES = [
  [/^\/accounts\/[0-9a-f]{32}\/d1\/database$/, { name: NAMES.database }],
  [/^\/accounts\/[0-9a-f]{32}\/r2\/buckets$/, { name: NAMES.bucket }],
  [/^\/accounts\/[0-9a-f]{32}\/queues$/, { queue_name: NAMES.queue }],
  [/^\/accounts\/[0-9a-f]{32}\/queues$/, { queue_name: NAMES.deadLetterQueue }],
  [/^\/accounts\/[0-9a-f]{32}\/pages\/projects$/, { name: NAMES.pages, production_branch: "main" }],
];
/** Reads go through. The only writes are the five creations, word for word. */
export function allowedRequest(method, path, body) {
  return method === "GET" || (method === "POST" &&
    CREATES.some(([pattern, exact]) => pattern.test(path) && JSON.stringify(body) === JSON.stringify(exact)));
}
/** A command that gets the token must name staging, and nothing of production. */
export function allowedCommand(args) {
  const pair = (flag, value) => args.some((a, i) => a === flag && args[i + 1] === value) && args.filter(a => a === flag).length === 1;
  return !args.some(a => /production/i.test(a) || /^--(env|target|project-name|name)=/.test(a)) &&
    (pair("--env", "preview") || pair("--target", "preview") || pair("--project-name", NAMES.pages));
}

// ---- files -------------------------------------------------------------------

/** Fills in the staging part of wrangler.toml. The rest, production included, keeps its placeholders. */
export function stagingConfig(text, { accountId, databaseId, origin }) {
  const start = text.indexOf("[env.preview]"), end = text.indexOf("\n[env.production]");
  if (start < 0 || end < start) stop("wrangler.toml has no [env.preview] part before [env.production].");
  let part = text.slice(start, end);
  for (const [key, value] of Object.entries({ account_id: accountId, database_id: databaseId, PUBLIC_ORIGIN: origin })) {
    const line = new RegExp(`^${key} = ".*"$`, "gm");
    if (part.match(line)?.length !== 1) stop(`[env.preview] should have exactly one ${key}.`);
    part = part.replace(line, `${key} = ${JSON.stringify(value)}`);
  }
  return text.slice(0, start) + part + text.slice(end);
}
export const stagingIntent = ({ accountId, databaseId, origin }, newWorker) => ({
  target: "preview", accountId, workerName: NAMES.worker, databaseId, bucketName: NAMES.bucket, queueName: NAMES.queue,
  deadLetterQueue: NAMES.deadLetterQueue, publicOrigin: origin, pagesProject: NAMES.pages, newWorker,
});
/** The Pages folder in Git names the production Worker, so staging gets its own config. */
export const pagesConfig = (checkout) => [
  `name = "${NAMES.pages}"`, `compatibility_date = "2026-08-01"`, `pages_build_output_dir = "../${checkout}/dist/public"`, "",
  "[[services]]", `binding = "SCENOGRAPHIST_API"`, `service = "${NAMES.worker}"`, "",
].join("\n");
/** The migration files a Wrangler list names, without repeats. */
export const listed = (output) => [...new Set(output.match(/\b\d{4}_[\w.-]+\.sql\b/g) ?? [])].sort();

// ---- the steps ------------------------------------------------------------------

const tools = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/** `world` holds everything that touches the outside, so a test can stand in for it. */
export function steps(world) {
  const { base, run, request, read, write, exists, say, confirm, pause, probe } = world;
  const at = (...parts) => join(base, ...parts);
  const statePath = at("staging-private", "state.json");
  const state = () => exists(statePath) ? JSON.parse(read(statePath)) : stop("Run `create` first.");
  const save = (next) => write(statePath, JSON.stringify(next, null, 2) + "\n", 0o600);
  const api = (method, path, body) => {
    if (!allowedRequest(method, path, body)) stop(`Refused: ${method} ${path} is not one of the staging creations.`);
    return request(method, path, body);
  };
  /** Runs a command that gets the token. */
  const cloudflare = async (cwd, file, args, what, options = {}) => {
    if (!allowedCommand(args.map(a => a.replaceAll(base, "")))) stop(`Refused: "${what}" does not name staging.`);
    say(`> ${what}`);
    const result = await run(cwd, file, args, { ...options, token: true });
    if (result.code !== 0) stop(`"${what}" failed. Nothing after it was started.`);
    return result.output;
  };
  const wrangler = (checkout, args, what, options) =>
    cloudflare(at(checkout), "node", ["node_modules/wrangler/bin/wrangler.js", ...args, "--env", "preview", "--config", "wrangler.local.toml"], what, options);
  const tool = (checkout, script, args, what) => cloudflare(at(checkout), "node", ["--import", "tsx", join(world.tools, "scripts/deployment", script), ...args,
    "--target", "preview", "--intent", "deployment/preview.local.json", "--config", "wrangler.local.toml", "--online"], what, { show: true });

  const live = async ({ accountId }) => {
    const deployments = (await api("GET", `/accounts/${accountId}/workers/scripts/${NAMES.worker}/deployments`))?.deployments;
    const versions = deployments?.[0]?.versions ?? [];
    return versions.length === 1 ? versions[0].version_id : deployments?.length ? stop("The staging Worker serves more than one version.") : null;
  };
  const deployPages = async (checkout) => {
    write(at("staging-pages", "wrangler.toml"), pagesConfig(checkout));
    await cloudflare(at("staging-pages"), "node", [at(checkout, "node_modules/wrangler/bin/wrangler.js"), "pages", "deploy", at(checkout, "dist/public"),
      "--project-name", NAMES.pages, "--branch", "main", "--force"], `deploy the front end of ${checkout}`, { show: true });
  };
  const files = (checkout, known, newWorker) =>
    write(at(checkout, "deployment/preview.local.json"), JSON.stringify(stagingIntent(known, newWorker), null, 2) + "\n", 0o600);

  return {
    async prepare() {
      const git = async (args, cwd = world.tools) => {
        const result = await run(cwd, "git", args);
        return result.code === 0 ? result.output.trim() : stop(`git ${args[0]} failed.`);
      };
      for (const [name, commit] of [["release", RELEASE], ["staging-old", OLD]]) {
        if (!exists(at(name))) await git(["worktree", "add", "--detach", at(name), commit]);
        if (await git(["rev-parse", "HEAD"], at(name)) !== commit) stop(`${at(name)} exists and holds another commit. Move it away first.`);
        if (!exists(at(name, "node_modules"))) {
          say(`> install the packages of ${name}`);
          if ((await run(at(name), "npm", ["ci", "--no-audit", "--no-fund"], { show: true })).code !== 0) stop(`npm ci failed in ${name}.`);
        }
      }
      if (!exists(join(world.tools, "node_modules"))) world.link(at("release", "node_modules"), join(world.tools, "node_modules"));
      const exclude = resolve(world.tools, await git(["rev-parse", "--git-path", "info/exclude"]));
      const lines = exists(exclude) ? read(exclude) : "";
      if (!lines.split("\n").includes("wrangler.local.toml")) write(exclude, `${lines}${!lines || lines.endsWith("\n") ? "" : "\n"}wrangler.local.toml\n`);
      say("Ready. Nothing was sent to Cloudflare. Next: create");
    },

    async create() {
      if (!exists(at("release", "node_modules")) || !exists(at("staging-old", "node_modules"))) stop("Run `prepare` first.");
      const accounts = await api("GET", "/accounts?per_page=50");
      const accountId = world.accountId ?? (accounts?.length === 1 ? accounts[0].id : stop("This token sees several accounts, or none. Set CLOUDFLARE_ACCOUNT_ID."));
      if (!/^[0-9a-f]{32}$/.test(accountId)) stop("The account id is not valid.");
      const account = `/accounts/${accountId}`;
      const database = async (name) => (await api("GET", `${account}/d1/database?name=${name}&per_page=100`))?.find(d => d.name === name);
      if (!await database(PRODUCTION_DATABASE)) stop("This is not the account that holds Scenographist, or the token cannot read D1.");
      const queues = async () => (await api("GET", `${account}/queues?per_page=100`))?.map(q => q.queue_name) ?? [];
      const before = {
        [`database ${NAMES.database}`]: await database(NAMES.database),
        [`private bucket ${NAMES.bucket}`]: await api("GET", `${account}/r2/buckets/${NAMES.bucket}`),
        [`queue ${NAMES.queue}`]: (await queues()).includes(NAMES.queue),
        [`queue ${NAMES.deadLetterQueue}`]: (await queues()).includes(NAMES.deadLetterQueue),
        [`Pages project ${NAMES.pages}`]: await api("GET", `${account}/pages/projects/${NAMES.pages}`),
      };
      if (!exists(statePath) && Object.values(before).some(Boolean))
        stop(`These exist already, and this script did not make them: ${Object.keys(before).filter(k => before[k]).join(", ")}. Look at them first.`);
      const missing = Object.keys(before).filter(k => !before[k]);
      if (missing.length) await confirm(`This creates in Cloudflare: ${missing.join(", ")}.`);
      // From here on, what exists was made by this script, also after a failure half way.
      if (!exists(statePath)) save({ accountId });
      const urls = ["/d1/database", "/r2/buckets", "/queues", "/queues", "/pages/projects"];
      for (const [i, name] of Object.keys(before).entries()) if (!before[name]) {
        say(`> create ${name}`);
        await api("POST", account + urls[i], CREATES[i][1]);
      }
      const databaseId = (await database(NAMES.database))?.uuid ?? stop("The new database cannot be read back.");
      const project = await api("GET", `${account}/pages/projects/${NAMES.pages}`);
      if (!/^[a-z0-9-]+\.pages\.dev$/.test(project?.subdomain ?? "")) stop("The Pages project has no pages.dev address yet. Run `create` again in a minute.");
      if (project.production_branch !== "main") stop("The Pages project's production branch is not main.");
      const known = { accountId, databaseId, origin: `https://${project.subdomain}` };
      save({ ...state(), ...known });
      for (const checkout of ["staging-old", "release"]) {
        write(at(checkout, "wrangler.local.toml"), stagingConfig(read(at(checkout, "wrangler.toml")), known), 0o600);
        files(checkout, known, checkout === "staging-old");
      }
      const secrets = at("staging-old", "deployment/preview.secrets.json");
      if (!exists(secrets)) write(secrets, JSON.stringify({ SESSION_SECRET: randomBytes(32).toString("hex") }) + "\n", 0o600);
      if (!exists(at("staging-pages"))) world.copy(at("release", "cloudflare-pages"), at("staging-pages"));
      say(`Created. The staging address will be ${known.origin}. Next: old`);
    },

    async old() {
      const known = state();
      if (!known.origin) stop("Run `create` again: it did not finish.");
      if (known.oldVersion) stop("The 8 December version was already deployed. Use `release` or `back`.");
      await confirm(`This puts the 8 December version on ${known.origin}.`);
      // A retry after the Worker arrived goes straight to the front end: the check asks for one by then.
      const first = !await live(known);
      files("staging-old", known, first);
      if (first) {
        say("> record the migrations of the 8 December version (local file)");
        if ((await run(at("staging-old"), "node", ["--import", "tsx", join(world.tools, "scripts/deployment/history.ts"), "wrangler.local.toml"])).code !== 0) stop("The migration list could not be made.");
        const secrets = ["--secrets-file", "deployment/preview.secrets.json"];
        await tool("staging-old", "operate.ts", ["migrate", ...secrets], "create the tables");
        await tool("staging-old", "operate.ts", ["deploy", ...secrets], "deploy the 8 December Worker");
      }
      await deployPages("staging-old");
      files("staging-old", known, false);
      await tool("staging-old", "cli.ts", [], "check staging as it is now");
      if (!(await probe(known.origin)).healthy) stop(`${known.origin} does not answer yet. Wait a minute, then run \`old\` again.`);
      const oldVersion = await live(known);
      if (!oldVersion) stop("The Worker's version cannot be read back.");
      save({ ...known, oldVersion });
      say(`Done. Open ${known.origin}, make an account with invented data, a scene and a take, and leave a tab open with an unsaved draft. Next: release`);
    },

    async release() {
      const known = state();
      if (!known.oldVersion) stop("Run `old` first: there must be something to go back to.");
      await confirm(`This puts release 1 (a182cc46) on ${known.origin}.`);
      files("release", known, false);
      await tool("release", "cli.ts", [], "check the target");
      const pending = async () => listed(await wrangler("release", ["d1", "migrations", "list", "DB", "--remote"], "list the migrations that are not applied"));
      const waiting = await pending();
      if (waiting.length) {
        // Fewer is right only when an earlier run of this step stopped half way.
        if (waiting.at(-1) !== "0037_password_resets.sql" || waiting.length > PENDING || (!known.migrating && waiting.length !== PENDING))
          stop(`Expected ${PENDING} migrations, 0013 to 0037, and found ${waiting.length}.`);
        if (!known.migrating) {
          await wrangler("release", ["d1", "export", "DB", "--remote", "--skip-confirmation", "--output", at("staging-private", "before-release-1.sql")], "copy the database");
          known.migrating = true;
          save(known);
        }
        await tool("release", "operate.ts", ["migrate"], "apply the migrations");
        if ((await pending()).length) stop("Some migrations are still waiting.");
      }
      await tool("release", "operate.ts", ["deploy"], "deploy the Worker of release 1");
      if ((await probe(known.origin, RELEASE)).revision !== RELEASE)
        stop("The Worker does not say that it is a182cc46. The front end was not changed. Run `back`.");
      await deployPages("release");
      say("> smoke test");
      const smoke = await run(at("release"), "npm", ["run", "smoke:deployment", "--", known.origin, "production", "--build", "dist/public/build.json", "--api-release", "dist/api-release.json"], { show: true });
      if (smoke.code !== 0) stop("The smoke test failed. If it says that no browser could start, run `npx playwright install chromium` in the release folder and then `release` again. Otherwise run `release` once more, and if it fails again, `back`.");
      say(`Release 1 is on staging. Check at ${known.origin}: the open tab saves its draft once, the scene and the take look the same, and sign-in, upload and download work. Next: back, then release again`);
    },

    async back() {
      const known = state();
      if (!known.oldVersion) stop("There is no earlier version to go back to.");
      await confirm(`This puts the 8 December version back on ${known.origin}. The database keeps its new tables.`);
      say(`First the front end. In the Cloudflare dashboard: Workers & Pages, ${NAMES.pages}, Deployments, the oldest deployment, "Rollback to this deployment".`);
      await pause("Press Enter when the dashboard says it is done.");
      await wrangler("release", ["rollback", known.oldVersion, "--message", "Staging rehearsal of going back", "--yes"], "put the earlier Worker back", { show: true });
      if (await live(known) !== known.oldVersion) stop("The Worker is not on the earlier version.");
      const now = await probe(known.origin);
      if (!now.healthy || now.revision === RELEASE) stop("The site does not answer as the earlier version.");
      say(`Gone back. Check at ${known.origin} that the scene and the take still open, also ones changed after the release. Next: release`);
    },
  };
}

// ---- the real world -------------------------------------------------------------

function realWorld(token) {
  const ask = async (question) => {
    const lines = createInterface({ input: process.stdin, output: process.stdout });
    try { return (await lines.question(question)).trim(); } finally { lines.close(); }
  };
  const fetchJson = async (url) => {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(10_000), headers: { "cache-control": "no-cache" } });
      return response.ok ? await response.json() : null;
    } catch { return null; }
  };
  return {
    base: dirname(tools), tools, accountId: process.env.CLOUDFLARE_ACCOUNT_ID,
    say: (text) => console.log(text),
    exists: existsSync, read: (path) => readFileSync(path, "utf8"),
    write(path, text, mode) {
      mkdirSync(dirname(path), { recursive: true, ...(path.includes("staging-private") ? { mode: 0o700 } : {}) });
      if (mode) rmSync(path, { force: true });
      writeFileSync(path, text, mode ? { mode } : undefined);
    },
    copy: (from, to) => cpSync(from, to, { recursive: true }), link: (target, path) => symlinkSync(target, path),
    pause: ask,
    async confirm(what) {
      if (await ask(`${what}\nType staging to go on: `) !== "staging") stop("Stopped. Nothing was changed.");
    },
    async run(cwd, file, args, { token: withToken = false, show = false } = {}) {
      const { CLOUDFLARE_API_TOKEN: _, CLOUDFLARE_API_KEY: __, CLOUDFLARE_EMAIL: ___, CLOUDFLARE_ENV: ____, ...env } = process.env;
      const accountId = withToken ? JSON.parse(readFileSync(join(dirname(tools), "staging-private", "state.json"), "utf8")).accountId : undefined;
      const result = spawnSync(file === "node" ? process.execPath : file, args, {
        cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["inherit", show ? "inherit" : "pipe", show ? "inherit" : "pipe"],
        env: { ...env, WRANGLER_SEND_METRICS: "false", ...(withToken ? { CLOUDFLARE_API_TOKEN: token, CLOUDFLARE_ACCOUNT_ID: accountId } : {}) },
      });
      return { code: result.status ?? 1, output: result.stdout ?? "" };
    },
    async request(method, path, body) {
      const response = await fetch(API + path, {
        method, redirect: "error", signal: AbortSignal.timeout(30_000),
        headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) }, body: body && JSON.stringify(body),
      });
      if (method === "GET" && response.status === 404) return null;
      const answer = await response.json().catch(() => null);
      if (!response.ok || !answer?.success)
        stop(`Cloudflare refused ${method} ${path.replace(/[0-9a-f]{32}/, "ACCOUNT")} (${response.status}). ${response.status === 401 || response.status === 403 ? "The token lacks a permission." : ""}`);
      return Array.isArray(answer.result?.buckets) ? answer.result.buckets : answer.result;
    },
    /** Asks for up to two minutes, because a new version takes a moment to arrive everywhere. */
    async probe(origin, revision) {
      for (let attempt = 0; ; attempt++) {
        const health = await fetchJson(`${origin}/api/health`), release = await fetchJson(`${origin}/api/release`);
        const found = { healthy: health?.status === "ok", revision: release?.release?.revision ?? release?.revision ?? null };
        if ((found.healthy && (!revision || found.revision === revision)) || attempt === 12) return found;
        await new Promise(done => setTimeout(done, 10_000));
      }
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const step = process.argv[2], token = process.env.CLOUDFLARE_API_TOKEN;
  try {
    const all = steps(realWorld(token));
    if (process.argv.length !== 3 || !Object.hasOwn(all, step)) stop(`Use one of: ${Object.keys(all).join(", ")}`);
    if (step !== "prepare" && !token) stop("Set CLOUDFLARE_API_TOKEN first: read -rs CLOUDFLARE_API_TOKEN && export CLOUDFLARE_API_TOKEN");
    await all[step]();
  } catch (error) {
    console.error(error instanceof Stop ? `STOPPED: ${error.message}` : "STOPPED: something unexpected happened. Nothing after the last line above was started.");
    process.exitCode = 1;
  }
}
