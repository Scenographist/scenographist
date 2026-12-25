// The installed @types/node has no node:sqlite. Only what symbol-coverage.ts uses.
declare module "node:sqlite" {
  export class DatabaseSync {
    constructor(path: string, options?: { enableForeignKeyConstraints?: boolean });
    exec(sql: string): void;
    close(): void;
    prepare(sql: string): { all(...params: unknown[]): unknown[] };
  }
}
