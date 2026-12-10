import { useMemo, useRef } from "react";

/**
 * `crypto.randomUUID` exists only in secure contexts; a review opened over
 * plain HTTP on a local network address would otherwise throw on submit and
 * leave the form posting. `getRandomValues` is available everywhere.
 */
export function newKey(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * #138: one Idempotency-Key per intentional submission. A Retry of the same
 * text to the same target reuses the key, so a Retry after a lost
 * acknowledgement answers with the stored comment instead of a second one.
 * Editing the text or retargeting it is a new submission and gets a new key.
 * Pass everything the Worker compares on a replay (author, target, text):
 * a Retry under the same key with any of them changed is refused with 409,
 * and every later Retry would be refused the same way.
 * Call `release` once the comment is acknowledged or the text is cleared, so a
 * deliberate repeat of the same words later is a new comment.
 */
export function useSubmissionKey() {
  const held = useRef<{ fingerprint: string; key: string } | null>(null);
  return useMemo(
    () => ({
      keyFor(...target: unknown[]) {
        const fingerprint = JSON.stringify(target);
        if (held.current?.fingerprint !== fingerprint) held.current = { fingerprint, key: newKey() };
        return held.current.key;
      },
      release() {
        held.current = null;
      },
    }),
    [],
  );
}
