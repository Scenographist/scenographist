/**
 * Deployment receipts (SCENO-INT-28, #608). Fixture-only.
 *
 * Three receipts describe a release without deploying anything:
 *
 *  - identity: which release this is. The commit, the build the client
 *    produced (build.json: build id, entry, entry SHA-256) and the migration
 *    history at that commit, read from Git objects by readHistoryBase()
 *    (history.ts, #486), never from the working tree.
 *  - health: what the GET-only smoke (smoke.ts, #474) found at an origin. Only
 *    a loopback origin is accepted here, so the receipt can only describe a
 *    local stub or local server, never a live deployment.
 *  - rollback: whether the code of an earlier release could be restored over
 *    the current one. Migrations are append-only and are never rolled back,
 *    so a rollback is only "code-only" when no D1 or Durable Object migration
 *    was added since the target. Otherwise the target's code would run against
 *    a newer schema, which is an owner decision and is reported as blocked.
 *
 * Every receipt carries mode "fixture". validateReceipt() is the closed check:
 * unknown fields, a "live" mode, a non-loopback origin, a digest that does
 * not match its content and inconsistent verdicts are all refused.
 * #583 has no deployment kind, so the check lives here. release-evidence.ts
 * qualifies collected observations against an artifact manifest (#642).
 * Nothing here reads a token, calls a provider or writes anywhere but the
 * output file the CLI is given.
 *
 * CLI (all reads are local Git objects; no network):
 *   node --import tsx scripts/deployment/receipt.ts identity <commit> <build.json> [out.json] [--root <repo>]
 *   node --import tsx scripts/deployment/receipt.ts rollback <current-identity.json> <target-identity.json> [out.json]
 * Exit: 0 written; 1 written but the rollback is blocked; 2 nothing written.
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseBuildManifest, readBuildManifest, type BuildManifest } from "./build-manifest";
import {
  compareD1,
  compareDurableObjects,
  durableObjectHistory,
  readHistoryBase,
  type D1Entry,
} from "./history";
import { SMOKE_MESSAGES, SmokeError, smoke, type ReleaseExpectation, type SmokeCode } from "./smoke";

export const RECEIPT_SCHEMA = "sceno.intelligence.deployment-receipt/v1" as const;
export const MODE = "fixture" as const;
export const KINDS = ["identity", "health", "rollback"] as const;
export type Kind = (typeof KINDS)[number];
export const ROLLBACK_VERDICTS = ["code-only", "blocked"] as const;
export const ROLLBACK_REASONS = [
  "same-release",
  "d1-migrations-added",
  "durable-object-migrations-added",
  "history-diverged",
] as const;
/** Fixed outcome codes: the smoke codes, plus SMOKE for an error with no code. */
export const HEALTH_CODES = [...(Object.keys(SMOKE_MESSAGES) as SmokeCode[]), "SMOKE"] as const;

const SHA1 = /^[0-9a-f]{40}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const ENVIRONMENT = /^[a-z][a-z0-9-]{0,31}$/;
const MIGRATION = /^\d{1,9}_[A-Za-z0-9_.-]{1,200}\.sql$/;
const LOOPBACK = ["127.0.0.1", "localhost", "[::1]"];

export interface MigrationState {
  /** Number of D1 migration files at the commit. */
  d1Count: number;
  /** SHA-256 of the sorted (name, sha256) list. */
  d1Digest: string;
  /** Number of Durable Object migrations in wrangler.toml (top level). */
  durableObjectCount: number;
  durableObjectDigest: string;
}
export interface IdentityReceipt {
  schema: typeof RECEIPT_SCHEMA;
  mode: typeof MODE;
  kind: "identity";
  commit: string;
  build: { buildId: string; entry: string; entrySha256: string };
  migrations: MigrationState;
  /** SHA-256 over everything above: the release identity other receipts cite. */
  digest: string;
}
export interface HealthReceipt {
  schema: typeof RECEIPT_SCHEMA;
  mode: typeof MODE;
  kind: "health";
  release: string;
  environment: string;
  origin: "loopback";
  outcome: "passed" | "failed";
  code: (typeof HEALTH_CODES)[number] | null;
  checks: {
    health: boolean;
    unauthorized: boolean;
    spa: boolean;
    buildId: boolean;
    asset: boolean;
    deepLink: boolean;
    hydration: "passed" | "not-run";
  };
  releasePair: "compatible" | "incompatible" | "unknown" | null;
  digest: string;
}
export interface RollbackReceipt {
  schema: typeof RECEIPT_SCHEMA;
  mode: typeof MODE;
  kind: "rollback";
  current: string;
  target: string;
  verdict: (typeof ROLLBACK_VERDICTS)[number];
  reasons: (typeof ROLLBACK_REASONS)[number][];
  /** D1 migrations present at the current release and not at the target, sorted. */
  d1Added: string[];
  durableObjectsAdded: number;
  digest: string;
}
export type Receipt = IdentityReceipt | HealthReceipt | RollbackReceipt;

/** Canonical JSON: sorted keys, no whitespace. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  return JSON.stringify(value) ?? "null";
}
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
/** The digest of a receipt: SHA-256 of its canonical JSON without `digest`. */
export function receiptDigest(receipt: Record<string, unknown>) {
  const { digest: _digest, ...rest } = receipt;
  return sha256(canonical(rest));
}
const seal = <T extends Record<string, unknown>>(body: T) => ({ ...body, digest: receiptDigest(body) });

/** The migration state a commit carries: D1 files and top-level Durable Object migrations. */
export function migrationState(d1: D1Entry[], durableObjects: unknown[]): MigrationState {
  const sorted = [...d1].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return {
    d1Count: sorted.length,
    d1Digest: sha256(canonical(sorted.map((e) => [e.name, e.sha256]))),
    durableObjectCount: durableObjects.length,
    durableObjectDigest: sha256(canonical(durableObjects)),
  };
}

function resolveCommit(root: string, ref: string) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._/~^-]{0,199}$/.test(ref)) throw new Error("invalid ref");
  const commit = execFileSync("git", ["-C", root, "-c", "protocol.allow=never", "rev-parse", "--verify", "--quiet", `${ref}^{commit}`], {
    stdio: ["ignore", "pipe", "ignore"],
    env: { ...process.env, GIT_NO_REPLACE_OBJECTS: "1", GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0" },
  })
    .toString("utf8")
    .trim();
  if (!SHA1.test(commit)) throw new Error("not a commit");
  return commit;
}

/** Release history at a commit, from Git objects. */
export function historyAt(root: string, ref: string, environment: "local" | "preview" | "production" = "local") {
  const commit = resolveCommit(root, ref);
  const base = readHistoryBase(root, commit);
  return { commit, d1: base.d1, durableObjects: durableObjectHistory(base.config, environment) };
}

export function identityReceipt(
  commit: string,
  build: Pick<BuildManifest, "buildId" | "entry" | "entrySha256">,
  history: { d1: D1Entry[]; durableObjects: unknown[] },
): IdentityReceipt {
  if (!SHA1.test(commit)) throw new Error("commit must be 40 lowercase hex characters");
  const parsed = parseBuildManifest({ contract: "scenographist.build/v1", ...build });
  return seal({
    schema: RECEIPT_SCHEMA,
    mode: MODE,
    kind: "identity" as const,
    commit,
    build: { buildId: parsed.buildId, entry: parsed.entry, entrySha256: parsed.entrySha256 },
    migrations: migrationState(history.d1, history.durableObjects),
  });
}

/** Only loopback origins: a receipt from this module never describes a live deployment. */
export function loopbackOrigin(origin: string) {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  return url.protocol === "http:" && LOOPBACK.includes(url.hostname) && url.pathname === "/" && !url.username && !url.password && !url.search && !url.hash;
}

/**
 * Runs the existing smoke against a loopback origin and records what it found.
 * The smoke is not changed: a failure becomes outcome "failed" with its code,
 * and the checks that passed before it stay true.
 */
export async function healthReceipt(
  identity: IdentityReceipt,
  origin: string,
  environment: string,
  options: { request?: typeof fetch; hydrate?: ReleaseExpectation["hydrate"]; deepLink?: string } = {},
): Promise<HealthReceipt> {
  if (!loopbackOrigin(origin)) throw new Error("fixture receipts accept loopback origins only");
  if (!ENVIRONMENT.test(environment)) throw new Error("invalid environment");
  if (validateReceipt(identity).length) throw new Error("invalid identity receipt");
  const checks: HealthReceipt["checks"] = {
    health: false,
    unauthorized: false,
    spa: false,
    buildId: false,
    asset: false,
    deepLink: false,
    hydration: "not-run",
  };
  let code: HealthReceipt["code"] = null;
  let releasePair: HealthReceipt["releasePair"] = null;
  // The smoke reaches the browser only after every static check passed.
  let hydrationStarted = false;
  const probe = options.hydrate
    ? async (url: URL) => {
        hydrationStarted = true;
        return options.hydrate!(url);
      }
    : null;
  try {
    const result = await smoke(origin, environment, options.request ?? fetch, {
      build: identity.build,
      hydrate: probe,
      deepLink: options.deepLink,
    });
    checks.health = result.health;
    checks.unauthorized = result.unauthorized;
    checks.spa = result.spa;
    checks.buildId = result.buildId;
    checks.asset = result.asset;
    checks.deepLink = result.deepLink;
    checks.hydration = result.hydration;
    releasePair = result.releasePair?.state ?? null;
  } catch (error) {
    code = error instanceof SmokeError ? error.code : "SMOKE";
    if (error instanceof SmokeError && error.releasePair) releasePair = error.releasePair.state;
    // The static checks run in a fixed order: those before the failing one passed.
    const order: [Exclude<keyof HealthReceipt["checks"], "hydration">, SmokeCode[]][] = [
      ["health", ["SMOKE_HEALTH", "SMOKE_ENVIRONMENT", "SMOKE_SCHEMA"]],
      ["unauthorized", ["SMOKE_ANONYMOUS_API"]],
      ["spa", ["SMOKE_SHELL", "SMOKE_PAGE_HEADERS"]],
      ["buildId", ["SMOKE_BUILD_ID", "SMOKE_RELEASE_PAIR"]],
      ["asset", ["SMOKE_STALE_BUNDLE", "SMOKE_BROKEN_SCRIPT"]],
      ["deepLink", ["SMOKE_DEEP_LINK"]],
    ];
    if (hydrationStarted) for (const [check] of order) checks[check] = true;
    else if (code !== "SMOKE" && code !== "SMOKE_EXPECTED_BUILD")
      for (const [check, codes] of order) {
        if (codes.includes(code)) break;
        checks[check] = true;
      }
    // An error with no smoke code (a refused connection, a timeout) leaves every check false.
  }
  return seal({
    schema: RECEIPT_SCHEMA,
    mode: MODE,
    kind: "health" as const,
    release: identity.digest,
    environment,
    origin: "loopback" as const,
    outcome: code === null ? ("passed" as const) : ("failed" as const),
    code,
    checks,
    releasePair,
  });
}

/**
 * Could the code of `target` be restored over `current`? Migrations are never
 * rolled back, so anything added since the target blocks a code-only rollback.
 */
export function rollbackReceipt(
  current: { identity: IdentityReceipt; d1: D1Entry[]; durableObjects: unknown[] },
  target: { identity: IdentityReceipt; d1: D1Entry[]; durableObjects: unknown[] },
): RollbackReceipt {
  for (const side of [current, target]) {
    if (validateReceipt(side.identity).length) throw new Error("invalid identity receipt");
    const state = migrationState(side.d1, side.durableObjects);
    if (canonical(state) !== canonical(side.identity.migrations))
      throw new Error("history does not match the identity receipt");
  }
  const reasons: RollbackReceipt["reasons"] = [];
  const d1 = compareD1(target.d1, current.d1);
  const objects = compareDurableObjects(target.durableObjects, current.durableObjects);
  if (d1.findings.length || objects.length) reasons.push("history-diverged");
  if (d1.additions.length) reasons.push("d1-migrations-added");
  const objectsAdded = Math.max(0, current.durableObjects.length - target.durableObjects.length);
  if (objectsAdded) reasons.push("durable-object-migrations-added");
  if (current.identity.digest === target.identity.digest) reasons.push("same-release");
  const blocked = reasons.some((r) => r !== "same-release");
  return seal({
    schema: RECEIPT_SCHEMA,
    mode: MODE,
    kind: "rollback" as const,
    current: current.identity.digest,
    target: target.identity.digest,
    verdict: blocked ? ("blocked" as const) : ("code-only" as const),
    reasons: [...reasons].sort(),
    d1Added: [...d1.additions].sort(),
    durableObjectsAdded: objectsAdded,
  });
}

const plain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const keysAre = (v: Record<string, unknown>, keys: string[]) =>
  Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));
const count = (v: unknown) => Number.isSafeInteger(v) && (v as number) >= 0;

/** Problem codes for a receipt; an empty list means it is valid. */
export function validateReceipt(value: unknown): string[] {
  if (!plain(value)) return ["not-an-object"];
  const problems: string[] = [];
  if (value.schema !== RECEIPT_SCHEMA) problems.push("schema");
  if (value.mode !== MODE) problems.push("mode");
  if (!KINDS.includes(value.kind as Kind)) return [...problems, "kind"];
  if (typeof value.digest !== "string" || !SHA256.test(value.digest)) problems.push("digest");
  else if (receiptDigest(value) !== value.digest) problems.push("digest-mismatch");
  if (value.kind === "identity") {
    if (!keysAre(value, ["schema", "mode", "kind", "commit", "build", "migrations", "digest"])) problems.push("fields");
    if (typeof value.commit !== "string" || !SHA1.test(value.commit)) problems.push("commit");
    const build = value.build;
    if (!plain(build) || !keysAre(build, ["buildId", "entry", "entrySha256"])) problems.push("build");
    else
      try {
        parseBuildManifest({ contract: "scenographist.build/v1", ...build });
      } catch {
        problems.push("build");
      }
    const m = value.migrations;
    if (
      !plain(m) ||
      !keysAre(m, ["d1Count", "d1Digest", "durableObjectCount", "durableObjectDigest"]) ||
      !count(m.d1Count) ||
      !count(m.durableObjectCount) ||
      typeof m.d1Digest !== "string" ||
      !SHA256.test(m.d1Digest) ||
      typeof m.durableObjectDigest !== "string" ||
      !SHA256.test(m.durableObjectDigest)
    )
      problems.push("migrations");
  } else if (value.kind === "health") {
    if (!keysAre(value, ["schema", "mode", "kind", "release", "environment", "origin", "outcome", "code", "checks", "releasePair", "digest"]))
      problems.push("fields");
    if (typeof value.release !== "string" || !SHA256.test(value.release)) problems.push("release");
    if (typeof value.environment !== "string" || !ENVIRONMENT.test(value.environment)) problems.push("environment");
    if (value.origin !== "loopback") problems.push("origin");
    const c = value.checks;
    const flags = ["health", "unauthorized", "spa", "buildId", "asset", "deepLink"];
    if (!plain(c) || !keysAre(c, [...flags, "hydration"]) || !flags.every((f) => typeof c[f] === "boolean") || !["passed", "not-run"].includes(c.hydration as string))
      problems.push("checks");
    if (!(value.code === null || HEALTH_CODES.includes(value.code as never))) problems.push("code");
    if (!(value.releasePair === null || ["compatible", "incompatible", "unknown"].includes(value.releasePair as string))) problems.push("release-pair");
    // A passed outcome needs every static check and no code; a failure needs a code.
    if (value.outcome === "passed") {
      if (value.code !== null || !plain(c) || !flags.every((f) => c[f] === true)) problems.push("outcome-inconsistent");
    } else if (value.outcome === "failed") {
      if (value.code === null) problems.push("outcome-inconsistent");
    } else problems.push("outcome");
  } else {
    if (!keysAre(value, ["schema", "mode", "kind", "current", "target", "verdict", "reasons", "d1Added", "durableObjectsAdded", "digest"]))
      problems.push("fields");
    for (const k of ["current", "target"]) if (typeof value[k] !== "string" || !SHA256.test(value[k] as string)) problems.push(k);
    const reasons = value.reasons;
    const d1Added = value.d1Added;
    if (!Array.isArray(reasons) || !reasons.every((r) => ROLLBACK_REASONS.includes(r)) || new Set(reasons).size !== reasons.length || canonical(reasons) !== canonical([...reasons].sort()))
      problems.push("reasons");
    if (!Array.isArray(d1Added) || !d1Added.every((n) => typeof n === "string" && MIGRATION.test(n)) || canonical(d1Added) !== canonical([...d1Added].sort()))
      problems.push("d1-added");
    if (!count(value.durableObjectsAdded)) problems.push("durable-objects-added");
    if (!ROLLBACK_VERDICTS.includes(value.verdict as never)) problems.push("verdict");
    else if (Array.isArray(reasons) && Array.isArray(d1Added)) {
      const blocking = reasons.filter((r) => r !== "same-release");
      if ((value.verdict === "blocked") !== blocking.length > 0) problems.push("verdict-inconsistent");
      if ((d1Added.length > 0) !== reasons.includes("d1-migrations-added")) problems.push("verdict-inconsistent");
      if (((value.durableObjectsAdded as number) > 0) !== reasons.includes("durable-object-migrations-added"))
        problems.push("verdict-inconsistent");
      if (reasons.includes("same-release") !== (value.current === value.target)) problems.push("verdict-inconsistent");
    }
  }
  return [...new Set(problems)];
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const argv = process.argv.slice(2);
  const at = argv.indexOf("--root");
  const root = resolve(at >= 0 ? argv.splice(at, 2)[1] ?? "" : ".");
  const [command, a, b, out] = argv;
  try {
    let receipt: Receipt;
    if (command === "identity" && a && b) {
      const history = historyAt(root, a);
      receipt = identityReceipt(history.commit, readBuildManifest(resolve(b)), history);
    } else if (command === "rollback" && a && b) {
      // Two identity receipts (from the identity command); each side's history
      // is read again from its commit and must match its receipt.
      const side = (path: string) => {
        const identity = JSON.parse(readFileSync(resolve(path), "utf8")) as IdentityReceipt;
        if (validateReceipt(identity).length || identity.kind !== "identity") throw new Error("invalid identity receipt");
        return { identity, ...historyAt(root, identity.commit) };
      };
      receipt = rollbackReceipt(side(a), side(b));
    } else {
      console.error("Usage: receipt.ts identity <commit> <build.json> [out] | rollback <current-identity.json> <target-identity.json> [out]");
      process.exit(2);
    }
    const text = `${JSON.stringify(receipt, null, 2)}\n`;
    if (out) writeFileSync(resolve(out), text);
    else process.stdout.write(text);
    process.exitCode = receipt.kind === "rollback" && receipt.verdict === "blocked" ? 1 : 0;
  } catch {
    console.error("ERROR RECEIPT: nothing was written (invalid commit, build manifest or migration history).");
    process.exitCode = 2;
  }
}
