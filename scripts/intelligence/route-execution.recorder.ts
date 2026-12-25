// Notes which route handlers run (#606). Used by route-execution.setup.ts in the Worker tests.
//
// Hono hands every route to its router's add(). Wrapping the handler there sees
// a route only when a request is dispatched to it, whatever app a test builds.
import { Hono } from "hono";
import { matchedRoutes } from "hono/route";
import type { RouteEvent } from "./route-execution";

type Note = (route: string, reached: RouteEvent["reached"]) => void;
type Entry = [(c: any, next: any) => unknown, { method: string; path: string }];
const outcome = (status: number): RouteEvent["reached"] => (status < 400 ? "succeeded" : status < 500 ? "refused" : "failed");

/** Starts recording for every Hono app that registers its routes from now on. Returns a function that stops it. */
export function recordRoutes(note: Note): () => void {
  const router = Object.getPrototypeOf((new Hono() as any).router) as { add(method: string, path: string, entry: Entry): void };
  const add = router.add, seen = new WeakSet<object>(), last = new WeakMap<object, Map<string, number>>();
  router.add = function (this: object, method, path, [handler, route]) {
    const own = last.get(this) ?? new Map<string, number>();
    last.set(this, own);
    const key = `${method} ${path}`, order = (own.get(key) ?? 0) + 1;
    own.set(key, order);
    // Hono dispatches a HEAD request as GET, so it is filed under HEAD when that is registered.
    const named = (c: any, method: string, path: string) => (c.req.method === "HEAD" && own.has(`HEAD ${path}`) ? `HEAD ${path}` : `${method} ${path}`);
    const wrapped = async (c: any, next: any) => {
      if (!seen.has(c)) {
        seen.add(c);
        // A path can match several routes (/x/price and /x/:id). Hono asks them in the order they were registered.
        const asked = matchedRoutes(c).find((r) => r.method !== "ALL");
        if (asked) note(named(c, asked.method, asked.path), "requested");
      }
      // Only the last handler registered for a route is the route itself; the ones before it are its checks.
      if (method === "ALL" || own.get(key) !== order) return handler(c, next);
      const name = named(c, method, path);
      note(name, "requested");
      try {
        const result = await handler(c, next);
        note(name, outcome((result instanceof Response ? result : c.res).status));
        return result;
      } catch (error) {
        const status = (error as { status?: unknown } | null)?.status;
        note(name, outcome(typeof status === "number" ? status : 500));
        throw error;
      }
    };
    return add.call(this, method, path, [wrapped, route]);
  };
  return () => { router.add = add; };
}
