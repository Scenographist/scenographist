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
  const json = (f: string) => JSON.parse(read(f).toString("utf8"));
  const journal = values.journal && exists(values.journal) ? readJournal(read(values.journal).toString("utf8")) : null;
  return restorePreflight({
    source: endpointFromIntent(json(values["source-intent"]!), values["source-environment"]!),
    target: endpointFromIntent(json(values["target-intent"]!), values["target-environment"]!),
    manifest: json(values.manifest!) as BackupManifest,
    exportSha256: createHash("sha256").update(read(values.export!)).digest("hex"),
    targetState: targetStateFrom((() => { try { return json(values["target-state"]!); } catch { return null; } })(), journal),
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
