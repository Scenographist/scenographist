import { readdir } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { build } from "esbuild";

test("a saved AR observation survives permission denial and stays scoped to its frozen take", async ({ browser }, info) => {
  test.setTimeout(120_000);
  const root = path.resolve("dist/public");
  const css = (await readdir(path.join(root, "assets"))).find(name => /^index-.+\.css$/.test(name));
  expect(css, "Run the production build before the browser fixture").toBeDefined();
  const fixture = await build({ entryPoints: ["tests/fixtures/xr/ar-observation-page.tsx"], bundle: true,
    jsx: "automatic", platform: "browser", write: false });
  const url = "http://localhost/ar-observation";
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, hasTouch: true, reducedMotion: "reduce" });
  try {
    await context.route("http://localhost/**", route => {
      const { pathname } = new URL(route.request().url());
      if (pathname === "/ar-observation") return route.fulfill({ contentType: "text/html", body: `<!doctype html><html lang="en" class="dark"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Gallery calibration fixture</title><link rel="stylesheet" href="/assets/${css}"><div id="root"></div><script src="/harness.js"></script></html>` });
      if (pathname === "/harness.js") return route.fulfill({ contentType: "application/javascript", body: fixture.outputFiles[0].text });
      if (pathname === `/assets/${css}`) return route.fulfill({ path: path.join(root, "assets", css!) });
      if (pathname === "/fonts/instrument-serif/regular.ttf" || pathname === "/fonts/jetbrains-mono/variable.ttf") {
        return route.fulfill({ path: path.join(root, pathname.slice(1)) });
      }
      return route.abort();
    });
    const page = await context.newPage();
    await page.goto(url);
    await page.getByRole("button", { name: "Open AR" }).press("Enter");
    await page.getByRole("checkbox", { name: /Entry mark/ }).press("Space");
    await page.getByRole("checkbox", { name: /Gallery mark/ }).press("Space");
    await page.getByRole("button", { name: "Calibrate", exact: true }).press("Enter");
    await page.getByRole("button", { name: "Use this alignment" }).press("Enter");
    await page.getByText("Calibration observations", { exact: true }).press("Enter");
    await page.getByRole("button", { name: "Save observation" }).press("Enter");
    await expect(page.getByRole("list", { name: "Saved calibration observations" })).toContainText("gallery-alignment-1 · 1:1 scale · Reference only");
    await expect(page.getByTestId("ar-confidence")).toContainText("Accuracy unknown");
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: info.outputPath("ar-observation-desktop.png") });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${url}?denied=1`);
    await page.getByRole("button", { name: "Open AR" }).tap();
    await expect(page.getByTestId("ar-plan")).toContainText("showing the 2D plan");
    await expect(page.getByTestId("ar-status")).toContainText("Not aligned");
    await expect(page.getByRole("region", { name: "2D plan" })).toBeVisible();
    await page.getByText("Calibration observations", { exact: true }).tap();
    await expect(page.getByRole("list", { name: "Saved calibration observations" })).toContainText("gallery-alignment-1");
    await expect(page.getByRole("button", { name: "Save observation" })).toBeDisabled();
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: info.outputPath("ar-observation-phone.png") });

    await page.goto(`${url}?take=gallery-b`);
    await page.getByText("Calibration observations", { exact: true }).tap();
    await expect(page.getByText("No saved observations for this take.")).toBeVisible();
  } finally { await context.close(); }
});
