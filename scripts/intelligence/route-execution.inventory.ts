// Run beside the Worker tests by route-execution.vitest.ts (#606): the routes the real app registers.
import { expect, it } from "vitest";
import { createApp } from "../../worker/index";

it("lists the registered routes", ({ task }) => {
  const routes = [...new Set(createApp().routes.filter((r) => r.method !== "ALL").map((r) => `${r.method} ${r.path}`))].sort();
  expect(routes.length).toBeGreaterThan(0);
  (task.file.meta as any).routeInventory = routes;
});
