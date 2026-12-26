/**
 * Secrets accepted when checking a signed token, for rotating SESSION_SECRET
 * without breaking tokens that are still open (docs/deployment.md, "Rotating
 * SESSION_SECRET").
 *
 * New tokens are always signed with SESSION_SECRET. While
 * SESSION_SECRET_PREVIOUS is set, tokens signed with that older value are
 * still accepted. Removing it ends the window.
 */
export type VerifySecrets = string | readonly string[];

export function verifySecrets(env: {
  SESSION_SECRET: string;
  SESSION_SECRET_PREVIOUS?: string;
}): string[] {
  const current = env.SESSION_SECRET;
  const previous = env.SESSION_SECRET_PREVIOUS;
  // Without a current secret nothing is accepted: an old key must not keep
  // working on its own.
  if (typeof current !== "string" || !current.length) return [current];
  return typeof previous === "string" && previous.length && previous !== current
    ? [current, previous]
    : [current];
}

export const secretList = (secrets: VerifySecrets): readonly string[] =>
  typeof secrets === "string" ? [secrets] : secrets;

/** Byte comparison that takes the same time wherever the first difference is. */
export function sameBytes(a: Uint8Array, b: Uint8Array) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}
