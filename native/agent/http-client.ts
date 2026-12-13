/**
 * Outbound HTTPS adapter for the ControlPlane interface (#388).
 *
 * The paths and bodies are LOCAL MOCKS until S06 publishes F1/F2 (#376, #381):
 * swapping them for the published routes changes this file only. What this
 * file does own is transport policy:
 *  - https: only, and every request and redirect stays on the configured origin;
 *  - redirects are followed manually and refused when they leave that origin;
 *  - the credential is sent only as a bearer header to that origin, never in a URL;
 *  - the agent never opens a listening socket.
 */
import { ProtocolError, type Assignment, type ArtifactRef, type Capabilities, type ControlPlane, type EnrollmentRequest, type FinalResult, type NodeIdentity, type ProgressEvent } from './protocol';

type Fetch = (input: string, init: RequestInit) => Promise<Response>;
const MAX_REDIRECTS = 3;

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

  async enroll(request: EnrollmentRequest) {
    const identity = await (await this.request('/api/fleet/mock/enroll', this.json(request))).json() as NodeIdentity;
    if (identity.environment !== request.environment || identity.pool !== request.pool)
      throw new ProtocolError('rejected', 'Enrollment returned an identity for another environment or pool');
    return identity;
  }
  async rotate(identity: NodeIdentity) {
    const next = await (await this.request('/api/fleet/mock/rotate', this.json({ nodeId: identity.nodeId }), identity.credential)).json() as NodeIdentity;
    if (next.nodeId !== identity.nodeId || next.environment !== identity.environment || next.pool !== identity.pool)
      throw new ProtocolError('rejected', 'Rotation returned an identity for another node, environment or pool');
    return next;
  }
  async claim(identity: NodeIdentity, capabilities: Capabilities) {
    const response = await this.request('/api/fleet/mock/claim', this.json({ capabilities }), identity.credential);
    return response.status === 204 ? null : await response.json() as Assignment;
  }
  async renew(identity: NodeIdentity, jobId: string, attemptId: string) {
    return await (await this.request('/api/fleet/mock/renew', this.json({ jobId, attemptId }), identity.credential)).json() as { leaseExpiresAt: string };
  }
  async attemptStatus(identity: NodeIdentity, jobId: string, attemptId: string) {
    return (await (await this.request('/api/fleet/mock/attempt', this.json({ jobId, attemptId }), identity.credential)).json() as { status: 'current' | 'superseded' | 'cancelled' }).status;
  }
  async progress(identity: NodeIdentity, event: ProgressEvent) { await this.request('/api/fleet/mock/progress', this.json(event), identity.credential); }
  async download(identity: NodeIdentity, ref: ArtifactRef, signal: AbortSignal) {
    const response = await this.request(ref.url, { method: 'GET', signal }, identity.credential);
    if (!response.body) throw new ProtocolError('rejected', `Input ${ref.name} has no body`);
    return response.body as unknown as AsyncIterable<Uint8Array>;
  }
  async upload(identity: NodeIdentity, assignment: Assignment, name: string, bytes: Uint8Array) {
    await this.request(`/api/fleet/mock/jobs/${encodeURIComponent(assignment.jobId)}/attempts/${encodeURIComponent(assignment.attemptId)}/outputs/${encodeURIComponent(name)}`,
      { method: 'PUT', headers: { 'content-type': 'application/octet-stream' }, body: bytes }, identity.credential);
  }
  async complete(identity: NodeIdentity, result: FinalResult) { await this.request('/api/fleet/mock/complete', this.json(result), identity.credential); }
}
