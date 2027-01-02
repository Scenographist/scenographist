/**
 * What must change in a restored, still closed environment before anyone reads
 * or writes it (#548). Pure planning: the caller runs the statements and object
 * deletes, reads the environment back, and opens it only if `reopenProblems`
 * is empty. `prepareIsolatedRestore` decides whether a restore may go ahead and
 * what it keeps; this decides how that is applied.
 *
 * Revisions. A write is accepted when its base revision equals the stored one,
 * so a scene restored under its old number would accept an edit made against
 * different content with the same number. Each restored scene is therefore
 * numbered above every revision that was ever handed out, and the Worker's
 * existing 409 refuses every older editor.
 */
import type { prepareIsolatedRestore } from "./recovery-fence";

type VerifiedRestore = Extract<ReturnType<typeof prepareIsolatedRestore>, { state: "verified" }>;

/** Read from the restored copy. */
export interface RestoredState {
  scenes: { id: string; revision: number }[];
  chats: string[];
  tasks: string[];
  /** Every object of the project but the brief draft, by R2 key, with the SHA-256 of its bytes. */
  media: Record<string, string>;
  /** Grants that still work, as `review-link:<id>`, `package-link:<id>`, `estimate-link:<id>` or `api-token:<id>`. */
  grants: string[];
  /** Generation jobs still queued or running. */
  unfinishedJobs: string[];
  /** Export packages still queued or running and not cancelled. */
  unfinishedExports: string[];
  /** Admin grants that still work, by id. */
  adminGrants: string[];
  /** Files with a safety check that is not withdrawn, by digest. */
  fileChecks: string[];
  /** Changes a connected tool proposed that a person could still approve. */
  proposals: string[];
  sessions: number;
  /** Password recovery links, used or not (#844). */
  recoveryLinks: number;
  /** Null when there is no draft object. A discarded draft is a marker that keeps counting. */
  briefDraft: { version: number; discarded: boolean } | null;
}

/** Kept outside the backup, and read after it was taken. */
export interface CurrentCounters {
  /** Highest revision the live scene reached, by scene id. */
  sceneRevisions: Record<string, number>;
  /** Highest version the live brief draft reached, 0 if there never was one. */
  briefDraftVersion: number;
  /** The live draft was discarded, so the restored text must not come back. */
  briefDraftDiscarded: boolean;
  /** Unfinished jobs proven never to have reached a provider. */
  neverDispatched: readonly string[];
  /** Admin grants the withdrawal record says were revoked: `adminGrants` from `fromRecords`. */
  revokedAdminGrants: readonly string[];
  /** Files whose safety check was withdrawn, by digest: `revokedChecks` from `fromRecords`. */
  revokedChecks: readonly string[];
}

export interface Statement { sql: string; params: (string | number)[] }

export interface ReopenPlan {
  state: "ready";
  statements: Statement[];
  deleteMedia: string[];
  /** Restored scene id to the revision it reopens at. */
  sceneRevisions: Record<string, number>;
  chats: string[];
  tasks: string[];
  /** What the draft object must become; a discarded one keeps no text. Null when there never was a draft. */
  briefDraft: RestoredState["briefDraft"];
  media: Record<string, string>;
  grants: string[];
  /** Must be revoked before opening. The plan does not do it: the database wants a named operator for that. */
  revokedAdminGrants: string[];
  revokedChecks: string[];
  /** Jobs whose outcome at the provider must be looked up by a person. */
  unresolvedJobs: string[];
}

export const RESTORED_JOB_REASON = "Restored from a backup; this run's outcome is not known";
export const RESTORED_UNSENT_REASON = "Restored from a backup before this run was sent";

const above = (restored: number, highest: number | undefined) =>
  Number.isSafeInteger(restored) && restored >= 0 && highest !== undefined && Number.isSafeInteger(highest)
    && highest >= restored && highest < Number.MAX_SAFE_INTEGER ? highest + 1 : null;

export function planReopen(
  restore: VerifiedRestore, restored: RestoredState, mediaDigests: Record<string, string>,
  current: CurrentCounters, at: string,
): ReopenPlan | { state: "held"; missing: string[] } {
  const missing: string[] = [];
  const statements: Statement[] = [];
  const run = (sql: string, ...params: (string | number)[]) => statements.push({ sql, params });
  const keepMedia = new Set(restore.media), keepGrants = new Set(restore.grants);
  const deleted = new Set(restore.deletedScenes);

  const sceneRevisions: Record<string, number> = {};
  for (const scene of restored.scenes) {
    if (deleted.has(scene.id)) {
      run("DELETE FROM scenes WHERE id = ?", scene.id);
      continue;
    }
    const next = above(scene.revision, current.sceneRevisions[scene.id]);
    if (next === null) { missing.push(`highest revision of scene ${scene.id}`); continue; }
    sceneRevisions[scene.id] = next;
    // Not updated_at: nobody worked on it, and the sweep of Recently deleted takes a later save for work and brings the item back.
    run("UPDATE scenes SET revision = ?, graph = json_set(graph, '$.revision', ?) WHERE id = ? AND revision = ?",
      next, next, scene.id, scene.revision);
  }

  const keep = (table: string, ids: string[], gone: string[]) => ids.filter(id => {
    if (!gone.includes(id)) return true;
    run(`DELETE FROM ${table} WHERE id = ?`, id);
    return false;
  });
  // As when the chat was first deleted, the project's preview line follows what is left.
  for (const id of restored.chats.filter(id => restore.deletedChats.includes(id)))
    run(`UPDATE projects SET last_message = (SELECT substr(content, 1, 200) FROM chat_messages
      WHERE project_id = projects.id AND role = 'user' AND chat_id NOT IN (SELECT value FROM json_each(?))
      ORDER BY created_at DESC LIMIT 1) WHERE id = (SELECT project_id FROM project_chats WHERE id = ?)`,
      JSON.stringify(restore.deletedChats), id);
  const chats = keep("project_chats", restored.chats, restore.deletedChats);
  const tasks = keep("tasks", restored.tasks, restore.deletedTasks);

  // Its files leave with the media below.
  for (const id of restore.deletedPackages) run("DELETE FROM export_packages WHERE id = ?", id);

  // What the backup listed is what was reviewed: anything else in the copy goes too.
  // A file whose safety check was withdrawn stays unusable. If the backup knows of no check to withdraw, the file goes.
  for (const digest of new Set(current.revokedChecks)) {
    run("UPDATE project_media_versions SET state = 'revoked', lease_until = NULL WHERE project_id = ? AND revision = ? AND state <> 'revoked'", restore.projectId, digest);
    if (!restored.fileChecks.includes(digest)) for (const key of keepMedia) if (key.endsWith(`/projects/${restore.projectId}/files/${digest}`)) keepMedia.delete(key);
  }
  const media: Record<string, string> = {};
  const deleteMedia: string[] = [];
  for (const [key, digest] of Object.entries(restored.media)) {
    if (!keepMedia.has(key)) { deleteMedia.push(key); continue; }
    media[key] = digest;
    if (mediaDigests[key] !== digest) missing.push(`matching bytes for ${key}`);
  }
  for (const key of keepMedia) if (!(key in restored.media)) missing.push(`object ${key}`);

  const grants: string[] = [];
  for (const grant of restored.grants) {
    if (keepGrants.has(grant)) { grants.push(grant); continue; }
    const [kind, id] = [grant.slice(0, grant.indexOf(":")), grant.slice(grant.indexOf(":") + 1)];
    if (kind === "review-link") run("UPDATE review_links SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL", at, id);
    else if (kind === "package-link") run("UPDATE package_share_grants SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL", at, id);
    else if (kind === "estimate-link") run("UPDATE estimate_share_grants SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL", at, id);
    else if (kind === "api-token") run("UPDATE api_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL", at, id);
    else missing.push(`a way to revoke ${grant}`);
  }
  // A sign-out, a used code and a used refresh token leave no withdrawal record,
  // so none of these is trusted after a restore. People and connectors sign in again.
  run("DELETE FROM sessions");
  run("DELETE FROM oauth_codes");
  run("DELETE FROM oauth_refresh_tokens");
  // A recovery link used after the backup would work again (#844).
  run("DELETE FROM password_resets");

  // The queue message, or the job's own alarm, would send a restored queued job
  // again. Only a job proven unsent may be retried by its owner; a blocked one may not.
  const unsent = new Set(current.neverDispatched);
  const unresolvedJobs = restored.unfinishedJobs.filter(id => !unsent.has(id));
  for (const id of restored.unfinishedJobs)
    run("UPDATE generation_jobs SET status = ?, status_reason = ?, finished_at = ?, updated_at = ? WHERE id = ? AND status IN ('queued','running')",
      unsent.has(id) ? "interrupted" : "blocked", unsent.has(id) ? RESTORED_UNSENT_REASON : RESTORED_JOB_REASON, at, at, id);
  for (const id of restored.unfinishedExports) {
    run("UPDATE export_files SET status = 'failed', error = ? WHERE package_id = ? AND status IN ('queued','running')", RESTORED_JOB_REASON, id);
    run("UPDATE export_packages SET status = 'failed', error = ?, cancelled_at = ?, updated_at = ? WHERE id = ? AND status IN ('queued','running')",
      RESTORED_JOB_REASON, at, at, id);
  }

  // One decided since the backup would wait for approval again, and could start the same paid run twice.
  for (const id of restored.proposals)
    run("UPDATE mcp_proposals SET status = 'rejected', decided_at = ? WHERE id = ? AND status = 'pending'", at, id);

  // Draft versions have the same weakness as scene revisions, and the same cure.
  // The marker is written even if the backup has no draft, so an old tab's
  // version can never match a later draft.
  let briefDraft: RestoredState["briefDraft"] = null;
  if (restored.briefDraft || current.briefDraftVersion) {
    const version = above(restored.briefDraft?.version ?? 0, current.briefDraftVersion);
    if (version === null) missing.push("highest brief draft version");
    else briefDraft = { version, discarded: !restored.briefDraft || restored.briefDraft.discarded || current.briefDraftDiscarded };
  }
  if (missing.length) return { state: "held", missing };
  return { state: "ready", statements, deleteMedia, sceneRevisions, chats, tasks, briefDraft, media, grants, revokedAdminGrants: [...current.revokedAdminGrants], revokedChecks: [...current.revokedChecks], unresolvedJobs };
}

/** Compare the environment, read back after the plan ran, with the plan. Empty means it may open. */
export function reopenProblems(plan: ReopenPlan, observed: RestoredState): string[] {
  const problems: string[] = [];
  const seen = Object.fromEntries(observed.scenes.map(s => [s.id, s.revision]));
  for (const id of new Set([...Object.keys(plan.sceneRevisions), ...Object.keys(seen)]))
    if (seen[id] !== plan.sceneRevisions[id]) problems.push(`scene ${id} is at ${seen[id]}, expected ${plan.sceneRevisions[id]}`);
  for (const key of new Set([...Object.keys(plan.media), ...Object.keys(observed.media)]))
    if (observed.media[key] !== plan.media[key]) problems.push(`object ${key} is not as planned`);
  for (const kind of ["chats", "tasks"] as const)
    for (const id of new Set([...plan[kind], ...observed[kind]]))
      if (!plan[kind].includes(id) || !observed[kind].includes(id)) problems.push(`${kind.slice(0, -1)} ${id} is not as planned`);
  for (const grant of observed.grants) if (!plan.grants.includes(grant)) problems.push(`${grant} still works`);
  for (const id of observed.adminGrants) if (plan.revokedAdminGrants.includes(id)) problems.push(`admin grant ${id} still works`);
  for (const id of observed.fileChecks) if (plan.revokedChecks.includes(id)) problems.push(`the withdrawn safety check of file ${id} counts again`);
  for (const id of observed.proposals) problems.push(`proposal ${id} can still be approved`);
  for (const id of observed.unfinishedJobs) problems.push(`job ${id} can still run`);
  for (const id of observed.unfinishedExports) problems.push(`export ${id} can still run`);
  if (observed.recoveryLinks) problems.push(`${observed.recoveryLinks} password recovery links remain`);
  if (observed.sessions) problems.push(`${observed.sessions} sessions remain`);
  if (observed.briefDraft?.version !== plan.briefDraft?.version || observed.briefDraft?.discarded !== plan.briefDraft?.discarded)
    problems.push("the brief draft is not as planned");
  return problems;
}
