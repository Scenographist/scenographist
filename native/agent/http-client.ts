/**
 * Outbound HTTPS adapter for the ControlPlane interface (#388).
 *
 * It speaks the fleet/v1 routes of worker/routes/fleet.ts, which exist only in
 * the test environment, and holds the transport policy:
 *  - https: only, and every request and redirect stays on the configured origin;
 *  - redirects are followed manually and refused when they leave that origin;
 *  - the credential is sent only as a bearer header to that origin, never in a URL;
 *  - the agent never opens a listening socket.
 */
import { deviceNameKind } from '../../shared/device-class';
import { createReceiptKey, signReceipt } from './receipt';
import { ProtocolError, type Assignment, type ArtifactRef, type Capabilities, type ControlPlane, type EnrollmentRequest, type FinalResult, type NodeIdentity, type ProgressEvent } from './protocol';
import { fleetAssignmentSchema, fleetRecipeDigest, sha256Hex, type FleetDeviceClass, type FleetSlot, type FleetAttemptLog } from '../../shared/fleet';

type Fetch = (input: string, init: RequestInit) => Promise<Response>;
const MAX_REDIRECTS = 3;
const API = '/api/fleet/v1';
const HEARTBEAT_MS = 15_000;

/** What a slot is, from the node's own probes. A named GPU is still only a report, not a measurement. */
export function deviceClassOf(gpuIndex: number | null, { gpus, backend }: Pick<Capabilities, 'gpus' | 'backend'>): FleetDeviceClass {
  const gpu = gpuIndex !== null && gpus.state === 'available' ? gpus.value[gpuIndex] : null;
  if (!gpu) return 'cpu';
  const names = [gpu.model, ...(backend?.state === 'available' ? [backend.value.name, backend.value.device] : [])];
  if (deviceNameKind(...names) === 'software' || names.some(name => /simulated|synthetic|fake/i.test(name))) return 'gpu-simulated';
  // Behind a virtual adapter the real device is unknown, so the slot takes CPU work only.
  return deviceNameKind(...names) === 'virtual' ? 'cpu' : 'gpu';
}

export class HttpControlPlane implements ControlPlane {
  private readonly origin: string;
  constructor(serviceUrl: string, private readonly fetchImpl: Fetch = fetch) {
    const url = new URL(serviceUrl);
    if (url.protocol !== 'https:') throw new ProtocolError('boundary', 'Control plane must be reached over https');
    this.origin = url.origin;
  }

  /** Resolve a path or absolute URL and refuse anything outside the service boundary. */
  inside(target: string): string {
    const url = new URL(target, this.origin);
    if (url.origin !== this.origin) throw new ProtocolError('boundary', `Refused ${url.origin}: outside the configured service boundary`);
    if (url.username || url.password) throw new ProtocolError('boundary', 'Refused a URL with embedded credentials');
    return url.toString();
  }

  private async request(target: string, init: RequestInit, credential?: string): Promise<Response> {
    let url = this.inside(target);
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const headers = new Headers(init.headers);
      if (credential) headers.set('authorization', `Bearer ${credential}`);
      let response: Response;
      try { response = await this.fetchImpl(url, { ...init, headers, redirect: 'manual' }); }
      catch (e) {
        if ((e as Error).name === 'AbortError') throw e;
        throw new ProtocolError('transient', `Network error: ${(e as Error).message}`);
      }
      if (response.status >= 300 && response.status < 400 && response.headers.has('location')) {
        url = this.inside(response.headers.get('location')!); // throws before the credential can follow
        continue;
      }
      if (response.status === 401) {
        const code = ((await response.json().catch(() => ({}))) as { error?: string }).error;
        throw new ProtocolError(code === 'expired' ? 'expired' : code === 'reused' ? 'reused' : 'revoked', `Control plane refused the identity (${code ?? 401})`);
      }
      if (response.status === 409) throw new ProtocolError('not-current', 'Attempt is no longer current');
      if (response.status === 410) throw new ProtocolError('lease-lost', 'Lease expired');
      if (response.status >= 500 || response.status === 429) throw new ProtocolError('transient', `Control plane unavailable (${response.status})`);
      if (!response.ok) throw new ProtocolError('rejected', `Control plane rejected the request (${response.status})`);
      return response;
    }
    throw new ProtocolError('boundary', 'Too many redirects');
  }
  private json = (body: unknown): RequestInit => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

  /** One entry per GPU: the registry refuses a device offered twice, and leases one job to a node. */
  private async slots(capabilities: Capabilities): Promise<FleetSlot[]> {
    if (capabilities.runtimeDigest.state !== 'available' || !capabilities.recipes.length) return [];
    const runtime = capabilities.runtimeDigest.value.replace(/^sha256:/, '');
    const recipeDigests = await Promise.all(capabilities.recipes.map(recipe => fleetRecipeDigest(recipe, runtime)));
    const devices = new Map<string, FleetSlot>();
    for (const slot of capabilities.slots) {
      const deviceId = slot.gpuIndex === null ? 'cpu' : `gpu-${slot.gpuIndex}`;
      if (!devices.has(deviceId)) devices.set(deviceId, {
        id: `slot-${slot.slot}`, deviceId, deviceClass: deviceClassOf(slot.gpuIndex, capabilities), vramBytes: slot.memory.state === 'available' ? slot.memory.value.bytes : 0,
        runtimeDigests: [runtime], recipeDigests,
      });
    }
    return Array.from(devices.values());
  }
  private lastBeat = 0;
  private heartbeat: { agentBuild: string; slots: FleetSlot[] } | null = null;
  private async beat(identity: NodeIdentity) {
    // Clock based, so the sequence still advances after a restart.
    this.lastBeat = Math.max(this.lastBeat + 1, Date.now());
    try { await this.request(`${API}/heartbeat`, this.json({ sequence: this.lastBeat, ...this.heartbeat }), identity.credential); }
    // The service already has this heartbeat: the same message arrived twice. A revoked node gets a 401 instead.
    catch (e) { if (!(e instanceof ProtocolError && e.code === 'not-current')) throw e; }
  }
  /** Attempts this process already holds: the service repeats a live lease on every claim. */
  private readonly held = new Set<string>();

  private identityOf(reply: NodeIdentity, expected: Pick<NodeIdentity, 'environment' | 'pool'> & { nodeId?: string }, what: string) {
    if (reply.environment !== expected.environment || reply.pool !== expected.pool || (expected.nodeId && reply.nodeId !== expected.nodeId))
      throw new ProtocolError('rejected', what);
    return reply;
  }
  async enroll(request: EnrollmentRequest) {
    const { code, environment, pool, agentVersion, capabilities } = request;
    if (capabilities.runtimeDigest.state !== 'available') throw new ProtocolError('rejected', 'Cannot enrol: the installed bundle has no digest');
    const receiptKey = createReceiptKey();
    const name = capabilities.host?.displayName ?? 'scenographist-node';
    const response = await this.request(`${API}/enroll`, this.json({ code, environment, pool, name, agentBuild: agentVersion,
      runtimeSha256: capabilities.runtimeDigest.value.replace(/^sha256:/, ''), receiptKey: receiptKey.publicKey }));
    return { ...this.identityOf(await response.json() as NodeIdentity, request, 'Enrollment returned an identity for another environment or pool'), receiptKey };
  }
  async rotate(identity: NodeIdentity, next: string) {
    const response = await this.request(`${API}/rotate`, this.json({ credentialDigest: await sha256Hex(next) }), identity.credential);
    const reply = this.identityOf(await response.json() as NodeIdentity, identity, 'Rotation returned an identity for another node, environment or pool');
    return { ...reply, credential: next, ...(identity.receiptKey ? { receiptKey: identity.receiptKey } : {}) };
  }
  async claim(identity: NodeIdentity, capabilities: Capabilities): Promise<Assignment | null> {
    this.heartbeat = { agentBuild: capabilities.agentVersion, slots: await this.slots(capabilities) };
    await this.beat(identity);
    const response = await this.request(`${API}/claim`, { method: 'POST' }, identity.credential);
    if (response.status === 204) return null;
    const lease = await response.json() as { jobId: string; attemptId: string; leaseExpiresAt: string; manifestSha256: string };
    if (this.held.has(lease.attemptId)) return null;
    const text = await (await this.request(this.attempt(lease), { method: 'GET' }, identity.credential)).text();
    if (await sha256Hex(text) !== lease.manifestSha256) throw new ProtocolError('rejected', 'Assignment does not match the leased digest');
    const { device, recipe, params, inputs, outputs, limits } = fleetAssignmentSchema.parse(JSON.parse(text));
    this.held.add(lease.attemptId);
    return {
      jobId: lease.jobId, attemptId: lease.attemptId, leaseExpiresAt: lease.leaseExpiresAt, device, recipe, params, outputs, limits,
      binding: { assignmentSha256: lease.manifestSha256, runtimeSha256: capabilities.runtimeDigest.state === 'available' ? capabilities.runtimeDigest.value.replace(/^sha256:/, '') : '' },
      inputs: inputs.map(({ name, bytes, sha256 }) => ({ name, bytes, sha256, url: `${this.attempt(lease)}/inputs/${name}` })),
    };
  }
  private attempt = (a: { jobId: string; attemptId: string }) => `${API}/attempts/${encodeURIComponent(a.jobId)}/${encodeURIComponent(a.attemptId)}`;
  async renew(identity: NodeIdentity, jobId: string, attemptId: string) {
    if (this.heartbeat && Date.now() - this.lastBeat > HEARTBEAT_MS) await this.beat(identity);
    return await (await this.request(`${API}/renew`, this.json({ jobId, attemptId }), identity.credential)).json() as { leaseExpiresAt: string };
  }
  async attemptStatus(identity: NodeIdentity, jobId: string, attemptId: string) {
    try { await this.request(this.attempt({ jobId, attemptId }), { method: 'GET' }, identity.credential); }
    catch (e) { if (e instanceof ProtocolError && e.code === 'not-current') return 'superseded' as const; throw e; }
    this.held.add(attemptId);
    return 'current' as const;
  }
  async progress(identity: NodeIdentity, { jobId, attemptId, sequence, checkpoint }: ProgressEvent) {
    await this.request(`${this.attempt({ jobId, attemptId })}/progress`, this.json({ sequence, checkpoint }), identity.credential);
  }
  async download(identity: NodeIdentity, ref: ArtifactRef, signal: AbortSignal) {
    const response = await this.request(ref.url, { method: 'GET', signal }, identity.credential);
    if (!response.body) throw new ProtocolError('rejected', `Input ${ref.name} has no body`);
    return response.body as unknown as AsyncIterable<Uint8Array>;
  }
  async upload(identity: NodeIdentity, assignment: Assignment, name: string, bytes: Uint8Array) {
    await this.request(`${this.attempt(assignment)}/outputs/${encodeURIComponent(name)}`, {
      method: 'PUT', headers: { 'content-type': 'application/octet-stream', 'x-content-sha256': await sha256Hex(bytes) }, body: Uint8Array.from(bytes),
    }, identity.credential);
  }
  async attemptLog(identity: NodeIdentity, attempt: Pick<Assignment, 'jobId' | 'attemptId'>, log: FleetAttemptLog) {
    await this.request(`${this.attempt(attempt)}/log`, this.json(log), identity.credential);
  }
  /** The reason stays in the node's own log: it can quote recipe output. */
  async complete(identity: NodeIdentity, { jobId, attemptId, status, outputs, failure, binding }: FinalResult) {
    const result = { status, outputs, ...(failure ? { failure } : {}) };
    const signature = binding && identity.receiptKey
      ? signReceipt({ schema: 'scenographist.fleet-receipt/v1', nodeId: identity.nodeId, jobId, attemptId, ...binding, result }, identity.receiptKey) : undefined;
    await this.request(`${this.attempt({ jobId, attemptId })}/result`, this.json({ ...result, ...(signature ? { signature } : {}) }), identity.credential);
  }
}
