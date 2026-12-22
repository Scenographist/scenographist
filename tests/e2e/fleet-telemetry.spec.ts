import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import type { Overview } from "../../client/src/components/admin/api";
import { seedOperator } from "./admin-fixture";

test("Fleet separates stale workload, unavailable transport and unavailable capacity on desktop and phone", async ({ page, context, baseURL }, info) => {
  test.slow();
  await seedOperator(context, baseURL!);
  const response = await context.request.get("/api/admin/overview");
  expect(response.ok()).toBe(true);
  const actual: Overview = await response.json();
  const now = new Date().toISOString();
  const old = new Date(Date.now() - 7 * 60_000).toISOString();
  const fixture: Overview = {
    ...actual,
    generatedAt: now,
    sections: {
      ...actual.sections,
      queue: {
        status: "ok", asOf: old, reason: null,
        data: { workloads: [
          { workload: "generation", queued: 7, running: 2, oldestQueuedSeconds: 185, failedLast24h: 0, succeededLast24h: 4 },
          { workload: "export", queued: 0, running: 0, oldestQueuedSeconds: null, failedLast24h: 0, succeededLast24h: 1 },
        ] },
      },
    },
  };
  const writes: string[] = [];
  page.on("request", request => {
    if (request.method() !== "GET" && new URL(request.url()).pathname.startsWith("/api/")) writes.push(request.url());
  });
  let fresh = false;
  await page.route("**/api/admin/overview", route => route.fulfill({ json: fresh
    ? { ...fixture, sections: { ...fixture.sections, queue: { ...fixture.sections.queue, asOf: now } } }
    : fixture }));

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/admin/fleet");
  const fleet = page.getByTestId("fleet-telemetry");
  const jobs = fleet.getByRole("region", { name: "D1 workload" });
  await expect(jobs.getByText("Stale", { exact: true })).toBeVisible();
  await expect(jobs.getByText("7", { exact: true })).toBeVisible();
  await expect(fleet.getByRole("region", { name: "Cloudflare queue transport" })).toContainText("Unavailable");
  await expect(page.getByText("Fleet telemetry is unavailable in this environment.")).toBeVisible();
  await expect(fleet.getByRole("region", { name: "Worker capacity" }).getByText("not reported")).toHaveCount(4);
  await page.screenshot({ path: info.outputPath("desktop.png"), animations: "disabled" });

  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  const audit = await new AxeBuilder({ page }).include('[data-testid="fleet-telemetry"]').analyze();
  expect(audit.violations.map(item => item.id)).toEqual([]);
  await page.screenshot({ path: info.outputPath("phone.png"), animations: "disabled" });
  fresh = true;
  const refresh = page.getByRole("button", { name: "Refresh fleet" });
  await refresh.press("Enter");
  await expect(jobs.getByText("Stale", { exact: true })).toHaveCount(0);
  await expect(refresh).toBeFocused();
  expect(writes).toEqual([]);
});
