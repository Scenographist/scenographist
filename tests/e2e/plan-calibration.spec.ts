import { expect, test } from "@playwright/test";
import type { Scene } from "../../shared/scene";
import { venueCalibrationOf } from "../../shared/lens/experience/venue-calibration";
import { fixtureOwner } from "./fixture-auth";

// Synthetic 6 × 4 m hall at 100 px per metre.
const plan = (wall: number) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="600" height="400"><script>window.opener.planScript = true</script><rect width="600" height="400" fill="#fff"/><path d="M50 50H550V350H50Z M${wall} 50V350" fill="none" stroke="#333" stroke-width="6"/></svg>`);

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`calibrates, rejects and rechecks a venue plan at ${viewport.width}`, async ({ page, context }, info) => {
    await page.setViewportSize(viewport);
    await fixtureOwner(context, "plan-calibration");
    const project = await (await context.request.post("/api/projects", {
      data: { title: "Plan calibration", category: "stage-design", chatType: "concept" },
    })).json();
    const scene: Scene = await (await context.request.post(`/api/projects/${project.id}/scenes`, {
      data: { title: "Synthetic hall", bounds: { width: 8, depth: 6, height: 4 } },
    })).json();
    const stored = async () => venueCalibrationOf(await (await context.request.get(`/api/scenes/${scene.id}`)).json() as Scene);
    const uploads: string[] = [];
    page.on("request", request => { if (request.method() !== "GET" && /upload|files|assets/.test(request.url())) uploads.push(request.url()); });

    await page.goto(`/studio/${scene.id}`);
    if (viewport.width === 390) await page.getByRole("button", { name: "Inspector", exact: true }).click();
    await page.getByRole("button", { name: "Calibrate venue plan" }).press("Enter");
    const dialog = page.getByRole("dialog", { name: "Calibrate venue plan" });
    const file = dialog.locator("input[type=file]");
    const fill = (label: string, value: string) => dialog.getByLabel(label, { exact: true }).fill(value);
    await file.setInputFiles({ name: "hall.svg", mimeType: "image/svg+xml", buffer: plan(300) });
    await fill("Measurements are for", "Wall panels");
    await fill("Largest error allowed (mm)", "50");
    await fill("Survey date", "2026-12-20");
    const drawing = dialog.locator("svg[role=img]");
    // The shown picture is a redrawn PNG. An SVG opened in its own tab could
    // run the file's scripts as this app.
    const href = (await drawing.locator("image").getAttribute("href"))!;
    const shown = await page.evaluate(async url => {
      const bytes = new Uint8Array(await (await fetch(url)).arrayBuffer());
      return String.fromCharCode(...bytes.slice(1, 4));
    }, href);
    expect(shown).toBe("PNG");
    const tab = page.waitForEvent("popup");
    await page.evaluate(url => { window.open(url); }, href);
    await (await tab).waitForLoadState();
    expect(await page.evaluate(() => "planScript" in window)).toBe(false);
    await (await tab).close();
    // Marks land where the pointer is, at any drawn size.
    for (const [name, x, y] of [["Reference A", 100, 100], ["Reference B", 500, 100], ["Checkpoint", 100, 300]] as const) {
      await dialog.getByRole("button", { name: `Place ${name} on plan on the plan` }).click();
      await drawing.scrollIntoViewIfNeeded();
      const box = (await drawing.boundingBox())!;
      await drawing.click({ position: { x: x / 600 * box.width, y: y / 400 * box.height } });
      expect(Math.abs(Number(await dialog.getByLabel(`${name} on plan: across`, { exact: true }).inputValue()) - x)).toBeLessThanOrEqual(3);
      await fill(`${name} on plan: across`, String(x));
      await fill(`${name} on plan: down`, String(y));
    }
    for (const [name, x, y] of [["Reference A", "0", "0"], ["Reference B", "4", "0"], ["Checkpoint", "0", "2.3"]]) {
      await fill(`${name} on site: across (m)`, x);
      await fill(`${name} on site: down (m)`, y);
    }
    await dialog.getByRole("button", { name: "Check calibration" }).press("Enter");
    await expect(dialog.getByText("✕ Rejected for measuring. The checkpoint is off by 300 mm; you allowed 50 mm.")).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Save as picture only" })).toBeDisabled();

    await fill("Checkpoint on site: down (m)", "2.01");
    await dialog.getByText("3. Areas (0)").press("Enter");
    for (const [x1, y1, x2, y2, kind] of [["50", "50", "300", "350", "measured"], ["300", "50", "450", "350", "inferred"], ["450", "50", "550", "350", "unobserved"]]) {
      await fill("First corner: across", x1); await fill("First corner: down", y1);
      await fill("Opposite corner: across", x2); await fill("Opposite corner: down", y2);
      await dialog.getByRole("combobox", { name: "New area is" }).selectOption(kind);
      await dialog.getByRole("button", { name: "Add area" }).press("Enter");
    }
    await dialog.getByRole("button", { name: "Check calibration" }).press("Enter");
    await expect(dialog.getByText("✓ Good enough to measure. The checkpoint is off by 10 mm; you allowed 50 mm.")).toBeVisible();
    await dialog.getByText("Measure on the plan", { exact: true }).press("Enter");
    await fill("From: across", "100"); await fill("From: down", "200");
    await fill("To: across", "250"); await fill("To: down", "200");
    await expect(dialog.getByText("Length: 1.500 m")).toBeVisible();
    await fill("To: across", "400");
    await expect(dialog.getByText("The line leaves the measured area, so its length is unknown.")).toBeVisible();
    await page.screenshot({ path: info.outputPath("result.png") });
    await drawing.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath("plan.png") });
    expect(await dialog.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(0);
    await dialog.getByRole("button", { name: "Save calibration" }).press("Enter");
    await expect(dialog.getByText("Saved in this scene")).toBeVisible();
    await expect.poll(async () => (await stored())?.registration).toBe("within-tolerance");

    // A revised scan needs its own marks. The saved one stays until replaced.
    await file.setInputFiles({ name: "hall-rev-b.svg", mimeType: "image/svg+xml", buffer: plan(320) });
    await expect(dialog.getByRole("alert")).toContainText("hall-rev-b.svg is a different scan");
    await dialog.getByRole("button", { name: "Recheck with this scan" }).press("Enter");
    await expect(dialog.getByText(/^hall-rev-b\.svg · scan 2/)).toBeVisible();
    await expect(dialog.getByLabel("Reference A on plan: across", { exact: true })).toHaveValue("");
    expect((await stored())?.source.id).toBe("hall.svg");

    await page.reload();
    if (viewport.width === 390) await page.getByRole("button", { name: "Inspector", exact: true }).click();
    await expect(page.getByText("✓ Plan calibrated for measuring · hall.svg, scan 1")).toBeVisible();
    await page.getByRole("button", { name: "Calibrate venue plan" }).click();
    await dialog.getByRole("button", { name: "Go back to it" }).press("Enter");
    await expect(dialog.getByText("Saved in this scene")).toBeVisible();
    expect(uploads).toEqual([]);
  });
}
