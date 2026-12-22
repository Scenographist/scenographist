export function recordDigest(value: unknown): string;
export function validate(kind: string, document: unknown, context?: Record<string, unknown>): { code: string; path: string; message: string }[];
export function assertValidRecord<T>(kind: string, document: T, context?: Record<string, unknown>): T;
