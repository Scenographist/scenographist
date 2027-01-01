/**
 * Restart state and identity storage (#388). They are separate files: restart
 * state is safe to inspect or attach to a support ticket and never holds a
 * credential; the identity file is mode 0600 and holds only the identity.
 */
import { randomUUID } from 'node:crypto';
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ID } from './config';
import type { Assignment, FinalResult, NodeIdentity, ProgressEvent } from './protocol';

/** The assignment is stored so a confirmed-current attempt can resume; preflight guarantees it holds no secret (no query strings or userinfo in URLs). */
/** `final` is set once outputs are uploaded and before completion is sent: after a restart the same completion is resent, the work is not redone. */
export interface ActiveAttempt { jobId: string; attemptId: string; sequence: number; phase: ProgressEvent['checkpoint']; assignment: Assignment; final?: FinalResult }
export interface RestartState { version: 1; nodeId: string | null; active: ActiveAttempt[] }

const empty = (): RestartState => ({ version: 1, nodeId: null, active: [] });

async function atomicWrite(file: string, text: string, mode: number) {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  // Unique per write: concurrent slots must never share a temporary file.
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  await writeFile(tmp, text, { mode });
  await chmod(tmp, mode);
  await rename(tmp, file);
}

export async function readState(file: string): Promise<RestartState> {
  try {
    const raw = JSON.parse(await readFile(file, 'utf8'));
    if (raw?.version !== 1 || !Array.isArray(raw.active)) return empty();
    return { version: 1, nodeId: typeof raw.nodeId === 'string' ? raw.nodeId : null, active: raw.active.filter((a: ActiveAttempt) => ID.test(String(a?.jobId)) && ID.test(String(a?.attemptId)) && Number.isInteger(a?.sequence) && a?.assignment?.attemptId === a.attemptId) };
  } catch { return empty(); }
}

/** Only whitelisted fields are written, whatever the caller passes. A final's reason is left out: it can quote what a recipe printed. */
export async function writeState(file: string, state: RestartState) {
  const clean: RestartState = { version: 1, nodeId: state.nodeId, active: state.active.map(({ jobId, attemptId, sequence, phase, assignment, final }) => ({
    jobId, attemptId, sequence, phase, assignment,
    ...(final ? { final: { jobId: final.jobId, attemptId: final.attemptId, status: final.status, outputs: final.outputs.map(({ name, bytes, sha256 }) => ({ name, bytes, sha256 })), ...(final.binding ? { binding: { assignmentSha256: final.binding.assignmentSha256, runtimeSha256: final.binding.runtimeSha256 } } : {}), ...(final.failure ? { failure: final.failure } : {}) } } : {}),
  })) };
  await atomicWrite(file, JSON.stringify(clean, null, 2), 0o600);
}

export async function readIdentity(file: string): Promise<NodeIdentity | null> {
  try { return JSON.parse(await readFile(file, 'utf8')) as NodeIdentity; } catch { return null; }
}
export async function writeIdentity(file: string, identity: NodeIdentity) { await atomicWrite(file, JSON.stringify(identity), 0o600); }
