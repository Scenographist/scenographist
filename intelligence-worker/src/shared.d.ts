// Types for the shared intelligence modules (plain .mjs) that the Worker imports.
declare module '*/scripts/intelligence/bounded-input.mjs' {
  export function decodeUtf8(input: Uint8Array): string;
  export function parseJson(input: string): unknown;
  export function parseJsonl(input: string | Uint8Array, opts?: object): unknown[];
}
declare module '*/scripts/intelligence/redact.mjs' {
  export function assertNoSecrets(value: unknown): void;
}
declare module '*/scripts/intelligence/schemas.mjs' {
  export const KINDS: readonly string[];
  export function loadSchema(kind: string): unknown;
  export function recordDigest(value: unknown): string;
  export function unsignedDigest(value: unknown): string;
  export function admissionId(value: unknown): string;
  export function validate(kind: string, document: unknown, options?: object): { code: string; path: string; message: string }[];
}
