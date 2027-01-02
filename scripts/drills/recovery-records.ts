/**
 * Turns the two records kept outside the database (#548) into what the restore
 * plan needs: the withdrawal history for `prepareIsolatedRestore` and the
 * highest revisions for `planReopen`. Pure: `readRestoreRecords` in the Worker
 * reads them. Anything missing holds the restore and is named.
 *
 * Every entry still in the record is used, not only those after the backup: a
 * deletion can be noted just before a backup and carried out just after it.
 */
import {
  WITHDRAWAL_RETENTION_DAYS, type RestoreRecords, type WithdrawalEntry,
} from "../../shared/withdrawal-history";
import type { RecoveryManifest, RestoreAuthority, Withdrawal } from "./recovery-fence";

export interface RestorePoint {
  userId: string;
  /** When the backup was started, or the moment the database goes back to. */
  takenAt: string;
  /** When people, tools and queues were shut out, before the records were read. */
  closedAt: string;
  /** When the release that keeps the highest revision went live, counted again after any rollback past it. */
  revisionsKeptSince: string;
}
/** A person's answer for an entry that was asked for but never confirmed, by sequence. */
export type Decisions = Record<number, "withdrawn" | "kept">;
/**
 * A person's answer for a scene whose coordinator lost its number: the highest
 * revision it can have reached, from somewhere else. By scene id.
 */
export type HighestRevisions = Record<string, number>;
export interface RestoredScene {
  id: string;
  revision: number;
  /** Time of its newest entry in `scene_operations` in the backup, null when it has none. */
  editedAt: string | null;
}

function toWithdrawal(entry: WithdrawalEntry, projectId: string, userId: string): Withdrawal {
  const { sequence, kind, id } = entry, returned = entry.change === "returned";
  // Chats, tasks and access carry no project. Their ids are unique, so they cannot hit another project's.
  const owner = kind === "project" ? id : entry.projectId ?? projectId;
  switch (kind) {
    case "file": return { sequence, returned, projectId: owner, target: "media", id: `users/${userId}/projects/${owner}/files/${id}` };
    case "review-link": case "package-link": case "estimate-link": case "api-token": case "admin-grant": case "file-check": return { sequence, returned, projectId: owner, target: "grant", id: `${kind}:${id}` };
    // A deleted account takes every project with it, so this one must not come back either.
    case "account": return { sequence, returned, projectId, target: "project", id: projectId };
    case "export-package": return { sequence, returned, projectId: owner, target: "package", id };
    default: return { sequence, returned, projectId: owner, target: kind, id };
  }
}

export function fromRecords(
  backup: RecoveryManifest, point: RestorePoint, records: RestoreRecords,
  restoredScenes: RestoredScene[], decisions: Decisions = {}, highest: HighestRevisions = {},
) {
  const missing: string[] = [];
  const { history, coverage } = records;
  const [taken, closed, read, kept] = [point.takenAt, point.closedAt, records.readAt, point.revisionsKeptSince].map(Date.parse);
  if (!(taken <= closed && closed <= read)) missing.push("a backup time, a closing time and a reading time, in that order");
  if (!(read - taken < WITHDRAWAL_RETENTION_DAYS * 86_400_000)) missing.push(`a backup younger than ${WITHDRAWAL_RETENTION_DAYS} days`);
  if (!coverage || !(Date.parse(coverage.since) <= taken)) missing.push("a withdrawal record that was on since before the backup");
  // The hourly run records revocations that a request could not.
  if (!coverage || !(Date.parse(coverage.last) >= closed)) missing.push("an hourly run of the withdrawal record after closing");

  const { entries, prunedThrough, through } = history;
  for (let sequence = prunedThrough + 1, i = 0; sequence <= through; sequence++)
    if (entries[i]?.sequence === sequence) i++;
    else missing.push(`entry ${sequence} of the withdrawal record`);
  if (entries.length > through - prunedThrough) missing.push("a withdrawal record without extra entries");
  if (!(through >= backup.historyThrough)) missing.push("a withdrawal record at least as long as when the backup was taken");
  if (records.witnessedThrough !== null && !(through >= records.witnessedThrough))
    missing.push(`a complete withdrawal record: it ends at entry ${through}, and its witness saw entry ${records.witnessedThrough}`);

  const last = new Map<string, number>();
  const withdrawals = entries.map(entry => {
    const withdrawal = toWithdrawal(entry, backup.projectId, point.userId);
    last.set(`${withdrawal.target} ${withdrawal.id}`, entry.sequence);
    return withdrawal;
  });
  entries.forEach((entry, i) => {
    const w = withdrawals[i];
    if (entry.settledAt || w.projectId !== backup.projectId || last.get(`${w.target} ${w.id}`) !== entry.sequence) return;
    const decision = decisions[entry.sequence];
    if (!decision) missing.push(`a decision on entry ${entry.sequence}: was ${entry.kind} ${entry.id} deleted?`);
    else w.returned = decision === "kept";
  });

  const sceneRevisions: Record<string, number> = {};
  if (!(kept <= taken)) missing.push("a backup taken after the highest revision was kept");
  const edited = new Set(records.editedScenes), registered = new Set(records.registeredScenes);
  for (const { id, revision, editedAt } of restoredScenes) {
    const issued = records.issuedRevisions[id], live = records.liveRevisions?.[id] ?? null;
    if (issued === undefined) { missing.push(`an answer from the coordinator of scene ${id}`); continue; }
    // Gone there without a word in the record: that database is the wrong one or was put back, or the record lost the deletion.
    if (records.liveRevisions && live === null && !entries.some((entry, i) => {
      const w = withdrawals[i];
      return !w.returned && w.projectId === backup.projectId && last.get(`${w.target} ${w.id}`) === entry.sequence
        && (w.target === "project" || (w.target === "scene" && w.id === id));
    })) {
      missing.push(`the real replaced database, or a complete withdrawal record: scene ${id} is not in that database, and the record has no deletion of it`);
      continue;
    }
    // First the account's record: if it lost its list, it may have lost deletions too, and no answer
    // about one scene can repair that.
    if (!edited.has(id)) {
      const known = registered.has(id) ? "its coordinator" : coverage && editedAt && editedAt > coverage.since ? "the backup" : null;
      if (known) { missing.push(`a complete withdrawal record: ${known} shows scene ${id} was edited while recording was on, and the record does not`); continue; }
    }
    // Then the coordinator. The number is saved before each edit, so it can never be below a stored revision.
    const floor = Math.max(revision, live ?? 0);
    const lost = issued === null
      ? edited.has(id) ? "it was edited while recording was on, and its coordinator has no number"
        : floor > revision ? `the replaced database has ${live}, and its coordinator has no number` : null
      : issued < revision ? `its coordinator says ${issued}, below the backup's ${revision}`
        : issued < floor ? `its coordinator says ${issued}, below the replaced database's ${live}` : null;
    // No number and no sign of an edit since recording began: the backup has the highest.
    if (!lost) sceneRevisions[id] = issued ?? revision;
    else if (Number.isSafeInteger(highest[id]) && highest[id] >= Math.max(floor, issued ?? 0)) sceneRevisions[id] = highest[id];
    else missing.push(`the highest revision of scene ${id}: ${lost}`);
  }
  if (missing.length) return { state: "held" as const, missing };
  return {
    state: "read" as const,
    backup: { ...backup, historyThrough: prunedThrough },
    history: { historyThrough: through, withdrawals } satisfies Pick<RestoreAuthority, "historyThrough" | "withdrawals">,
    sceneRevisions,
    /** For `planReopen`: the environment stays closed while one of these works. */
    adminGrants: withdrawals.filter(w => w.id.startsWith("admin-grant:")).map(w => w.id.slice("admin-grant:".length)),
    /** For `planReopen`: files of this project whose safety check was withdrawn, by digest. */
    revokedChecks: withdrawals.filter(w => w.projectId === backup.projectId && w.id.startsWith("file-check:")).map(w => w.id.slice("file-check:".length)),
  };
}
