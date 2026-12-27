/** The parts of redact.mjs that typed code uses. */
/** Throws when a pattern still matches somewhere in the value. */
export function assertNoSecrets(value: unknown): void;
export function redactString(text: string): { text: string; redactions: Record<string, number> };
