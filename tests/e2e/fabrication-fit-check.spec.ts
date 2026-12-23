import { expect, test } from "@playwright/test";
import type { Scene } from "../../shared/scene";
import { proposeCadPart } from "../../shared/cad-part";
import { fixtureOwner } from "./fixture-auth";

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`checks one CAD panel against its sheet, joint, route and tool at ${viewport.width}`, async ({ page, context }, info) => {
    await page.setViewportSize(viewport);
    await fixtureOwner(context, "fabrication-fit-check");
    const project = await (await context.request.post("/api/projects", {
      data: { title: "Fit check", category: "stage-design", chatType: "concept" },
    })).json();
    const scene: Scene = await (await context.request.post(`/api/projects/${project.id}/scenes`, {
      data: { title: "Fit check scene", bounds: { width: 8, depth: 6, height: 4 } },
    })).json();
    const applied = await context.request.post(`/api/scenes/${scene.id}/cad-parts/apply`, {
      data: { operationId: "panel", baseRevision: scene.revision, spec: proposeCadPart("panel width 3000mm depth 500mm height 18mm") },
    });
    expect(applied.status(), applied.ok() ? undefined : await applied.text()).toBe(200);
    const before = await (await context.request.get(`/api/scenes/${scene.id}`)).json() as Scene;

    await page.goto(`/studio/${scene.id}`);
    if (viewport.width === 390) await page.getByRole("button", { name: "Outliner", exact: true }).click();
    await page.getByRole("button", { name: "Custom panel", exact: true }).click();
    if (viewport.width === 390) await page.getByRole("button", { name: "Inspector", exact: true }).click();
    await page.getByText("Fit check", { exact: true }).press("Enter");
    await expect(page.getByText("Part from CAD: 3000 × 500 × 18 mm")).toBeVisible();
    const fill = (label: string, value: string) => page.getByLabel(label, { exact: true }).fill(value);
    await fill("Sheet name", "Ply A");
    await fill("Sheet width (mm)", "2440");
    await fill("Sheet length (mm)", "1220");
    await fill("Sheet thickness (mm)", "19");
    await fill("Cut allowance per edge (mm)", "3");
    await page.getByText("Tolerances, joint, route and tools").press("Enter");
    await fill("Designed gap (mm)", "0.6");
    await fill("Smallest gap that works (mm)", "0.2");
    await fill("Gap can shrink by (mm)", "0.6");
    await fill("Gap can grow by (mm)", "0.6");
    await page.getByRole("button", { name: "Check fit" }).press("Enter");

    const result = page.getByRole("region", { name: "Fit check result" });
    await expect(page.getByText("✕ Does not fit. First conflict: Sheet")).toBeVisible();
    await expect(result).toContainText("Gap can be 0 mm to 1.2 mm. It needs at least 0.2 mm.");
    await expect(result).toContainText("Needs a clear circle of 3,042 mm to turn flat.");
    await expect(result).toContainText("Fastener access: Verify on site · Missing");
    await result.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath("fit-check.png") });
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    expect(wide).toBeLessThanOrEqual(0);

    // On paper only the checklist remains.
    await page.emulateMedia({ media: "print" });
    await expect(page.getByRole("region", { name: "Second-operator checklist" })).toBeVisible();
    await expect(page.locator("#root")).toBeHidden();
    await page.screenshot({ path: info.outputPath("checklist.png") });
    const pdf = (await page.pdf({ format: "A4" })).toString("latin1");
    expect(pdf.match(/\/Type\s*\/Page\b/g)).toHaveLength(1);
    await page.emulateMedia({ media: "screen" });

    // The check leaves the scene alone, and entries survive a reload.
    const after = await (await context.request.get(`/api/scenes/${scene.id}`)).json() as Scene;
    expect(after.revision).toBe(before.revision);
    await page.reload();
    if (viewport.width === 390) await page.getByRole("button", { name: "Outliner", exact: true }).click();
    await page.getByRole("button", { name: "Custom panel", exact: true }).click();
    if (viewport.width === 390) await page.getByRole("button", { name: "Inspector", exact: true }).click();
    await page.getByText("Fit check", { exact: true }).press("Enter");
    await expect(page.getByLabel("Sheet width (mm)", { exact: true })).toHaveValue("2440");
  });
}
