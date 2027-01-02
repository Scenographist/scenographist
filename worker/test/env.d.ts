/// <reference types="@cloudflare/vitest-pool-workers/types" />

// The pool types `env` as `Cloudflare.Env`, so the Worker's bindings are merged
// into that global namespace to give tests the same types the Worker sees.
//
// The alias is load-bearing: writing `interface Env extends import("../env").Env`
// directly inside the namespace resolves the import back to the enclosing
// `Cloudflare.Env`, and the bindings silently fail to merge. Naming it outside
// the namespace first avoids that.
type WorkerEnv = import("../env").Env;

declare namespace Cloudflare {
  interface Env extends WorkerEnv {}
}

// Byte-exact text fixtures (for example golden CSV schedules).
declare module "*.csv?raw" {
  const text: string;
  export default text;
}

// Documentation read as text, to keep a documented procedure and its test in step.
declare module "*.md?raw" {
  const text: string;
  export default text;
}

// Worker source read as text, for static checks over what a module can send.
declare module "*.ts?raw" {
  const text: string;
  export default text;
}

// A contract whose exact bytes are pinned.
declare module "*.json?raw" {
  const text: string;
  export default text;
}

// Read at build time by Vite, for checks over every source file.
interface ImportMeta {
  glob<T>(pattern: string, options: { query: "?raw"; import: "default"; eager: true }): Record<string, T>;
}
