/**
 * Reopens a restored copy of the whole database, every project in it (#548).
 * Local rehearsal only: `target` must be "local", and it never opens anything
 * itself. It says whether a person may.
 *
 * Nothing is changed until every project has a plan, and nothing passes until
 * every project has been read back. One held project keeps all of them closed,
 * because they share one database.
 */
import type { RestoreRecords } from "../../shared/withdrawal-history";
import { prepareIsolatedRestore, type RecoveryManifest, type RestoreAuthority } from "./recovery-fence";
import { fromRecords, type Decisions, type HighestRevisions, type RestoredScene } from "./recovery-records";
import { planReopen, reopenProblems, type CurrentCounters, type ReopenPlan, type RestoredState, type Statement } from "./recovery-reopen";

export interface ProjectBackup {
  userId: string;
  manifest: RecoveryManifest;
  /** SHA-256 of every object listed, by key. */
  mediaDigests: Record<string, string>;
  /** Every scene of the project in the backup, with its revision. */
  sceneRevisions: Record<string, number>;
  /** Of the restored copy, computed again after restoring. */
  observedSceneDigest: string;
  draft: Pick<CurrentCounters, "briefDraftVersion" | "briefDraftDiscarded">;
  neverDispatched?: readonly string[];
  decisions?: Decisions;
  highest?: HighestRevisions;
}
export interface RestoreRun {
  target: string;
  takenAt: string;
  closedAt: string;
  revisionsKeptSince: string;
  authority: Pick<RestoreAuthority, "generation" | "preparedBy" | "verifiedBy" | "approvedBy" | "evidenceFreshUntil">;
  now: number;
  /** File name of the last migration that the Worker to be reopened was built with. */
  migration: string;
  /**
   * Who settled how people sign in. A password or Google link changed since the backup is undone,
   * so a stolen password can work again, and nothing outside the database records such a change.
   */
  signInsCheckedBy?: string;
  /** Who compared every account's plan with Stripe, also accounts without credits in the copy. */
  plansCheckedBy?: string;
  projects: readonly ProjectBackup[];
  /**
   * Who compared each account's credits with the provider's and Stripe's records,
   * by user id. A restore returns charges made after the backup and forgets
   * credits bought since; nothing here can see or repair that.
   */
  creditsCheckedBy?: Readonly<Record<string, string>>;
  /**
   * Only when the replaced database cannot be read, or shows nothing later than the backup:
   * who settled what each account had in Recently deleted, by user id. Nothing else kept that.
   */
  recentlyDeletedCheckedBy?: Readonly<Record<string, string>>;
  /**
   * Who confirmed that the database read as the replaced one is that database, never put
   * back by Time Travel. Its answers cannot show this: once anyone edits it, it looks used.
   */
  replacedDatabaseCheckedBy?: string;
}
export interface RestoreStores {
  /** Every project in the restored copy, and what works or can still run outside all of them. */
  scope(): Promise<{ projects: { id: string; userId: string }[]; outside: string[]; creditAccounts: string[]; migration: string | null }>;
  observe(userId: string, projectId: string): Promise<RestoredState & { scenes: RestoredScene[]; recentlyDeleted: string[] }>;
  /** From the live objects, through the maintenance Worker. Throws rather than answer in part. */
  records(userId: string, sceneIds: string[]): Promise<RestoreRecords>;
  /** The live coordinators keep these as their highest revisions, through the maintenance Worker. Never lowers one. */
  raiseRevisions(revisions: Record<string, number>): Promise<void>;
  /** All statements of all projects, in one transaction. */
  apply(statements: Statement[]): Promise<void>;
  removeMedia(keys: string[]): Promise<void>;
  writeDraft(userId: string, projectId: string, draft: NonNullable<ReopenPlan["briefDraft"]>): Promise<void>;
}
export type RestoreOutcome =
  /** Nothing was changed. */
  | { state: "held"; missing: string[] }
  /** Changed, but not as planned. Start again from the backup in an empty target. */
  | { state: "stopped"; problems: string[] }
  /** Read back as planned. A person may open it. */
  | { state: "ready-to-open"; generation: number; sceneRevisions: Record<string, number>; unresolvedJobs: string[] };

const text = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** What the live records say now that they did not say when the plan was made. */
function changedSince(before: RestoreRecords, after: RestoreRecords, plan: ReopenPlan): string[] {
  const changed: string[] = [], same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  if (!same(before.history, after.history) || before.coverage?.since !== after.coverage?.since) changed.push("the withdrawal record changed while the restore ran");
  if (!same([before.liveNewest, before.recentlyDeleted], [after.liveNewest, after.recentlyDeleted])) changed.push("the replaced database changed while the restore ran");
  for (const [id, issued] of Object.entries(before.issuedRevisions)) {
    const expected = plan.sceneRevisions[id] ?? issued;
    if (after.issuedRevisions[id] !== expected) changed.push(`the coordinator of scene ${id} is at ${after.issuedRevisions[id]}, expected ${expected}`);
  }
  return changed;
}

export async function runRestore(run: RestoreRun, stores: RestoreStores): Promise<RestoreOutcome> {
  if (run.target !== "local") return { state: "held", missing: ["the owner's approval: this runner works on a local copy only"] };
  const missing: string[] = [], plans: { backup: ProjectBackup; plan: ReopenPlan; sceneIds: string[]; records: RestoreRecords }[] = [];
  try {
    const scope = await stores.scope(), given = new Map(run.projects.map(p => [p.manifest.projectId, p]));
    if (given.size !== run.projects.length) missing.push("one backup for each project, not two");
    if (!scope.projects.length) missing.push("a restored copy with a project in it");
    for (const { id, userId } of scope.projects) if (given.get(id)?.userId !== userId) missing.push(`a backup of project ${id}, which is in the restored copy`);
    for (const id of given.keys()) if (!scope.projects.some(p => p.id === id)) missing.push(`project ${id} in the restored copy`);
    for (const item of scope.outside) missing.push(`a decision by hand on ${item}, which belongs to no restored project`);
    if (!run.migration || scope.migration !== run.migration)
      missing.push(`a copy with the Worker's own schema: its last migration is ${scope.migration ?? "unknown"}, and the Worker was built with ${run.migration || "unknown"}`);
    if (!run.signInsCheckedBy?.trim()) missing.push("a person who settled passwords and Google links changed since the backup, which this restore undoes");
    if (!run.plansCheckedBy?.trim()) missing.push("a person who compared every account's plan with Stripe, which this restore does not repair");
    for (const id of scope.creditAccounts)
      if (!run.creditsCheckedBy?.[id]?.trim()) missing.push(`a person who checked the credits of account ${id}, which this restore does not repair`);
    if (missing.length) return { state: "held", missing };

    for (const backup of run.projects) {
      const { userId, manifest } = backup, hold = (items: string[]) => missing.push(...items.map(m => `${manifest.projectId}: ${m}`));
      const restored = await stores.observe(userId, manifest.projectId);
      // Each scene gets a new number when the plan is applied, so this also refuses a copy that an earlier run changed.
      const found = Object.fromEntries(restored.scenes.map(s => [s.id, s.revision]));
      hold([...new Set([...Object.keys(backup.sceneRevisions), ...Object.keys(found)])].sort().filter(id => backup.sceneRevisions[id] !== found[id])
        .map(id => `an unchanged copy of the backup: scene ${id} is at ${found[id] ?? "no revision"}, and the backup has ${backup.sceneRevisions[id] ?? "no such scene"}`));
      const records = await stores.records(userId, restored.scenes.map(s => s.id));
      // A database put back in place by Time Travel answers too, with nothing deleted. One that shows
      // nothing later than the backup may be that one, or simply unused since: a person must say.
      const unsettled = !records.recentlyDeleted ? "could not be read"
        : !run.replacedDatabaseCheckedBy?.trim() ? "has nobody who confirmed that it was never put back in time"
        : !(Date.parse(records.liveNewest ?? "") > Date.parse(run.takenAt)) ? "shows nothing later than the backup, so it may have been put back in time" : null;
      if (unsettled && !run.recentlyDeletedCheckedBy?.[userId]?.trim())
        hold([`a person who settled what account ${userId} had in Recently deleted: the replaced database ${unsettled}`]);
      // Marked again in the copy, it is closed to everyone and its owner can still undo the deletion.
      const back = [`project ${manifest.projectId}`, ...restored.scenes.map(s => `scene ${s.id}`)]
        .filter(item => records.recentlyDeleted?.includes(item) && !restored.recentlyDeleted.includes(item));
      hold(back.map(item => `${item} marked as deleted in the copy: it was in Recently deleted, and this backup has it live`));
      const read = fromRecords(manifest, { userId, takenAt: run.takenAt, closedAt: run.closedAt, revisionsKeptSince: run.revisionsKeptSince },
        records, restored.scenes, backup.decisions, backup.highest);
      if (read.state === "held") { hold(read.missing); continue; }
      const verified = prepareIsolatedRestore(read.backup, { projectId: manifest.projectId, ...run.authority, ...read.history }, backup.observedSceneDigest, run.now);
      if (verified.state === "held") { hold(["three different people, fresh evidence, a matching scene, and a project that was not deleted since"]); continue; }
      const plan = planReopen(verified, restored, backup.mediaDigests, {
        ...backup.draft, sceneRevisions: read.sceneRevisions, neverDispatched: backup.neverDispatched ?? [], revokedAdminGrants: read.adminGrants, revokedChecks: read.revokedChecks,
      }, new Date(run.now).toISOString());
      if (plan.state === "held") hold(plan.missing);
      else plans.push({ backup, plan, records, sceneIds: restored.scenes.map(s => s.id) });
    }
  } catch (e) {
    return { state: "held", missing: [...missing, `a complete reading: ${text(e)}`] };
  }
  if (missing.length) return { state: "held", missing };

  const problems: string[] = [];
  try {
    // First, so that a restore that stops here, or a later one, still opens above every number handed out.
    await stores.raiseRevisions(Object.assign({}, ...plans.map(p => p.plan.sceneRevisions)));
    await stores.apply(plans.flatMap(p => p.plan.statements));
    await stores.removeMedia(plans.flatMap(p => p.plan.deleteMedia));
    for (const { backup: { userId, manifest }, plan } of plans) if (plan.briefDraft) await stores.writeDraft(userId, manifest.projectId, plan.briefDraft);
    for (const { backup: { userId, manifest }, plan } of plans)
      problems.push(...reopenProblems(plan, await stores.observe(userId, manifest.projectId)).map(p => `${manifest.projectId}: ${p}`));
    // Asked again last: whatever changed while this ran is not in the plan.
    for (const { backup: { userId, manifest }, plan, records, sceneIds } of plans)
      problems.push(...changedSince(records, await stores.records(userId, sceneIds), plan).map(p => `${manifest.projectId}: ${p}`));
    problems.push(...(await stores.scope()).outside.map(item => `${item} appeared outside every project`));
  } catch (e) {
    problems.push(`the run was interrupted: ${text(e)}`);
  }
  if (problems.length) return { state: "stopped", problems };
  return {
    state: "ready-to-open", generation: run.authority.generation + 1,
    sceneRevisions: Object.assign({}, ...plans.map(p => p.plan.sceneRevisions)), unresolvedJobs: plans.flatMap(p => p.plan.unresolvedJobs),
  };
}
