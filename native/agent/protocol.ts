/**
 * Agent-side view of the node protocol (#388 F3).
 *
 * F1 (#376, enrollment and identity) and F2 (#381, claims, leases and results)
 * are owned by S06 and have no published wire contract yet. Every field here
 * is a LOCAL MOCK of what the agent needs, kept behind the ControlPlane
 * interface so the real F1/F2 client replaces one adapter, not the agent.
 * Nothing in this file is a protocol proposal; field names follow the issue
 * text only.
 */

export const PROTOCOL_SOURCE = {
  f1: { issue: 376, status: 'unpublished: local mock' },
  f2: { issue: 381, status: 'unpublished: local mock' },
} as const;

/** F1: a single-use, expiring code scoped to one environment and pool. */
export interface EnrollmentRequest {
  code: string;
  environment: string;
  pool: string;
  agentVersion: string;
  capabilities: Capabilities;
}
export interface NodeIdentity {
  nodeId: string;
  environment: string;
  pool: string;
  /** Opaque bearer secret. Never logged, never in progress events or restart state. */
  credential: string;
  credentialExpiresAt: string;
}

export type Probed<T> = { state: 'available'; value: T } | { state: 'unavailable'; reason: string };
export interface GpuInfo { model: string; driver: string; memoryBytes: number | null }
export interface SlotInfo { slot: number; gpuIndex: number | null; memory: Probed<{ bytes: number; unit: 'bytes' }> }
export interface Capabilities {
  agentVersion: string;
  mode: 'workstation' | 'dedicated';
  os: { platform: string; release: string; arch: string };
  gpus: Probed<GpuInfo[]>;
  slots: SlotInfo[];
  recipes: { id: string; version: string; runtime: string }[];
  runtimes: Probed<{ name: string; version: string }[]>;
  /** sha256 over the installed agent and recipe files, sorted by path. */
  runtimeDigest: Probed<string>;
  /** Present only on a disposable cloud host (#415): lifecycle for the scheduler, never account data. */
  host?: { class: 'cloud-ephemeral'; displayName: string; region: string; expiresAt: string; image: { revision: string; manifestDigest: string } };
  /** Present only when a backend probe is installed: what the renderer would actually select on this node. */
  backend?: Probed<BackendInfo>;
}
/** Backend the render recipes select, and the self-check that proved it can run (#391, #415). */
export interface BackendInfo { name: string; device: string; selfCheck: { passed: boolean; detail: string } }

/** F2: an assignment names exactly what may be read, run and written. */
export interface ArtifactRef { name: string; url: string; bytes: number; sha256: string }
export interface OutputSlot { name: string; maxBytes: number; mediaType: string }
export interface Assignment {
  jobId: string;
  attemptId: string;
  leaseExpiresAt: string;
  recipe: { id: string; version: string };
  inputs: ArtifactRef[];
  outputs: OutputSlot[];
  limits: { wallClockMs: number; scratchBytes: number; inputBytes: number };
  /** Recipe parameters; validated by the recipe, never executed. */
  params: Record<string, unknown>;
}
export interface ProgressEvent {
  jobId: string;
  attemptId: string;
  /** Strictly increasing within one attempt. */
  sequence: number;
  checkpoint: 'accepted' | 'inputs-verified' | 'running' | 'outputs-written' | 'uploaded' | 'cancelled' | 'failed';
  detail?: string;
}
export interface FinalResult {
  jobId: string;
  attemptId: string;
  status: 'succeeded' | 'failed' | 'cancelled';
  outputs: { name: string; bytes: number; sha256: string }[];
  reason?: string;
}

export class ProtocolError extends Error {
  constructor(public readonly code: 'expired' | 'revoked' | 'reused' | 'boundary' | 'lease-lost' | 'not-current' | 'transient' | 'rejected', message: string) {
    super(message);
  }
}

/** The only surface the agent uses. Every call is outbound from the agent. */
export interface ControlPlane {
  enroll(request: EnrollmentRequest): Promise<NodeIdentity>;
  rotate(identity: NodeIdentity): Promise<NodeIdentity>;
  /** null: no compatible work right now. */
  claim(identity: NodeIdentity, capabilities: Capabilities): Promise<Assignment | null>;
  renew(identity: NodeIdentity, jobId: string, attemptId: string): Promise<{ leaseExpiresAt: string }>;
  /** Whether this attempt is still the current one for its job and owned by this node. */
  attemptStatus(identity: NodeIdentity, jobId: string, attemptId: string): Promise<'current' | 'superseded' | 'cancelled'>;
  progress(identity: NodeIdentity, event: ProgressEvent): Promise<void>;
  download(identity: NodeIdentity, ref: ArtifactRef, signal: AbortSignal): Promise<AsyncIterable<Uint8Array>>;
  upload(identity: NodeIdentity, assignment: Assignment, name: string, bytes: Uint8Array): Promise<void>;
  complete(identity: NodeIdentity, result: FinalResult): Promise<void>;
}
