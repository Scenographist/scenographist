// One supervisor for the local agents (SCENO-INT-31 #611, with #604, #612, #614, #615).
//
// The parts existed and were tested apart: durable claims (team-store.mjs), verified memory (memory-store.mjs),
// signed generations (generation-sync.mjs) and the bounded session (agent-run.mjs). This opens them together with
// the settings each one leaves to its caller, and refuses to start without them:
//
//   - every store has a checkpoint in one private directory that no store, repository or worktree contains;
//   - a task's base commit is on an approved branch, so text from an unmerged branch is never evidence;
//   - an agent reads learned repairs only through LearningLoop, so a change on the memory side withdraws them at once;
//   - a session starts only within the owner's limits for the whole team;
//   - a repair is learned only if the failure it fixes was shown to repeat.
//
// It holds no key, starts no model, opens no connection and accepts no work: a finished patch goes to independent
// review. Contract: docs/intelligence/supervisor.md.
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import { runSubtask } from './agent-run.mjs';
import { DEFAULTS } from './agent-session.mjs';
import { CheckpointAuthority } from './checkpoint-client.mjs';
import { FileCheckpoint, GenerationStore } from './generation-sync.mjs';
import { repairSupport } from './intermittence.mjs';
import { LearningLoop } from './learning-loop.mjs';
import { MemoryFile } from './memory-store.mjs';
import { openTeam } from './team-gate.mjs';
import { TeamStore } from './team-store.mjs';

export class SupervisorError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}
const requireThat = (ok, code) => { if (!ok) throw new SupervisorError(code); };
const REPAIR = 'sceno.intelligence.repair/v1';
const SHA = /^[0-9a-f]{40}$/;
const BRANCH = /^refs\/(?:heads|remotes)\/[A-Za-z0-9][A-Za-z0-9._/-]{0,200}$/;
/** What an agent may be given knowledge for. Never training. */
export const KNOWLEDGE_PURPOSES = Object.freeze(['retrieval', 'repair-guidance']);

const git = (repo, args) => spawnSync('git', ['-c', 'core.fsmonitor=false', '--no-replace-objects', '-C', repo, ...args], {
  timeout: 30_000, env: { PATH: '/usr/bin:/bin', HOME: '/nonexistent', LANG: 'C', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1' },
});

/** Whether a commit is on one of the approved branches. A branch that is missing approves nothing. */
export function onApprovedBranch(repo, commit, branches) {
  requireThat(Array.isArray(branches) && branches.length > 0 && branches.every((name) => BRANCH.test(name) && !name.includes('..')), 'approved-branches');
  return SHA.test(commit ?? '') && branches.some((name) => git(repo, ['merge-base', '--is-ancestor', commit, name]).status === 0);
}

/** A real directory that belongs to this user and that nobody else can open. */
function privateDirectory(path, code) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  requireThat(stat?.isDirectory(), code);
  if (process.getuid) requireThat(stat.uid === process.getuid() && (stat.mode & 0o077) === 0, code);
  return realpathSync(path);
}
const contains = (outer, inner) => {
  const from = relative(outer, inner);
  return from === '' || !(from === '..' || from.startsWith(`..${sep}`) || isAbsolute(from));
};

export class Supervisor {
  #o;
  #dirs;
  #marks;
  #store = null;
  #loop = null;

  /**
   * All inputs are trusted and set by the operator.
   *   dirs         { team, memory, generations, checkpoints }: four private directories, none inside another
   *   repo, approvedBranches   the local clone, and full ref names such as refs/remotes/origin/main
   *   team         { roster, reviewOf, isApproved }
   *   memory       what MemoryFile takes, without `checkpoint`
   *   generations  what GenerationStore takes, without `checkpoint`
   *   killSwitch   () => true while engaged
   *   teamLimits   the owner's limits for a whole team (team-gate.mjs). Without them no session starts
   *   authority    a CheckpointAuthority, which keeps the marks under another account. Without it they are files in
   *                `checkpoints`, and a restore of that directory together with a store is not noticed.
   */
  constructor(options) {
    const { dirs, repo, approvedBranches, memory, generations, killSwitch, authority = null } = options;
    this.#dirs = Object.fromEntries(['team', 'memory', 'generations', 'checkpoints'].map((name) => [name, privateDirectory(dirs?.[name] ?? '', `private-directory: ${name}`)]));
    const all = [...Object.values(this.#dirs), realpathSync(repo)];
    // Together in one place, one restore would put a store and its checkpoint back and nothing would be noticed.
    requireThat(all.every((a, i) => all.every((b, j) => i === j || !contains(a, b))), 'directories-overlap');
    requireThat(typeof killSwitch === 'function', 'kill-switch');
    requireThat(memory.repository === generations.repository, 'repository');
    onApprovedBranch(repo, null, approvedBranches);
    this.#o = options;
    requireThat(authority === null || authority instanceof CheckpointAuthority, 'authority');
    const file = (name) => join(this.#dirs.checkpoints, `${name}.json`);
    const mark = (name) => (authority ? authority.checkpoint(name, this.#dirs.checkpoints) : name === 'memory' ? file(name) : new FileCheckpoint(file(name)));
    this.#marks = { team: mark('team'), memory: mark('memory'), generations: mark('generations') };
    // Marks left in files were made without the authority. Starting its count beside them would accept any store as new.
    if (authority) requireThat(['team', 'memory', 'generations'].every((name) => !existsSync(file(name))), 'checkpoints-not-moved');
    else requireThat(['team', 'memory', 'generations'].every((name) => !existsSync(join(this.#dirs.checkpoints, `${name}.seen.json`))), 'authority-required');
  }

  /** The team and memory files are opened again on every use, so a restart is nothing special. */
  get team() { return new TeamStore(this.#dirs.team, { ...this.#o.team, checkpoint: this.#marks.team }); }
  get memory() { return new MemoryFile(this.#dirs.memory, { ...this.#o.memory, checkpoint: this.#marks.memory }); }
  /** One instance: it remembers the newest epoch and time it has seen. */
  get store() { return this.#store ??= new GenerationStore(this.#dirs.generations, { ...this.#o.generations, checkpoint: this.#marks.generations }); }
  get loop() { return this.#loop ??= new LearningLoop({ memory: this.memory, store: this.store }); }

  /** Once, for new directories. */
  create() {
    this.team.create();
    this.memory.create();
  }

  /**
   * Admit a verified repair to memory, if the failure it fixes was consistent before it. A failure that comes and
   * goes can pass once without any fix. `report` is classifyRuns() over runs of the commit before the repair.
   */
  learn(qualification, admissionId, report) {
    let support;
    try {
      support = repairSupport(qualification?.record, report);
    } catch {
      return { ok: false, code: 'invalid-support' };
    }
    if (support.support !== 'supported') return { ok: false, code: `unsupported-repair: ${support.reason}` };
    return this.memory.admit(qualification, admissionId);
  }

  /** What a session may read for one purpose, checked again on every call. */
  knowledge(purpose, commit) {
    requireThat(KNOWLEDGE_PURPOSES.includes(purpose), 'purpose-denied');
    return () => {
      const installed = this.store.read(purpose, commit);
      // Repairs come from memory, so they are readable only while memory still holds exactly them.
      return installed?.evidence.some(({ schema }) => schema === REPAIR) ? this.loop.read(purpose, commit) : installed;
    };
  }

  /**
   * One claimed subtask, as runSubtask(). `purpose` is what its approved knowledge is for. `session` holds the
   * model, registry, adapter, commands and limits; it cannot replace the kill switch or the knowledge.
   */
  async run({ key, plan, roles, evaluations, policy, subtaskId, agentId, now, ttlMs, purpose = 'retrieval', session }) {
    const refused = (reason) => ({ status: 'not-started', reason, record: null, transcript: [] });
    if (!onApprovedBranch(this.#o.repo, plan?.baseSha, this.#o.approvedBranches)) return refused('commit-not-approved');
    const knowledge = this.knowledge(purpose, plan.baseSha);
    const teamLimits = this.#o.teamLimits;
    const opened = openTeam({ plan, roles, evaluations, policy, limits: teamLimits });
    if (!opened.ok) return refused(`team: ${opened.problems.map(({ code }) => code).join(', ')}`);
    const asked = { ...DEFAULTS, ...session?.limits };
    const limits = { ...asked, wallMs: Math.min(asked.wallMs, ttlMs) }; // as runSubtask() cuts it
    const startedAt = performance.now(); // a clock that is set during the session must not change what it costs
    const place = this.team.startSession(key, { limits: teamLimits, next: { subtaskId, agentId, limits }, nowMs: now(), ttlMs });
    if (!place.ok) return refused(`team: ${place.problems.map(({ code }) => code).join(', ')}`);
    let usage = null; // whatever goes wrong below, the session is charged in full
    try {
      const out = await runSubtask({
        team: this.team, key, plan, roles, evaluations, policy, subtaskId, agentId, now, ttlMs, repo: this.#o.repo,
        session: { ...session, limits, knowledge, killSwitch: this.#o.killSwitch },
      });
      usage = out.status === 'not-started' ? { outputTokens: 0, toolCalls: 0, wallMs: 0 }
        : out.record ? { outputTokens: out.record.usage.outputTokens, toolCalls: out.record.usage.toolCalls, wallMs: Math.round(performance.now() - startedAt) } : null;
      return out;
    } finally {
      try {
        this.team.endSession(key, place.session, usage);
      } catch (error) {
        // Another supervisor holds the lock. The finished work matters more: this session is charged in full when its time is up.
        if (error.code !== 'store-busy') throw error;
      }
    }
  }
}
