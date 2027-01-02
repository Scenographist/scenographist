/** Offline restore planning. Current control-plane state must be supplied separately from backup data. */
export interface RecoveryManifest {
  projectId: string;
  revision: number;
  sceneDigest: string;
  historyThrough: number;
  media: readonly string[];
  grants: readonly string[];
}
export interface Withdrawal {
  sequence: number;
  projectId: string;
  /** A withdrawn project is never restored; its id is the project's own. */
  target: "media" | "grant" | "scene" | "project" | "chat" | "task" | "package";
  id: string;
  /** It exists again, as a deleted file does once uploaded again. The last entry for an id decides. */
  returned?: boolean;
}
export interface RestoreAuthority {
  projectId: string;
  generation: number;
  historyThrough: number;
  withdrawals: readonly Withdrawal[];
  preparedBy: string;
  verifiedBy: string;
  approvedBy: string;
  evidenceFreshUntil: number;
}

export function prepareIsolatedRestore(
  backup: RecoveryManifest,
  authority: RestoreAuthority,
  observedSceneDigest: string,
  now: number,
) {
  const distinctOperators = new Set([authority.preparedBy, authority.verifiedBy, authority.approvedBy]);
  const evidenceValid = Number.isFinite(now) && Number.isFinite(authority.evidenceFreshUntil)
    && now < authority.evidenceFreshUntil && distinctOperators.size === 3 && [...distinctOperators].every(Boolean);
  const currentGeneration = Number.isSafeInteger(authority.generation)
    && authority.generation >= 0 && authority.generation < Number.MAX_SAFE_INTEGER;
  const historyValid = Number.isSafeInteger(backup.historyThrough) && backup.historyThrough >= 0
    && Number.isSafeInteger(authority.historyThrough) && authority.historyThrough >= backup.historyThrough
    && authority.historyThrough - backup.historyThrough === authority.withdrawals.length
    && authority.withdrawals.every((item, i) => item.sequence === backup.historyThrough + i + 1
      && ["media", "grant", "scene", "project", "chat", "task", "package"].includes(item.target) && item.id && item.projectId);
  if (!evidenceValid || !currentGeneration || !historyValid || !Number.isSafeInteger(backup.revision)
    || backup.revision < 0 || !backup.projectId || authority.projectId !== backup.projectId
    || !/^[a-f0-9]{64}$/.test(backup.sceneDigest) || observedSceneDigest !== backup.sceneDigest)
    return { state: "held" as const };

  const withdrawn = { media: new Set<string>(), grant: new Set<string>(), scene: new Set<string>(),
    project: new Set<string>(), chat: new Set<string>(), task: new Set<string>(), package: new Set<string>() };
  for (const item of authority.withdrawals)
    if (item.projectId === backup.projectId) withdrawn[item.target][item.returned ? "delete" : "add"](item.id);
  if (withdrawn.project.size) return { state: "held" as const };
  return {
    state: "verified" as const, projectId: backup.projectId, generation: authority.generation + 1,
    revision: backup.revision, sceneDigest: backup.sceneDigest,
    // A deleted package takes its files with it: users/<user>/exports/<package>/…
    media: backup.media.filter(id => !withdrawn.media.has(id) && !withdrawn.package.has(/^users\/[^/]+\/exports\/([^/]+)\//.exec(id)?.[1] ?? "")),
    grants: backup.grants.filter(id => !withdrawn.grant.has(id)),
    deletedScenes: [...withdrawn.scene], deletedChats: [...withdrawn.chat], deletedTasks: [...withdrawn.task], deletedPackages: [...withdrawn.package],
  };
}

type VerifiedRestore = Extract<ReturnType<typeof prepareIsolatedRestore>, { state: "verified" }>;
export function canResumeAttempt(
  restore: VerifiedRestore,
  attempt: Pick<VerifiedRestore, "projectId" | "generation" | "sceneDigest">,
) {
  return restore.projectId === attempt.projectId && restore.generation === attempt.generation
    && restore.sceneDigest === attempt.sceneDigest;
}
