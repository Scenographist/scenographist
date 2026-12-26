// Runs one claimed subtask through a bounded agent session (SCENO-INT-31, #611).
//
// This is where the durable team state (team-store.mjs) meets an actual model
// runtime (agent-session.mjs). The two stay separate: the store decides who may
// work, the session does the work, and neither accepts it. A finished subtask
// comes back as an exact patch for independent review; every other ending gives
// the lease, the worktree and the unused branch back.
import { spawnSync } from 'node:child_process';
import { runSession } from './agent-session.mjs';
import { patchFiles, patchOf } from './controlled-exec.mjs';
import { TASK_SCHEMA } from './specialists.mjs';
import { checkPlan } from './team.mjs';

/**
 * `team` is a TeamStore (or a TeamCoordinator) with the plan registered under `key`.
 * `now()` is the supervisor's clock in whole milliseconds, the one the leases use.
 * `session` holds the other trusted inputs of runSession().
 *
 * Returns { status, record, transcript, epoch, ... }:
 *   not-started      no lease was granted; `reason` says why
 *   awaiting-review  `patch` is the exact change and `worktree` holds it. The lease is kept
 *                    for the handoff; the supervisor commits, gets it reviewed, then cleans up.
 *   answered         completed without a change
 *   returned         abstained, asked, escalated, ran out of budget or failed: a person decides
 *   unconfirmed      the claims could not be read or saved, or no exact patch could be made; finished work stays in `worktree` and a person decides
 *   discarded        the lease was lost, or the change is outside the subtask: nothing is kept
 */
export async function runSubtask({ team, key, plan, roles, evaluations, policy, subtaskId, agentId, repo, now, ttlMs, session }) {
  const subtask = plan.subtasks.find((s) => s.id === subtaskId);
  const checked = checkPlan(plan, roles, evaluations, policy);
  if (!subtask || !checked.ok) return { status: 'not-started', reason: 'invalid-plan', record: null, transcript: [] };
  const claim = team.claim(key, subtaskId, agentId, now(), ttlMs);
  if (!claim.granted) return { status: 'not-started', reason: claim.reason, record: null, transcript: [] };
  const { epoch } = claim;

  let worktree;
  let keep = false;
  try {
    worktree = team.allocateWorktree(key, subtaskId, agentId, epoch, now(), repo);
    const { record, transcript } = await runSession({
      ...session, roles, repo, agentId, workspace: worktree.dir,
      task: { schema: TASK_SCHEMA, id: subtask.id, baseSha: plan.baseSha, taskClass: subtask.taskClass, paths: subtask.paths, domains: [], actions: subtask.actions },
      decision: checked.routes.find((r) => r.subtaskId === subtaskId).decision,
      // Never work longer than the lease lasts.
      limits: { ...session.limits, wallMs: Math.min(session.limits?.wallMs ?? ttlMs, ttlMs, 3_600_000) },
    });
    const ended = (status, extra = {}) => ({ status, record, transcript, epoch, ...extra });
    // Another agent may hold the subtask by now. Its work must not meet this one's.
    let still;
    try {
      still = team.renew(key, subtaskId, agentId, now(), ttlMs, epoch);
    } catch (error) {
      // Nobody can say whether the lease still holds. Finished work is kept for a person, and none of it is a candidate.
      keep = record.outcome === 'completed' && record.changedPaths.length > 0;
      return ended('unconfirmed', { reason: String(error.code ?? 'error'), ...(keep ? { worktree, branch: subtask.branch } : {}) });
    }
    if (!still.granted) return ended('discarded', { reason: `lease: ${still.reason}` });
    if (record.outcome !== 'completed') return ended('returned', { reason: `${record.outcome}: ${record.reason}` });
    if (!record.changedPaths.length) return ended('answered');
    let patch;
    try {
      patch = patchOf(worktree.dir, plan.baseSha);
    } catch (error) {
      if (error.code === 'no-change') return ended('answered'); // every write put back what was already there
      // There is work, but no exact patch of it. Nobody should lose it for that.
      keep = true;
      return ended('unconfirmed', { reason: error.message, worktree, branch: subtask.branch });
    }
    // Read back from Git: a test command could have changed files the session never wrote.
    const { files, special, error } = patchFiles(worktree.dir, patch.bytes);
    if (error || special || !files.every((path) => subtask.paths.includes(path))) return ended('discarded', { reason: error ?? special ?? 'the change is outside the subtask' });
    keep = true;
    return ended('awaiting-review', { patch, files, worktree, branch: subtask.branch });
  } finally {
    if (!keep) {
      if (worktree) {
        worktree.remove();
        // The branch would block the next attempt. Deleted only while it still points at the base.
        spawnSync('git', ['-C', repo, 'update-ref', '-d', `refs/heads/${subtask.branch}`, plan.baseSha], { env: { PATH: '/usr/bin:/bin', HOME: '/nonexistent', GIT_CONFIG_NOSYSTEM: '1' } });
      }
      try { team.release(key, subtaskId, agentId, epoch); } catch { /* the lease then ends by itself */ }
    }
  }
}
