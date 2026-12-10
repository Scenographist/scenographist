/**
 * Offline restore preflight for a staging operator (#131).
 *
 * Runs `restorePreflight` on the same reviewed deployment intent files that
 * `npm run preflight -- ... --online` verified read-only, plus the backup
 * manifest, the D1 export and the observed target state. It reads local files
 * only: no network, no Wrangler, no write. It prints the findings as JSON and
 * exits 0 when the restore may start, 3 when it is refused, 2 on bad usage.
 *
 *   node --import tsx scripts/drills/restore-preflight-cli.ts \
 *     --source-intent deployment/staging-source.local.json --source-environment staging-source \
 *     --target-intent deployment/staging-restore.local.json --target-environment staging-restore \
 *     --manifest <backup>/manifest.json --export <backup>/d1.sql \
 *     --target-state <backup>/target-state.json [--journal <backup>/restore-journal.<target>.json]
 *
 * target-state.json is { "d1Tables": n, "r2Objects": n }, from the read-only
 * observations in docs/staging-restore-handoff.md. A missing journal file means
 * no earlier run into this target was recorded; an unreadable journal or a
 * missing, unreadable or non-integer count is refused as unknown_target_state.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { restorePreflight, type BackupManifest, type RestoreEndpoint, type RestoreJournal, type TargetState } from "./restore-preflight";

const FIELDS = ["workerName", "databaseId", "bucketName", "queueName", "deadLetterQueue"] as const;

export function endpointFromIntent(intent: unknown, environment: string): RestoreEndpoint {
  if (!environment) throw new Error("An environment label is required.");
  if (!intent || typeof intent !== "object") throw new Error("The intent is not an object.");
  const value = intent as Record<string, unknown>;
  const endpoint: Record<string, string> = { environment };
  for (const field of FIELDS) {
    const v = value[field];
    if (typeof v !== "string" || !v || /REPLACE_WITH|example\.invalid/.test(v)) throw new Error(`The intent's ${field} is missing or a placeholder.`);
    endpoint[field] = v;
  }
  return endpoint as unknown as RestoreEndpoint;
}

/** Anything not a non-negative integer count is unknown (NaN), which the preflight refuses. */
export function targetStateFrom(observed: unknown, journal: RestoreJournal | null): TargetState {
  const o = observed && typeof observed === "object" ? (observed as Record<string, unknown>) : {};
  const count = (k: string) => {
    const v = o[k];
    return typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : Number.NaN;
  };
  return { d1Tables: count("d1Tables"), r2Objects: count("r2Objects"), journal };
}

/** JSON that is not shaped like a backup manifest is a usage error naming the flag, not a crash inside the checks. */
export function manifestFrom(value: unknown, file: string): BackupManifest {
  const m = value as Record<string, unknown> | null;
  const ok = !!m && typeof m === "object" && !Array.isArray(m) && !!m.source && typeof m.source === "object" && Array.isArray(m.objects)
    && (m.objects as unknown[]).every((o) => !!o && typeof o === "object");
  if (!ok) throw new Error(`--manifest: ${file} is not a backup manifest (expected an object with "source" and an "objects" list).`);
  return m as unknown as BackupManifest;
}

/** A journal file that exists but cannot be read is an unknown target state, never "no earlier run". */
function readJournal(text: string): RestoreJournal {
  try {
    const j = JSON.parse(text) as RestoreJournal;
    if (j && typeof j === "object") return j;
  } catch { /* fall through */ }
  return { runId: "unreadable", phase: "unknown" as RestoreJournal["phase"], startedAt: "", exportSha256: "" };
}

export function runPreflightCli(argv: string[], read = (f: string): Buffer => readFileSync(f), exists = (f: string): boolean => existsSync(f)) {
  const { values } = parseArgs({
    args: argv,
    strict: true,
    allowPositionals: false,
    options: Object.fromEntries(
      ["source-intent", "source-environment", "target-intent", "target-environment", "manifest", "export", "target-state", "journal"].map((k) => [k, { type: "string" as const }]),
    ),
  });
  for (const k of ["source-intent", "source-environment", "target-intent", "target-environment", "manifest", "export", "target-state"])
    if (!values[k]) throw new Error(`--${k} is required.`);
  // A usage error names the flag and the file, so the operator knows which input to fix.
  const bytes = (flag: string): Buffer => {
    const file = values[flag]!;
    try {
      return read(file);
    } catch {
      throw new Error(`--${flag}: cannot read ${file} (missing or not readable).`);
    }
  };
  const json = (flag: string): unknown => {
    const text = bytes(flag).toString("utf8");
    try {
      return JSON.parse(text);
    } catch {
      throw new Error(`--${flag}: ${values[flag]} is not JSON.`);
    }
  };
  const endpoint = (side: "source" | "target") => {
    try {
      return endpointFromIntent(json(`${side}-intent`), values[`${side}-environment`]!);
    } catch (error) {
      const message = (error as Error).message;
      throw new Error(message.startsWith("--") ? message : `--${side}-intent: ${message}`);
    }
  };
  // A journal that exists but cannot be read (a directory, no permission) is unreadable, not absent.
  const journalText = (file: string): string => {
    try {
      return read(file).toString("utf8");
    } catch {
      return "";
    }
  };
  const journal = values.journal && exists(values.journal) ? readJournal(journalText(values.journal)) : null;
  const source = endpoint("source");
  const target = endpoint("target");
  return restorePreflight({
    source,
    target,
    manifest: manifestFrom(json("manifest"), values.manifest!),
    exportSha256: createHash("sha256").update(bytes("export")).digest("hex"),
    targetState: targetStateFrom((() => { try { return json("target-state"); } catch { return null; } })(), journal),
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  let result;
  try {
    result = runPreflightCli(process.argv.slice(2));
  } catch (error) {
    console.error(`restore preflight: ${(error as Error).message}`);
    process.exit(2);
  }
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.ok ? 0 : 3);
}
