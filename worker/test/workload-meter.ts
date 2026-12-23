/**
 * Counts what the Worker asks of its bindings during a test (#577). The binding
 * prototypes are wrapped, so database and storage calls made inside Durable
 * Objects count too. Local emulation only: counts are exact, durations are this
 * machine's.
 */
import { env } from "cloudflare:test";

export interface Usage {
  d1Statements: number; d1RowsRead: number; d1RowsWritten: number; d1Ms: number;
  r2Reads: number; r2Writes: number; r2BytesWritten: number;
  queueSends: number;
  /** Calls to a scene's coordinator, and to the per-package recovery object. */
  coordinatorCalls: number; recoveryCalls: number;
  /** D1 calls (a batch is one), R2 calls, queue sends and Durable Object calls. */
  subrequests: number;
}
const zero = (): Usage => ({ d1Statements: 0, d1RowsRead: 0, d1RowsWritten: 0, d1Ms: 0, r2Reads: 0, r2Writes: 0, r2BytesWritten: 0, queueSends: 0, coordinatorCalls: 0, recoveryCalls: 0, subrequests: 0 });
type Fn = (this: unknown, ...args: unknown[]) => unknown;
type Meta = { rows_read?: number; rows_written?: number; duration?: number };

export function startMeter() {
  let now = zero();
  let inFlight = 0, peakCoordinator = 0;
  const undo: (() => void)[] = [];
  const wrap = (target: object, name: string, make: (original: Fn) => Fn) => {
    const proto = target as Record<string, Fn>, original = proto[name];
    proto[name] = make(original);
    undo.push(() => { proto[name] = original; });
  };
  const row = (result: { meta?: Meta }) => {
    now.d1Statements++;
    now.d1RowsRead += result.meta?.rows_read ?? 0;
    now.d1RowsWritten += result.meta?.rows_written ?? 0;
    now.d1Ms += result.meta?.duration ?? 0;
  };
  const statement = Object.getPrototypeOf(env.DB.prepare("SELECT 1")), all = statement.all as Fn;
  for (const name of ["all", "run"]) wrap(statement, name, (original) => async function (...args) {
    now.subrequests++;
    const result = (await original.apply(this, args)) as { meta?: Meta };
    row(result);
    return result;
  });
  // first() returns no meta, so the same statement is run through all().
  wrap(statement, "first", () => async function (column) {
    now.subrequests++;
    const result = (await all.call(this)) as { meta?: Meta; results: Record<string, unknown>[] };
    row(result);
    const found = result.results[0] ?? null;
    return found && column !== undefined ? found[column as string] : found;
  });
  wrap(Object.getPrototypeOf(env.DB), "batch", (original) => async function (...args) {
    now.subrequests++;
    const results = (await original.apply(this, args)) as { meta?: Meta }[];
    results.forEach(row);
    return results;
  });
  const bucket = Object.getPrototypeOf(env.BUCKET);
  for (const name of ["get", "head"]) wrap(bucket, name, (original) => function (...args) { now.subrequests++; now.r2Reads++; return original.apply(this, args); });
  for (const name of ["put", "list"]) wrap(bucket, name, (original) => async function (...args) {
    now.subrequests++; now.r2Writes++;
    const result = (await original.apply(this, args)) as { size?: number } | null;
    if (name === "put") now.r2BytesWritten += result?.size ?? 0;
    return result;
  });
  // Counted where the call is made: a coordinator admits one request at a time,
  // so the ones waiting for it are only visible to their callers.
  wrap(Object.getPrototypeOf(env.SCENE_GRAPH), "get", (original) => function (...args) {
    const coordinator = this === env.SCENE_GRAPH;
    const stub = original.apply(this, args) as DurableObjectStub;
    return {
      fetch: async (...request: Parameters<DurableObjectStub["fetch"]>) => {
        now.subrequests++;
        if (!coordinator) { now.recoveryCalls++; return stub.fetch(...request); }
        now.coordinatorCalls++;
        peakCoordinator = Math.max(peakCoordinator, ++inFlight);
        try { return await stub.fetch(...request); } finally { inFlight--; }
      },
    };
  });
  return {
    /** Count one accepted queue message; the caller owns the queue double. */
    queued: (messages: number) => { now.subrequests++; now.queueSends += messages; },
    /** Usage since the last take, and start again. */
    take: () => { const used = now; now = zero(); return used; },
    coordinatorPeak: () => { const peak = peakCoordinator; peakCoordinator = 0; return peak; },
    stop: () => undo.reverse().forEach((f) => f()),
  };
}
export const addUsage = (a: Usage, b: Usage): Usage => Object.fromEntries(Object.keys(a).map((k) => [k, a[k as keyof Usage] + b[k as keyof Usage]])) as unknown as Usage;
export const noUsage = zero;
