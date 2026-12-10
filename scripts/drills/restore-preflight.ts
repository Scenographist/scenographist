/**
 * Restore preflight for #131: checks that run before any restore command can
 * write. It is pure: the caller reads the endpoints, the backup manifest, the
 * export and the target's state, and acts only on { ok: true }.
 *
 * It enforces what docs/deployment.md and docs/recovery-drills.md require of a
 * restore into a separate environment:
 *  - the target is not production and is a different environment;
 *  - no binding is shared: Worker, D1 database, R2 bucket, Queue, DLQ;
 *  - the backup manifest names this source, matches the export being restored
 *    and was written completely (a partial backup is refused);
 *  - the target is empty, so `d1 execute --file` cannot merge into old rows;
 *  - an earlier run into this target that started but did not finish, or that
 *    finished, is refused with what to do instead;
 *  - a target whose state is unknown (unreadable journal, uncounted tables or
 *    objects) is refused: absence of evidence is not an empty target.
 *
 * Objects the source no longer held when the backup was taken are recorded in
 * the manifest (sha256 null). They are a warning, not a refusal: the restore
 * can go on and the drill will report them as `missing in source`.
 *
 * The local drill uses it with disposable local ids; a staging operator fills
 * the same shapes from the owner-approved resource map.
 */

export const BACKUP_CONTRACT = "scenographist.restore-backup/v1";
export const JOURNAL_FILE = "restore-journal.json";

export interface RestoreEndpoint {
  environment: string;
  workerName: string;
  databaseId: string;
  bucketName: string;
  queueName: string;
  deadLetterQueue: string;
}

export interface BackupManifest {
  contract: string;
  source: Pick<RestoreEndpoint, "environment" | "databaseId" | "bucketName">;
  /** SHA-256 of the D1 export file this manifest was taken with. */
  exportSha256: string;
  createdAt: string;
  /** Written last: false or absent means the backup stopped part-way. */
  complete: boolean;
  objectCount: number;
  objects: { key: string; bytes: number | null; sha256: string | null }[];
}

export interface RestoreJournal {
  runId: string;
  phase: "started" | "finished";
  startedAt: string;
  finishedAt?: string;
  exportSha256: string;
}

export interface TargetState {
  /** User tables in the target D1 (not sqlite_ / _cf_ internals). */
  d1Tables: number;
  r2Objects: number;
  journal: RestoreJournal | null;
}

export interface Finding {
  code:
    | "target_is_production"
    | "same_environment"
    | "shared_binding"
    | "unknown_manifest"
    | "manifest_source_mismatch"
    | "export_mismatch"
    | "backup_incomplete"
    | "objects_missing_in_source"
    | "target_not_empty"
    | "interrupted_run"
    | "repeated_run"
    | "unknown_target_state";
  level: "error" | "warning";
  message: string;
}

const BINDINGS = ["workerName", "databaseId", "bucketName", "queueName", "deadLetterQueue"] as const;

export function restorePreflight(input: {
  source: RestoreEndpoint;
  target: RestoreEndpoint;
  manifest: BackupManifest;
  exportSha256: string;
  targetState: TargetState;
}): { ok: boolean; findings: Finding[] } {
  const { source, target, manifest, targetState } = input;
  const findings: Finding[] = [];
  const error = (code: Finding["code"], message: string) => findings.push({ code, level: "error", message });

  if (/^prod/i.test(target.environment)) error("target_is_production", "The restore target is production. Restore into a separate, empty environment.");
  if (source.environment === target.environment) error("same_environment", `Source and target are both "${target.environment}".`);
  for (const binding of BINDINGS) {
    const value = target[binding];
    if (!value || value === source[binding] || BINDINGS.some((b) => b !== binding && value === target[b]))
      error("shared_binding", `${binding} is missing, shared with the source, or reused within the target.`);
  }

  if (manifest.contract !== BACKUP_CONTRACT) error("unknown_manifest", `The backup manifest is not ${BACKUP_CONTRACT}.`);
  if (manifest.source.environment !== source.environment || manifest.source.databaseId !== source.databaseId || manifest.source.bucketName !== source.bucketName)
    error("manifest_source_mismatch", "The backup manifest was taken from a different source than the one named.");
  if (manifest.exportSha256 !== input.exportSha256)
    error("export_mismatch", "The D1 export does not match the one the backup manifest was taken with.");
  if (manifest.complete !== true || manifest.objectCount !== manifest.objects.length)
    error("backup_incomplete", `The backup stopped part-way (${manifest.objects.length} of ${manifest.objectCount} objects, complete: ${manifest.complete === true}). Take the backup again.`);
  const missing = manifest.objects.filter((o) => o.sha256 === null).length;
  if (missing)
    findings.push({ code: "objects_missing_in_source", level: "warning", message: `${missing} referenced object(s) were already missing in the source; the restore will report them.` });

  const { journal } = targetState;
  if (journal?.phase === "started")
    error("interrupted_run", `A restore into this target (run ${journal.runId}, started ${journal.startedAt}) did not finish. Discard this target and restore into a new empty one.`);
  else if (journal?.phase === "finished")
    error("repeated_run", `This target was already restored by run ${journal.runId} (finished ${journal.finishedAt}). Verify it instead of restoring again.`);
  else if (journal)
    error("unknown_target_state", "The target's restore journal is unreadable or has an unknown phase. Do not restore into this target; inspect it or use a new empty one.");
  const counted = (n: number) => Number.isInteger(n) && n >= 0;
  if (!counted(targetState.d1Tables) || !counted(targetState.r2Objects))
    error("unknown_target_state", "The target's tables or objects were not counted. Observe the target read-only before restoring.");
  else if (targetState.d1Tables > 0 || targetState.r2Objects > 0)
    error("target_not_empty", `The target holds ${targetState.d1Tables} table(s) and ${targetState.r2Objects} object(s). An export cannot be merged safely; use a new empty target.`);

  return { ok: !findings.some((f) => f.level === "error"), findings };
}
