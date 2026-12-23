/**
 * Migration history preservation (#485 D1, #486 Durable Objects).
 *
 * Two independent bases are compared with the candidate tree:
 *  1. the committed, append-only manifest (deployment/migration-history.json),
 *     which travels with every checkout and is what a deployment preflight has;
 *  2. a Git base ref (`--history-base`), read from that commit's own objects,
 *     which a pull request cannot rewrite. CI uses this one, so editing the
 *     manifest and the history together is still reported.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { parse } from "smol-toml";

export const MANIFEST_PATH = "deployment/migration-history.json";
/** The one D1 migration directory the preflight accepts (MIGRATION_PATH). */
export const MIGRATIONS_DIR = "migrations";
/** The only duplicated numeric prefix that predates this check. Both stay. */
export const HISTORIC_DUPLICATES: readonly string[] = [
  "0004_generation_jobs_objects.sql",
  "0004_scene_stage.sql",
];
export interface D1Entry {
  name: string;
  sha256: string;
}
export interface Manifest {
  version: 1;
  d1: D1Entry[];
  durableObjects: Record<string, unknown>[];
}
export interface HistoryBase {
  /** Migration files as they exist at the base commit. */
  d1: D1Entry[];
  /** Parsed wrangler.toml of the base commit ({} when it has none). */
  config: Record<string, any>;
  /** The manifest of the base commit, or null when it predates the manifest. */
  manifest: Manifest | null;
}
export interface HistoryFinding {
  code: string;
  field: string;
  message: string;
}

const NAME = /^\d{1,9}_[A-Za-z0-9_.-]{1,200}\.sql$/;
const SHA = /^[a-f0-9]{64}$/;
export const sha256 = (data: Uint8Array | string) =>
  createHash("sha256").update(data).digest("hex");
export const migrationNumber = (name: string) => {
  const prefix = /^(\d+)_/.exec(name)?.[1];
  return prefix === undefined ? undefined : Number(prefix);
};
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable((value as any)[k])}`)
      .join(",")}}`;
  return JSON.stringify(value) ?? "null";
}
const plainObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

/** Throws on anything but a well-formed manifest. No input is echoed. */
export function parseManifest(value: unknown): Manifest {
  if (
    !plainObject(value) ||
    value.version !== 1 ||
    !Array.isArray(value.d1) ||
    !Array.isArray(value.durableObjects) ||
    Object.keys(value).some(
      (k) => !["version", "d1", "durableObjects"].includes(k),
    )
  )
    throw new Error();
  const names = new Set<string>();
  for (const entry of value.d1) {
    if (
      !plainObject(entry) ||
      Object.keys(entry).length !== 2 ||
      typeof entry.name !== "string" ||
      typeof entry.sha256 !== "string" ||
      !NAME.test(entry.name) ||
      !SHA.test(entry.sha256) ||
      names.has(entry.name)
    )
      throw new Error();
    names.add(entry.name);
  }
  for (const entry of value.durableObjects)
    if (!plainObject(entry) || typeof entry.tag !== "string" || !entry.tag)
      throw new Error();
  return value as unknown as Manifest;
}

/**
 * Every base migration must still exist under the same name with the same
 * bytes. Files that are not in the base are additions; an addition may not sort
 * before the newest base migration.
 */
export function compareD1(base: D1Entry[], files: D1Entry[]) {
  const findings: HistoryFinding[] = [];
  const current = new Map(files.map((f) => [f.name, f.sha256]));
  const baseNames = new Set(base.map((b) => b.name));
  const added = files.filter((f) => !baseNames.has(f.name));
  const renameTargets = new Set<string>();
  for (const entry of base) {
    const now = current.get(entry.name);
    if (now === entry.sha256) continue;
    if (now !== undefined) {
      findings.push({
        code: "MIGRATION_EDITED",
        field: entry.name,
        message:
          "An earlier D1 migration no longer has its recorded bytes. Applied migrations are immutable; add a new migration instead.",
      });
      continue;
    }
    const twin = added.find(
      (f) => f.sha256 === entry.sha256 && !renameTargets.has(f.name),
    );
    if (twin) {
      renameTargets.add(twin.name);
      findings.push({
        code: "MIGRATION_RENAMED",
        field: entry.name,
        message:
          "An earlier D1 migration was renamed. A target that applied the old filename would replay its SQL; restore the original filename.",
      });
    } else
      findings.push({
        code: "MIGRATION_DELETED",
        field: entry.name,
        message:
          "An earlier D1 migration is missing. Restore it; applied history cannot be removed.",
      });
  }
  const newest = Math.max(
    -1,
    ...base.map((b) => migrationNumber(b.name) ?? -1),
  );
  const additions = added.filter((f) => !renameTargets.has(f.name));
  for (const file of additions) {
    const number = migrationNumber(file.name);
    if (number !== undefined && number < newest)
      findings.push({
        code: "MIGRATION_ORDER",
        field: file.name,
        message:
          "A new D1 migration is numbered before an existing one. New migrations are appended after the newest recorded number.",
      });
  }
  return { findings, additions: additions.map((f) => f.name) };
}

/**
 * Numeric prefixes shared by several files. `historic` is true only for the
 * one recorded pair, which must keep both filenames.
 */
export function duplicateNumbers(names: string[]) {
  const groups = new Map<number, string[]>();
  for (const name of names) {
    const number = migrationNumber(name);
    if (number === undefined) continue;
    groups.set(number, [...(groups.get(number) ?? []), name]);
  }
  return [...groups.values()]
    .filter((group) => group.length > 1)
    .map((group) => ({
      names: group,
      historic: group.every((name) => HISTORIC_DUPLICATES.includes(name)),
    }));
}

const operations = (entry: any) => {
  const { tag: _tag, ...rest } = plainObject(entry) ? entry : {};
  return stable(rest);
};
/** The candidate sequence must begin with the whole base sequence, unchanged. */
export function compareDurableObjects(base: unknown[], candidate: unknown[]) {
  const findings: HistoryFinding[] = [];
  const add = (code: string, message: string) => {
    if (!findings.some((f) => f.code === code))
      findings.push({ code, field: "migrations", message });
  };
  const same = (a: unknown, b: unknown) => stable(a) === stable(b);
  if (base.every((entry, i) => same(entry, candidate[i]))) return findings;
  if (base.every((entry) => candidate.some((c) => same(entry, c)))) {
    add(
      "DO_HISTORY_ORDER",
      "Durable Object migrations were reordered. The earlier sequence must stay first and in its original order.",
    );
    return findings;
  }
  base.forEach((entry: any, i) => {
    const now: any = candidate[i];
    if (same(entry, now)) return;
    if (now === undefined)
      add(
        "DO_HISTORY_REMOVED",
        "An earlier Durable Object migration is missing. Applied tags cannot be removed.",
      );
    else if (operations(now) === operations(entry))
      add(
        "DO_HISTORY_TAG",
        "An earlier Durable Object migration has a different tag. Each applied tag keeps its own operation.",
      );
    else if (now?.tag === entry?.tag)
      add(
        "DO_HISTORY_OPERATION",
        "An earlier Durable Object migration tag now carries a different operation.",
      );
    else
      add(
        "DO_HISTORY_REMOVED",
        "An earlier Durable Object migration was replaced. Applied tags cannot be removed.",
      );
  });
  return findings;
}

/** The manifest itself may only grow: base entries stay, in place, unchanged. */
export function compareManifests(base: Manifest, candidate: Manifest) {
  const now = new Map(candidate.d1.map((e) => [e.name, e.sha256]));
  const kept =
    base.d1.every((e) => now.get(e.name) === e.sha256) &&
    base.durableObjects.every(
      (e, i) => stable(e) === stable(candidate.durableObjects[i]),
    );
  return kept
    ? []
    : [
        {
          code: "MIGRATION_MANIFEST_REWRITTEN",
          field: MANIFEST_PATH,
          message:
            "The migration history manifest lost or changed an entry that the base commit records. It may only be appended to.",
        } satisfies HistoryFinding,
      ];
}

/** Durable Object migrations Wrangler would use for a target (inherited key). */
export function durableObjectHistory(
  config: Record<string, any>,
  target: string,
): unknown[] {
  const selected = target === "local" ? undefined : config?.env?.[target];
  const value =
    selected && Object.hasOwn(selected, "migrations")
      ? selected.migrations
      : config?.migrations;
  return Array.isArray(value) ? value : [];
}

/** The configuration path relative to the project root; throws outside it. */
function projectRelative(root: string, config: string) {
  const path = relative(resolve(root), resolve(root, config))
    .split(sep)
    .join("/");
  if (!path || path.startsWith("../") || path === ".." || isAbsolute(path))
    throw new Error();
  return path;
}

/**
 * The base's configuration is the same file the preflight inspects
 * (`--config`), and its migrations are the one accepted directory.
 * Reads the history of a base commit from Git objects, never from the working
 * tree. Throws when the ref is not a commit this repository has; the caller
 * reports that as a failure rather than skipping the comparison.
 */
export function readHistoryBase(
  root: string,
  ref: string,
  config = "wrangler.toml",
): HistoryBase {
  if (!/^[A-Za-z0-9][A-Za-z0-9._/~^-]{0,199}$/.test(ref)) throw new Error();
  const configPath = projectRelative(root, config);
  const git = (args: string[]) =>
    execFileSync("git", ["-C", root, "-c", "protocol.allow=never", ...args], {
      env: { ...process.env, GIT_NO_REPLACE_OBJECTS: "1", GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0" },
      maxBuffer: 8 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
    });
  const commit = git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`])
    .toString("utf8")
    .trim();
  if (!/^[a-f0-9]{40,64}$/.test(commit)) throw new Error();
  const exists = (path: string) => {
    try {
      git(["cat-file", "-e", `${commit}:./${path}`]);
      return true;
    } catch {
      return false;
    }
  };
  const d1 = git(["ls-tree", "-z", "--name-only", commit, `${MIGRATIONS_DIR}/`])
    .toString("utf8")
    .split("\0")
    .filter((path) => path.endsWith(".sql"))
    .map((path) => ({
      name: path.slice(path.lastIndexOf("/") + 1),
      sha256: sha256(git(["show", `${commit}:./${path}`])),
    }))
    .sort((a, b) => (a.name < b.name ? -1 : 1));
  const parsed = exists(configPath)
    ? (parse(
        git(["show", `${commit}:./${configPath}`]).toString("utf8"),
      ) as Record<string, any>)
    : {};
  const manifest = exists(MANIFEST_PATH)
    ? parseManifest(
        JSON.parse(git(["show", `${commit}:./${MANIFEST_PATH}`]).toString()),
      )
    : null;
  return { d1, config: parsed, manifest };
}

/**
 * Appends unrecorded migrations to the manifest. Existing entries are never
 * rewritten: a mismatch stops the command so it cannot bless an edit.
 */
export function record(root: string, config = "wrangler.toml") {
  const path = resolve(root, MANIFEST_PATH);
  let manifest: Manifest = { version: 1, d1: [], durableObjects: [] };
  try {
    manifest = parseManifest(JSON.parse(readFileSync(path, "utf8")));
  } catch (error: any) {
    if (error?.code !== "ENOENT") throw new Error("invalid manifest");
  }
  const directory = resolve(root, MIGRATIONS_DIR);
  const files = readdirSync(directory)
    .filter((f) => f.endsWith(".sql"))
    .sort()
    .map((name) => ({
      name,
      sha256: sha256(readFileSync(join(directory, name))),
    }));
  const parsed = parse(
    readFileSync(resolve(root, projectRelative(root, config)), "utf8"),
  ) as Record<string, any>;
  const objects = durableObjectHistory(parsed, "local") as Record<
    string,
    unknown
  >[];
  const d1 = compareD1(manifest.d1, files);
  const blocked = [
    ...d1.findings,
    ...compareDurableObjects(manifest.durableObjects, objects),
    ...duplicateNumbers(files.map((f) => f.name))
      .filter((group) => !group.historic)
      .map(() => ({ code: "MIGRATION_NUMBER_DUPLICATE" })),
  ];
  if (blocked.length)
    throw new Error([...new Set(blocked.map((f) => f.code))].join(" "));
  const next: Manifest = {
    version: 1,
    d1: [...manifest.d1, ...files.filter((f) => d1.additions.includes(f.name))],
    durableObjects: [
      ...manifest.durableObjects,
      ...objects.slice(manifest.durableObjects.length),
    ],
  };
  writeFileSync(path, `${JSON.stringify(next, null, 2)}\n`);
  return {
    d1: next.d1.length - manifest.d1.length,
    durableObjects: next.durableObjects.length - manifest.durableObjects.length,
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  try {
    const added = record(process.cwd(), process.argv[2]);
    console.log(
      `Recorded ${added.d1} D1 and ${added.durableObjects} Durable Object migration(s) in ${MANIFEST_PATH}.`,
    );
  } catch (error: any) {
    console.error(
      `ERROR HISTORY_RECORD: Existing history does not match the manifest; nothing was written. ${String(error?.message ?? "").replace(/[^A-Z_ ]/g, "")}`,
    );
    process.exitCode = 1;
  }
}
