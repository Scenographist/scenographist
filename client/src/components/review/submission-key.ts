import { useMemo, useRef } from "react";

/**
 * #138: one Idempotency-Key per intentional submission. A Retry of the same
 * text to the same target reuses the key, so a Retry after a lost
 * acknowledgement answers with the stored comment instead of a second one.
 * Editing the text or retargeting it is a new submission and gets a new key.
 * Call `release` once the comment is acknowledged or the text is cleared, so a
 * deliberate repeat of the same words later is a new comment.
 */
export function useSubmissionKey() {
  const held = useRef<{ fingerprint: string; key: string } | null>(null);
  return useMemo(
    () => ({
      keyFor(...target: unknown[]) {
        const fingerprint = JSON.stringify(target);
        if (held.current?.fingerprint !== fingerprint) held.current = { fingerprint, key: crypto.randomUUID() };
        return held.current.key;
      },
      release() {
        held.current = null;
      },
    }),
    [],
  );
}
