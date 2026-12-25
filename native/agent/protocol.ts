/**
 * Agent-side view of the node protocol (#388 F3).
 *
 * What the agent needs from F1 (#376, enrollment and identity) and F2 (#381,
 * claims, leases and results). http-client.ts translates it to the routes in
 * worker/routes/fleet.ts, which answer only in the test environment.
 */

import type { FleetDeviceClass, FleetFailure, FleetAttemptLog } from '../../shared/fleet';
import type { ReceiptKey } from './receipt';

/** What a result is about: the exact assignment and the bundle that ran it. Part of the signed receipt. */
export interface ReceiptBinding { assignmentSha256: string; runtimeSha256: string }

export const PROTOCOL_SOURCE = {
  f1: { issue: 376, status: 'fleet/v1: test environment only' },
  f2: { issue: 381, status: 'fleet/v1: test environment only' },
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
  /** When to replace the credential: half way through its life. */
  renewAfter?: string;
  /** Saved before a renewal is asked for, so a lost reply cannot lock the node out. */
  nextCredential?: string;
  /** Signs this node's results. The private half never leaves the identity file. */
  receiptKey?: ReceiptKey;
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
  /** What the recipe computes on. Checked against the node's own registry. */
  device?: FleetDeviceClass;
  inputs: ArtifactRef[];
  outputs: OutputSlot[];
  limits: { wallClockMs: number; scratchBytes: number; inputBytes: number;
    /** Refuse this work on a node where the kernel does not enforce the limits. */
    enforced?: true };
  /** Recipe parameters; validated by the recipe, never executed. */
  params: Record<string, unknown>;
  binding?: ReceiptBinding;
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
  /** Kind of failure, safe to send. `reason` can quote recipe output and stays in the node's log. */
  failure?: FleetFailure;
  reason?: string;
  /** Copied from the assignment, so a result resent after a restart is signed the same way. */
  binding?: ReceiptBinding;
}

export class ProtocolError extends Error {
  constructor(public readonly code: 'expired' | 'revoked' | 'reused' | 'boundary' | 'lease-lost' | 'not-current' | 'transient' | 'rejected', message: string) {
    super(message);
  }
}

/** The only surface the agent uses. Every call is outbound from the agent. */
export interface ControlPlane {
  enroll(request: EnrollmentRequest): Promise<NodeIdentity>;
  /** Replaces the credential with `next`. Asking again with `next` as the credential repeats the answer. */
  rotate(identity: NodeIdentity, next: string): Promise<NodeIdentity>;
  /** null: no compatible work right now. */
  claim(identity: NodeIdentity, capabilities: Capabilities): Promise<Assignment | null>;
  renew(identity: NodeIdentity, jobId: string, attemptId: string): Promise<{ leaseExpiresAt: string }>;
  /** Whether this attempt is still the current one for its job and owned by this node. */
  attemptStatus(identity: NodeIdentity, jobId: string, attemptId: string): Promise<'current' | 'superseded' | 'cancelled'>;
  progress(identity: NodeIdentity, event: ProgressEvent): Promise<void>;
  download(identity: NodeIdentity, ref: ArtifactRef, signal: AbortSignal): Promise<AsyncIterable<Uint8Array>>;
  upload(identity: NodeIdentity, assignment: Assignment, name: string, bytes: Uint8Array): Promise<void>;
  /** Optional and best effort: a lost log never changes a result. */
  attemptLog?(identity: NodeIdentity, attempt: Pick<Assignment, 'jobId' | 'attemptId'>, log: FleetAttemptLog): Promise<void>;
  complete(identity: NodeIdentity, result: FinalResult): Promise<void>;
}
