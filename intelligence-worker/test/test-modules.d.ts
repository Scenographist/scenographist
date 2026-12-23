// Types for the modules the tests import that ship without declarations.
declare module '*/scripts/intelligence/authority.mjs' {
  import type { KeyObject } from 'node:crypto';
  export function committedMatrix(): { ingestion: any };
  export function encodePublicKey(publicKey: KeyObject): string;
  export function sha256Hex(body: string | Uint8Array): string;
  export function signIngestionRequest(args: { method?: string; path: string; body: string | Uint8Array; keyId: string; privateKey: KeyObject; timestamp: number; nonce: string }): {
    method: string; path: string; body: any; headers: Record<string, string>;
  };
  export function verifyIngestionRequest(args: object): Promise<Record<string, unknown>>;
}
declare module '*/scripts/intelligence/replay-approval.mjs' {
  export const APPROVAL_DAYS: number;
  import type { KeyObject } from 'node:crypto';
  interface Approval { batchId: string; kind: string; seq: number; approvedAt: string; reason: string }
  export const APPROVAL_SCHEME: string;
  export const APPROVAL_DATABASE: string;
  export function approvalText(a: Approval): string;
  export function signApproval(privateKey: KeyObject, a: Approval): string;
  export function approvalSql(a: Approval, signature: string, opts?: { correct?: boolean }): string;
}
declare module 'node:sqlite' {
  export function backup(source: DatabaseSync, path: string): Promise<number>;
  export class DatabaseSync {
    constructor(path: string);
    exec(sql: string): void;
    close(): void;
    prepare(sql: string): { run(...params: unknown[]): { changes: number | bigint }; get(...params: unknown[]): unknown; all(...params: unknown[]): unknown[] };
  }
}
