/**
 * Read-only check of the public guides on a served build (#550). It presses the
 * links a visitor presses, without an account, and checks each page's heading.
 * node --import tsx scripts/deployment/guide-links.mjs <origin> [expected-build-id]
 */
import assert from "node:assert/strict";
import { chromium, expect } from "@playwright/test";
import { openBuildPage, servedManifest, targetOrigin } from "./served-page.mjs";

const [originArg, expectedBuildId, extra] = process.argv.slice(2);
if (!originArg || extra) {
  console.error("Usage: node --import tsx scripts/deployment/guide-links.mjs <origin> [expected-build-id]");
  process.exit(2);
}
const FIRST = "Revise an exhibition";
const CHAPTERS = ["Plan the first reveal", "Show the crew what changed", "Carry the reveal into another medium"];

async function audit(origin) {
  const browser = await chromium.launch(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {});
  try {
    const context = await browser.newContext({ serviceWorkers: "block" });
    context.setDefaultTimeout(15_000);
    const manifest = await servedManifest(context, origin, expectedBuildId);
    // Nothing is sent: only reads from this origin go through.
    await context.route("**/*", (route) => {
      const request = route.request();
      return new URL(request.url()).origin === origin && request.method() === "GET" ? route.continue() : route.abort();
    });
    const heading = (page, name) => expect(page.getByRole("heading", { name, exact: true })).toBeVisible({ timeout: 15_000 });
    const viewports = [];
    for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
      const page = await context.newPage(), opened = [];
      await page.setViewportSize(viewport);
      // The header links are for wide screens; the footer is always there.
      for (const place of viewport.width > 860 ? ["Primary", "Footer"] : ["Footer"]) {
        await openBuildPage(page, origin, "/", manifest);
        await page.getByRole("navigation", { name: place }).getByRole("link", { name: "Docs" }).click();
        await heading(page, FIRST);
        assert.equal(page.url(), `${origin}/guides`, `Docs in the ${place} navigation opens another address`);
        opened.push(`${place}: Docs`);
      }
      for (const chapter of CHAPTERS) {
        await page.getByRole("navigation", { name: "Guide chapters" }).getByRole("link", { name: chapter }).click();
        await heading(page, chapter);
        opened.push(chapter);
      }
      await openBuildPage(page, origin, "/help", manifest);
      await heading(page, FIRST);
      assert.equal(page.url(), `${origin}/guides`, "Help without an account does not lead to the guides");
      opened.push("/help");
      viewports.push({ ...viewport, opened });
      await page.close();
    }
    return { origin, buildId: manifest.buildId, viewports, notChecked: "Help after signing in" };
  } finally {
    await browser.close();
  }
}

try {
  console.log(JSON.stringify(await audit(targetOrigin(originArg)), null, 2));
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
