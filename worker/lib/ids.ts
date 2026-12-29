/**
 * Prefixed ids, matching the format the existing client already renders
 * (`proj-…`, `chat-…`, `msg-…`).
 *
 * crypto.randomUUID() is available in Workers and is cryptographically random,
 * which matters for session ids in particular — those must not be guessable.
 */
export function id(prefix: string): string {
  return `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
}

export function projectId() {
  return id("proj");
}
export function chatId() {
  return id("chat");
}
export function versionId() {
  return id("ver");
}
export function taskId() {
  return id("task");
}
export function sprintId() {
  return id("sprint");
}
/** Unique over all accounts: a job's credits and its Durable Object are found by this id alone. */
export function jobId() {
  return `job-${secureId()}`;
}

/** Full-entropy identifier, for anything security-sensitive. */
export function secureId(): string {
  return crypto.randomUUID();
}

/** ISO-8601, matching the string timestamps the client renders. */
export function now(): string {
  return new Date().toISOString();
}

export const sceneId = () => `scene-${crypto.randomUUID()}`;
export const objectId = () => `object-${crypto.randomUUID()}`;
export const takeId = () => id("take");
