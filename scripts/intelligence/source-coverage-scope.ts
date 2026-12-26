/** Which source files each collector of source-coverage.ts counts, and what it leaves out (#606). */
export type CollectorKind = "vitest" | "chromium" | "workerd";
const CLIENT = ["client/src", "shared"], WORKER = ["shared", "worker"];
/** Product source that the client, or the Worker, can load. */
export const SCOPES: Readonly<Record<CollectorKind, readonly string[]>> = Object.freeze({ vitest: CLIENT, chromium: CLIENT, workerd: WORKER });

const COMMON = [
  { area: "branches", reason: "Only functions and statement lines are counted." },
  { area: "correctness", reason: "Execution does not show that a result is right; mutation.mjs asks whether tests would notice a change." },
];
/** What the collector does not measure. Always listed, so no report reads as the whole repository. */
export const notMeasured = (kind: CollectorKind) => [kind === "workerd"
  ? { area: "client", reason: "Client source is measured by the vitest and browser collectors." }
  : { area: "worker-vitest", reason: "Worker tests run in workerd and are measured by the worker collector." }, ...COMMON].map((n) => ({ ...n }));

export const inScope = (kind: CollectorKind, file: string) => SCOPES[kind].some((s) => file.startsWith(`${s}/`)) && /\.tsx?$/.test(file) && !file.endsWith(".d.ts") &&
  !/\.test\.tsx?$/.test(file) && !/^(client\/src|worker)\/test\//.test(file);

/** How many tests really ran. A skipped or todo test did not, and Vitest calls a file with only those passed. */
export const ranTests = (tests: Iterable<{ result(): { state: string } }>) => [...tests].filter((t) => ["passed", "failed"].includes(t.result().state)).length;
