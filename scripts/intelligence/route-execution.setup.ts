// Setup file of route-execution.vitest.ts (#606): notes which route handlers run during each Worker test.
import { afterAll, beforeEach } from "vitest";
import type { RouteEvent } from "./route-execution";
import { recordRoutes } from "./route-execution.recorder";

const events = new Map<string, RouteEvent>();
let test: string | null = null;
recordRoutes((route, reached) => { events.set(JSON.stringify([test, route, reached]), { test, route, reached }); });

beforeEach(({ task }) => {
  test = task.id;
  return () => { test = null; };
});
// Vitest reads the fixtures it should prepare from the first argument; none are needed.
afterAll(({}, suite) => { (suite.file.meta as any).routeEvents = [...events.values()]; });
