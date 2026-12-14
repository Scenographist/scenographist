/**
 * In-memory stand-in for S06's F1/F2 control plane, for agent tests only.
 * It enforces the behaviour the work orders describe (single-use expiring
 * codes scoped to one environment and pool, revocation, rotation, leases,
 * current-attempt checks, one accepted result) so the agent's side can be
 * tested. It is not a reference implementation of F1/F2.
 */
import { createHash, randomUUID } from 'node:crypto';
import { ProtocolError, type ArtifactRef, type Assignment, type Capabilities, type ControlPlane, type EnrollmentRequest, type FinalResult, type NodeIdentity, type ProgressEvent } from '../protocol';

export const sha256 = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');

interface Code { environment: string; pool: string; expiresAt: number; used: boolean }
interface Job { assignment: Omit<Assignment, 'attemptId' | 'leaseExpiresAt'>; attempt: number; attemptId: string | null; owner: string | null; leaseUntil: number; state: 'queued' | 'leased' | 'done' | 'cancelled'; final: FinalResult | null }

export class MockControlPlane implements ControlPlane {
  now = () => Date.now();
  leaseMs = 2000;
  codes = new Map<string, Code>();
  nodes = new Map<string, { environment: string; pool: string; credential: string; revoked: boolean; capabilities: Capabilities }>();
  /** When set, a cloud-ephemeral node whose image revision is not listed is refused at enrollment (#415). */
  acceptedImageRevisions: Set<string> | null = null;
  jobs = new Map<string, Job>();
  blobs = new Map<string, Uint8Array>();
  uploads: { jobId: string; attemptId: string; name: string; bytes: number }[] = [];
  progressLog: ProgressEvent[] = [];
  finals: FinalResult[] = [];
  rejectedFinals: FinalResult[] = [];
  calls: { op: string; credential?: string; body?: unknown }[] = [];
  /** Optional hook to slow or fail downloads. */
  chunkDelayMs = 0;
  /** Injected faults: the next N downloads reset after this many bytes; the next N completions apply but lose their reply; the next N uploads fail first. */
  faults = { downloadResets: 0, resetAtByte: 2048, lostCompleteReplies: 0, uploadFailures: 0 };
  /** Identical repeats of an already accepted final (a retry after a lost reply): acknowledged, never recorded twice. */
  duplicateFinals = 0;

  issueCode(environment: string, pool: string, ttlMs = 60_000) {
    const code = `code-${randomUUID()}`;
    this.codes.set(code, { environment, pool, expiresAt: this.now() + ttlMs, used: false });
    return code;
  }
  addBlob(name: string, bytes: Uint8Array): ArtifactRef {
    const url = `/blobs/${encodeURIComponent(name)}-${randomUUID()}`;
    this.blobs.set(url, bytes);
    return { name, url, bytes: bytes.length, sha256: sha256(bytes) };
  }
  enqueue(assignment: Job['assignment']) { this.jobs.set(assignment.jobId, { assignment, attempt: 0, attemptId: null, owner: null, leaseUntil: 0, state: 'queued', final: null }); }
  revoke(nodeId: string) { this.nodes.get(nodeId)!.revoked = true; }
  cancel(jobId: string) { this.jobs.get(jobId)!.state = 'cancelled'; }
  /** Simulates the scheduler reclaiming an expired lease and handing the job to a new attempt. */
  reclaim(jobId: string) { const job = this.jobs.get(jobId)!; job.state = 'queued'; job.owner = null; job.attemptId = null; }

  private auth(identity: NodeIdentity, op: string, body?: unknown) {
    this.calls.push({ op, credential: identity.credential, body });
    const node = this.nodes.get(identity.nodeId);
    if (!node || node.credential !== identity.credential) throw new ProtocolError('revoked', 'Unknown or replaced credential');
    if (node.revoked) throw new ProtocolError('revoked', 'Identity revoked');
    if (node.environment !== identity.environment || node.pool !== identity.pool) throw new ProtocolError('revoked', 'Identity used outside its environment or pool');
    return node;
  }
  private current(identity: NodeIdentity, jobId: string, attemptId: string) {
    const job = this.jobs.get(jobId);
    if (!job || job.state === 'cancelled') throw new ProtocolError('not-current', 'Job cancelled');
    if (job.attemptId !== attemptId || job.owner !== identity.nodeId) throw new ProtocolError('not-current', 'Attempt superseded');
    if (job.leaseUntil < this.now()) throw new ProtocolError('lease-lost', 'Lease expired');
    return job;
  }

  async enroll(request: EnrollmentRequest): Promise<NodeIdentity> {
    this.calls.push({ op: 'enroll', body: { ...request, code: '[code]' } });
    const code = this.codes.get(request.code);
    if (!code) throw new ProtocolError('rejected', 'Unknown code');
    if (code.used) throw new ProtocolError('reused', 'Enrollment code already used');
    if (code.expiresAt <= this.now()) throw new ProtocolError('expired', 'Enrollment code expired');
    if (code.environment !== request.environment || code.pool !== request.pool) throw new ProtocolError('rejected', 'Code is scoped to another environment or pool');
    const image = request.capabilities.host?.image.revision;
    if (image !== undefined && this.acceptedImageRevisions && !this.acceptedImageRevisions.has(image)) throw new ProtocolError('rejected', `Image revision ${image} is not supported`);
    code.used = true;
    const nodeId = `node-${randomUUID()}`, credential = `cred-${randomUUID()}`;
    this.nodes.set(nodeId, { environment: code.environment, pool: code.pool, credential, revoked: false, capabilities: request.capabilities });
    return { nodeId, environment: code.environment, pool: code.pool, credential, credentialExpiresAt: new Date(this.now() + 86_400_000).toISOString() };
  }
  async rotate(identity: NodeIdentity): Promise<NodeIdentity> {
    const node = this.auth(identity, 'rotate');
    node.credential = `cred-${randomUUID()}`;
    return { ...identity, credential: node.credential, credentialExpiresAt: new Date(this.now() + 86_400_000).toISOString() };
  }
  async claim(identity: NodeIdentity, capabilities: Capabilities): Promise<Assignment | null> {
    this.auth(identity, 'claim', { recipes: capabilities.recipes });
    for (const job of Array.from(this.jobs.values())) {
      if (job.state === 'leased' && job.leaseUntil < this.now()) this.reclaim(job.assignment.jobId);
      if (job.state !== 'queued') continue;
      if (!capabilities.recipes.some(r => r.id === job.assignment.recipe.id && r.version === job.assignment.recipe.version)) continue;
      job.attempt += 1; job.attemptId = `${job.assignment.jobId}-a${job.attempt}`; job.owner = identity.nodeId; job.state = 'leased'; job.leaseUntil = this.now() + this.leaseMs;
      return { ...job.assignment, attemptId: job.attemptId, leaseExpiresAt: new Date(job.leaseUntil).toISOString() };
    }
    return null;
  }
  async renew(identity: NodeIdentity, jobId: string, attemptId: string) {
    this.auth(identity, 'renew');
    const job = this.current(identity, jobId, attemptId);
    job.leaseUntil = this.now() + this.leaseMs;
    return { leaseExpiresAt: new Date(job.leaseUntil).toISOString() };
  }
  async attemptStatus(identity: NodeIdentity, jobId: string, attemptId: string) {
    this.auth(identity, 'attempt');
    const job = this.jobs.get(jobId);
    if (!job || job.state === 'cancelled') return 'cancelled' as const;
    return job.attemptId === attemptId && job.owner === identity.nodeId && job.state === 'leased' && job.leaseUntil >= this.now() ? 'current' as const : 'superseded' as const;
  }
  async progress(identity: NodeIdentity, event: ProgressEvent) {
    this.auth(identity, 'progress', event);
    this.current(identity, event.jobId, event.attemptId);
    const last = this.progressLog.filter(p => p.attemptId === event.attemptId).at(-1);
    if (last && event.sequence <= last.sequence) throw new ProtocolError('rejected', `Out-of-order progress ${event.sequence} after ${last.sequence}`);
    this.progressLog.push(event);
  }
  async download(identity: NodeIdentity, ref: ArtifactRef, signal: AbortSignal) {
    this.auth(identity, 'download');
    const bytes = this.blobs.get(ref.url);
    if (!bytes) throw new ProtocolError('rejected', 'No such blob');
    const delay = this.chunkDelayMs, faults = this.faults, reset = faults.downloadResets > 0;
    if (reset) faults.downloadResets -= 1;
    return (async function* () {
      for (let i = 0; i < bytes.length; i += 1024) {
        if (signal.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
        if (reset && i >= faults.resetAtByte) throw new ProtocolError('transient', 'Connection reset during download');
        if (delay) await new Promise(r => setTimeout(r, delay));
        yield bytes.subarray(i, i + 1024);
      }
    })();
  }
  async upload(identity: NodeIdentity, a: Assignment, name: string, bytes: Uint8Array) {
    this.auth(identity, 'upload');
    this.current(identity, a.jobId, a.attemptId);
    if (!a.outputs.some(o => o.name === name)) throw new ProtocolError('rejected', `Output ${name} is not in the contract`);
    if (this.faults.uploadFailures > 0) { this.faults.uploadFailures -= 1; throw new ProtocolError('transient', 'Upload interrupted'); }
    // Attempt-scoped and idempotent: a retried part replaces the earlier bytes, it does not add a second artifact.
    this.uploads = this.uploads.filter(u => !(u.attemptId === a.attemptId && u.name === name));
    this.uploads.push({ jobId: a.jobId, attemptId: a.attemptId, name, bytes: bytes.length });
  }
  async complete(identity: NodeIdentity, result: FinalResult) {
    this.auth(identity, 'complete', result);
    const job = this.jobs.get(result.jobId);
    if (job?.final && JSON.stringify(job.final) === JSON.stringify(result)) { this.duplicateFinals += 1; return; }
    try {
      if (!job || job.final) throw new ProtocolError('not-current', 'A final result was already accepted');
      this.current(identity, result.jobId, result.attemptId);
    } catch (e) { this.rejectedFinals.push(result); throw e; }
    job.final = result; job.state = 'done';
    this.finals.push(result);
    if (this.faults.lostCompleteReplies > 0) { this.faults.lostCompleteReplies -= 1; throw new ProtocolError('transient', 'Reply lost after the final was accepted'); }
  }
}
