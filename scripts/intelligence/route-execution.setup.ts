// Setup file of route-execution.vitest.ts (#606): notes which route handlers run during each Worker test.
//
// Hono hands every route to its router's add(). Wrapping the handler there sees
// a route only when a request is dispatched to it, whatever app a test builds.
import { Hono } from "hono";
import { matchedRoutes } from "hono/route";
import { afterAll, beforeEach } from "vitest";
import type { RouteEvent } from "./route-execution";

type Entry = [(c: any, next: any) => unknown, { method: string; path: string }];
const router = Object.getPrototypeOf((new Hono() as any).router) as { add(method: string, path: string, entry: Entry): void };
const add = router.add;
const events = new Map<string, RouteEvent>();
const seen = new WeakSet<object>();
let test: string | null = null;

function note(route: string, reached: RouteEvent["reached"]) {
  const event: RouteEvent = { test, route, reached };
  events.set(JSON.stringify([test, route, reached]), event);
}

/** The route a request was matched to. A HEAD request is dispatched as GET, so it is filed under HEAD when that is registered. */
function target(c: any, registered: Set<string>): string | null {
  const route = matchedRoutes(c).filter((r) => r.method !== "ALL").at(-1);
  if (!route) return null;
  const head = `HEAD ${route.path}`;
  return c.req.method === "HEAD" && registered.has(head) ? head : `${route.method} ${route.path}`;
}

const outcome = (status: number): RouteEvent["reached"] => (status < 400 ? "succeeded" : status < 500 ? "refused" : "failed");
const last = new WeakMap<object, Map<string, number>>();

router.add = function (this: object, method, path, [handler, route]) {
  const own = last.get(this) ?? new Map<string, number>();
  last.set(this, own);
  const key = `${method} ${path}`, order = (own.get(key) ?? 0) + 1;
  own.set(key, order);
  const wrapped = async (c: any, next: any) => {
    if (!seen.has(c)) {
      seen.add(c);
      const asked = target(c, new Set(own.keys()));
      if (asked) note(asked, "requested");
    }
    // Only the last handler registered for a route is the route itself; the ones before it are its checks.
    if (method === "ALL" || own.get(key) !== order) return handler(c, next);
    const name = target(c, new Set(own.keys())) ?? key;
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

beforeEach(({ task }) => {
  test = task.id;
  return () => { test = null; };
});
// Vitest reads the fixtures it should prepare from the first argument; none are needed.
afterAll(({}, suite) => { (suite.file.meta as any).routeEvents = [...events.values()]; });
