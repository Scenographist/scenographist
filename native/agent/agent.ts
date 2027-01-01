/**
 * The outbound agent loop (#388): enroll or load an identity, recover any
 * attempt interrupted by a restart, then pull compatible work with back-off.
 * It never listens on a port; every exchange is a request it initiates.
 */
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { probeCapabilities, type Probes, defaultProbes } from './capabilities';
import { AGENT_VERSION, claimableMs, type AgentConfig } from './config';
import { attemptDir, bindingOf, removeAttempt, runAttempt, sendFinal } from './execute';
import { probeIsolation } from './isolation';
import { needsEnforcedLimits, probeLimits } from './limits';
import type { Logger } from './log';
import { ProtocolError, type Assignment, type Capabilities, type ControlPlane, type FinalResult, type NodeIdentity } from './protocol';
import { RECIPES, type RecipeEntry } from './recipes';
import { readIdentity, readState, writeIdentity, writeState, type ActiveAttempt, type RestartState } from './state';

export interface AgentOptions {
  config: AgentConfig;
  control: ControlPlane;
  log: Logger;
  probes?: Probes;
  registry?: readonly RecipeEntry[];
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  random?: () => number;
  renewEveryMs?: number;
  /** Base delay for retrying transient transfer and completion failures. */
  retryMs?: number;
  /** Clock for host-lifetime decisions (tests inject a fake one). */
  now?: () => number;
  /**
   * Readiness gate run on the probed capabilities before enrollment and before
   * claiming (#415: image, driver and backend self-check). Not ready: the agent
   * neither enrolls nor claims.
   */
  readiness?: (capabilities: Capabilities) => { ready: true } | { ready: false; reasons: string[] };
}

export const abortableSleep = (ms: number, signal: AbortSignal) => new Promise<void>(resolve => {
  if (signal.aborted) return resolve();
  const timer = setTimeout(resolve, ms);
  signal.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
});

/** Exponential back-off with full jitter, capped. */
export function nextDelay(previous: number, initial: number, max: number, random = Math.random) {
  const ceiling = Math.min(max, previous ? previous * 2 : initial);
  return Math.max(initial, Math.floor(ceiling * (0.5 + random() / 2)));
}

export class Agent {
  identity: NodeIdentity | null = null;
  capabilities: Capabilities | null = null;
  stopped: string | null = null;
  readonly results: FinalResult[] = [];
  readonly delays: number[] = [];
  private state: RestartState = { version: 1, nodeId: null, active: [] };
  private readonly running = new Map<string, AbortController>();
  private readonly stop = new AbortController();
  constructor(private readonly o: AgentOptions) {}

  secrets = () => (this.identity ? [this.identity.credential, ...(this.identity.nextCredential ? [this.identity.nextCredential] : []), ...(this.identity.receiptKey ? [this.identity.receiptKey.privateKey] : [])] : []);
  private now = () => (this.o.now ?? Date.now)();

  async start(enrollmentCode?: string) {
    const { config, control } = this.o;
    this.capabilities = await probeCapabilities(config, this.o.probes ?? defaultProbes, (this.o.registry ?? RECIPES).filter(r => config.recipeCgroup || !needsEnforcedLimits(r)));
    const { runtimeDigest } = this.capabilities;
    if (runtimeDigest.state !== 'available') throw new ProtocolError('rejected', `Not starting: ${runtimeDigest.reason}`);
    if (claimableMs(config, this.now()) <= 0) throw new ProtocolError('rejected', 'Host lifetime has ended: not enrolling or claiming');
    const ready = this.o.readiness?.(this.capabilities);
    if (ready && !ready.ready) {
      this.o.log('error', 'node not ready; not enrolling or claiming', { reasons: ready.reasons });
      throw new ProtocolError('rejected', `Node not ready: ${ready.reasons.join('; ')}`);
    }
    if (config.recipeIsolation === 'required') {
      const { isolated, failures } = await probeIsolation(config);
      if (!isolated) {
        this.o.log('error', 'recipes cannot be isolated; not enrolling or claiming', { failures });
        throw new ProtocolError('rejected', `Recipe isolation failed: ${failures.join('; ')}`);
      }
    }
    if (config.recipeCgroup) {
      const failures = await probeLimits(config);
      if (failures.length) {
        this.o.log('error', 'recipe limits are not enforced; not enrolling or claiming', { failures });
        throw new ProtocolError('rejected', `Recipe limits failed: ${failures.join('; ')}`);
      }
    }
    this.identity = await readIdentity(config.identityFile);
    if (this.identity && (this.identity.environment !== config.environment || this.identity.pool !== config.pool)) {
      // An identity is bound to one environment and pool; a config change never reuses it.
      this.o.log('error', 'stored identity belongs to another environment or pool; refusing to use it', { nodeId: this.identity.nodeId });
      this.identity = null;
      throw new ProtocolError('rejected', 'Stored identity does not match the configured environment and pool');
    }
    if (!this.identity) {
      if (!enrollmentCode) throw new ProtocolError('rejected', 'Not enrolled: an enrollment code is required');
      const identity = await control.enroll({ code: enrollmentCode, environment: config.environment, pool: config.pool, agentVersion: AGENT_VERSION, capabilities: this.capabilities });
      if (identity.environment !== config.environment || identity.pool !== config.pool) throw new ProtocolError('rejected', 'Enrollment returned an identity for another environment or pool');
      await this.keep(identity);
    } else if (this.identity.nextCredential) await this.rotate(); // An earlier renewal had no answer.
    const { nodeId } = this.identity!;
    this.state = await readState(config.stateFile);
    this.state.nodeId = nodeId;
    this.o.log('info', 'agent started', { version: AGENT_VERSION, nodeId, environment: config.environment, pool: config.pool, mode: config.mode });
    await this.recover();
  }

  private async keep(identity: NodeIdentity) {
    const { nextCredential: _used, renewAfter: _old, ...kept } = identity, middle = (this.now() + Date.parse(identity.credentialExpiresAt)) / 2;
    this.identity = { ...kept, ...(Number.isFinite(middle) ? { renewAfter: new Date(middle).toISOString() } : {}) };
    await writeIdentity(this.o.config.identityFile, this.identity);
  }
  async rotate() {
    const current = this.identity!, next = current.nextCredential ?? randomBytes(32).toString('base64url');
    // On disk first: once the service has it, the old credential no longer works.
    this.identity = { ...current, nextCredential: next };
    await writeIdentity(this.o.config.identityFile, this.identity);
    let renewed: NodeIdentity;
    try { renewed = await this.o.control.rotate(current, next); }
    catch (e) {
      if (!(e instanceof ProtocolError && e.code === 'revoked' && current.nextCredential)) throw e;
      // The earlier request may have arrived and only its reply been lost.
      renewed = await this.o.control.rotate({ ...current, credential: next }, next);
    }
    if (renewed.nodeId !== current.nodeId || renewed.environment !== this.o.config.environment || renewed.pool !== this.o.config.pool)
      throw new ProtocolError('rejected', 'Rotation returned an identity outside this node, environment or pool');
    await this.keep(renewed);
    this.o.log('info', 'credential renewed', { nodeId: renewed.nodeId });
  }
  /** Only between attempts: a renewal ends the credential a running attempt is using. */
  private renewalDue() {
    const { nextCredential, renewAfter } = this.identity!;
    return this.running.size === 0 && (!!nextCredential || (!!renewAfter && this.now() >= Date.parse(renewAfter)));
  }

  /** After a restart, resume an attempt only if the control plane confirms it is still ours. */
  private async recover() {
    // A finished attempt can look superseded after the server accepted its final.
    // Replay the saved body to distinguish that duplicate from an expired lease.
    for (const active of [...this.state.active]) {
      if (!active.final) continue;
      await this.clear(active);
      try { await this.resendFinal(active.final); }
      catch (e) { if (e instanceof ProtocolError && e.code === 'revoked') { this.halt('identity revoked'); return; } throw e; }
    }
    for (const active of [...this.state.active]) {
      let status: 'current' | 'superseded' | 'cancelled';
      try { status = await this.o.control.attemptStatus(this.identity!, active.jobId, active.attemptId); }
      catch (e) { if (e instanceof ProtocolError && e.code === 'revoked') { this.halt('identity revoked'); return; } throw e; }
      this.o.log('info', 'recovering interrupted attempt', { jobId: active.jobId, attemptId: active.attemptId, status, phase: active.phase });
      // Partial scratch from the interrupted run is never trusted: it is removed either way.
      await this.clear(active);
      await this.forget(active.attemptId);
      if (status === 'current') this.recovered.push(this.runOne(active.assignment, active.sequence));
    }
  }
  /** Files that cannot be removed must not keep the agent from starting. */
  private async clear(active: ActiveAttempt) {
    await removeAttempt(attemptDir(this.o.config.scratchRoot, active)).catch(e => this.o.log('error', 'attempt files left behind', { jobId: active.jobId, error: (e as NodeJS.ErrnoException).code ?? 'unknown' }));
  }
  /** Results the service has not answered yet, from attempts that are no longer running. */
  private async resendWaiting() {
    for (const active of [...this.state.active]) if (active.final && !this.running.has(active.jobId)) await this.resendFinal(active.final);
  }
  /** Outputs were uploaded already: resend the same completion (idempotent), do not render again. */
  private async resendFinal(final: FinalResult) {
    this.o.log('info', 'resending final result', { jobId: final.jobId, attemptId: final.attemptId });
    const result = await sendFinal(final, { control: this.o.control, identity: () => this.identity!, log: this.o.log, retryMs: this.o.retryMs });
    await this.forget(final.attemptId);
    if (result) this.results.push(result);
  }
  /** Attempts resumed at start-up after the control plane confirmed they are still ours. */
  readonly recovered: Promise<FinalResult | null>[] = [];

  private halt(reason: string) {
    this.stopped = reason;
    this.o.log('error', 'agent stopped claiming', { reason });
    this.stop.abort();
    for (const c of Array.from(this.running.values())) c.abort();
  }
  private async forget(attemptId: string) {
    this.state.active = this.state.active.filter(a => a.attemptId !== attemptId);
    await this.persist();
  }
  /** Serialised: the last write always reflects every slot's latest checkpoint. */
  private writes: Promise<void> = Promise.resolve();
  private persist() {
    this.writes = this.writes.catch(() => {}).then(() => writeState(this.o.config.stateFile, this.state));
    return this.writes;
  }

  /** Stop claiming but let running attempts finish (host draining before its provider-side expiry). */
  private drain(reason: string) {
    this.stopped = reason;
    this.o.log('warn', 'agent draining', { reason });
    this.stop.abort();
  }

  cancel(jobId: string) { this.running.get(jobId)?.abort(); }
  shutdown() { this.stop.abort(); for (const c of Array.from(this.running.values())) c.abort(); }

  async runOne(assignment: Assignment, startSequence = 0) {
    const controller = new AbortController();
    this.running.set(assignment.jobId, controller);
    const active: ActiveAttempt = {
      jobId: assignment.jobId, attemptId: assignment.attemptId, sequence: startSequence, phase: 'accepted', assignment,
    };
    this.state.active.push(active);
    let finished = false;
    try {
      try { await this.persist(); }
      catch (e) {
        // Work that a restart would forget is given back at once.
        this.o.log('error', 'state cannot be saved; giving the job back', { jobId: active.jobId, reason: (e as NodeJS.ErrnoException).code ?? 'unknown' });
        active.final = { jobId: active.jobId, attemptId: active.attemptId, status: 'failed', outputs: [], failure: 'scratch', reason: 'The agent could not save its state' };
        const refused = await sendFinal(active.final, { control: this.o.control, identity: () => this.identity!, log: this.o.log, retryMs: this.o.retryMs });
        finished = true;
        if (refused) this.results.push(refused);
        return refused;
      }
      const result = await runAttempt(assignment, {
        control: this.o.control, identity: () => this.identity!, config: this.o.config, log: this.o.log, signal: controller.signal,
        registry: this.o.registry, startSequence, renewEveryMs: this.o.renewEveryMs, retryMs: this.o.retryMs,
        onFinal: async result => {
          active.final = result;
          await this.persist();
        },
        onCheckpoint: async ({ sequence, phase }) => {
          active.sequence = sequence;
          active.phase = phase;
          await this.persist();
        },
      });
      finished = true;
      if (result) this.results.push(result);
      return result;
    } finally {
      this.running.delete(assignment.jobId);
      if (finished || !active.final) await this.forget(assignment.attemptId);
      else this.o.log('warn', 'completion kept for replay on restart', { jobId: active.jobId, attemptId: active.attemptId });
    }
  }

  /** Pull loop. Resolves when stopped, revoked, or after `maxClaims` claims (tests). */
  async run(maxClaims = Infinity) {
    const { backoff } = this.o.config, sleep = this.o.sleep ?? abortableSleep, inflight = new Set<Promise<unknown>>();
    let delay = 0, claims = 0;
    while (!this.stop.signal.aborted && claims < maxClaims) {
      if (inflight.size >= this.o.config.slots) { await Promise.race(inflight); continue; }
      if (claimableMs(this.o.config, this.now()) <= 0) { this.drain('host lifetime reached its drain point'); break; }
      let assignment: Assignment | null = null;
      try {
        if (this.renewalDue()) await this.rotate();
        await this.resendWaiting();
        assignment = await this.o.control.claim(this.identity!, this.capabilities!);
        claims += 1;
      }
      catch (e) {
        if (e instanceof ProtocolError && (e.code === 'revoked' || e.code === 'expired')) { this.halt(`identity ${e.code}`); break; }
        if (e instanceof ProtocolError && e.code === 'boundary') { this.halt(e.message); break; }
        claims += 1;
        this.o.log('warn', 'no answer to a claim, renewal or result; backing off', { error: (e as Error).message });
      }
      if (!assignment) {
        delay = nextDelay(delay, backoff.initialMs, backoff.maxMs, this.o.random);
        this.delays.push(delay);
        await sleep(delay, this.stop.signal);
        continue;
      }
      delay = 0;
      const remaining = claimableMs(this.o.config, this.now());
      if (assignment.limits.wallClockMs > remaining) {
        // Would outlive the VM: refuse now so the scheduler can place it elsewhere, instead of losing it at teardown.
        const refused: FinalResult = { jobId: assignment.jobId, attemptId: assignment.attemptId, status: 'failed', outputs: [], failure: 'refused', ...bindingOf(assignment), reason: `refused: wall clock ${assignment.limits.wallClockMs} ms exceeds the host's remaining ${Math.max(0, remaining)} ms` };
        this.o.log('warn', 'assignment refused: would outlive host', { jobId: assignment.jobId, attemptId: assignment.attemptId });
        const sent = await sendFinal(refused, { control: this.o.control, identity: () => this.identity!, log: this.o.log, retryMs: this.o.retryMs });
        if (sent) this.results.push(sent);
        continue;
      }
      const task = this.runOne(assignment).catch(e => this.o.log('error', 'attempt crashed', { error: (e as Error).message }));
      inflight.add(task); task.finally(() => inflight.delete(task));
    }
    await Promise.all([...Array.from(inflight), ...this.recovered]);
  }

  scratchFor(a: Pick<Assignment, 'jobId' | 'attemptId'>) { return path.resolve(attemptDir(this.o.config.scratchRoot, a)); }
}
