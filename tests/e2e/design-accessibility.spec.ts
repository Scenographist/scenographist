import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import { fixtureOwner } from "./fixture-auth";
import type { SceneObjectInput } from "../../shared/scene";

// Audit captures are explicitly local-only; no images or traces enter CI artifacts.
test.use({ screenshot: "off", trace: "off" });
const privateRoot = process.env.CI
  ? undefined
  : process.env.SCENOGRAPHIST_PRIVATE_AUDIT_DIR;
async function audit(page: Page, name: string) {
  const result = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  if (privateRoot) {
    const root = resolve(privateRoot);
    if (
      ![resolve(tmpdir()), "/private/tmp", "/tmp"].some((base) =>
        root.startsWith(base + sep),
      )
    )
      throw new Error(
        "Private audit output must be outside the repository in a temporary directory",
      );
    await mkdir(root, { recursive: true, mode: 0o700 });
    await writeFile(
      resolve(root, name + ".json"),
      JSON.stringify(
        {
          violations: result.violations,
          incomplete: result.incomplete,
          passes: result.passes.length,
        },
        null,
        2,
      ),
      { mode: 0o600 },
    );
    // Preserve the failing node diagnostics when repeated private audits follow.
    if (result.violations.length) await writeFile(
      resolve(root, name + "-failed-" + Date.now() + ".json"),
      JSON.stringify(result.violations, null, 2), { mode: 0o600 },
    );
    if (process.env.SCENOGRAPHIST_PRIVATE_AUDIT_SCREENSHOTS !== "0")
      await page.screenshot({ path: resolve(root, name + ".png") });
  }
  // Public failures contain rule/counts, never private URLs, screenshots or HTML.
  expect
    .soft(
      result.violations.map((v) => ({
        id: v.id,
        impact: v.impact,
        nodes: v.nodes.length,
      })),
      name,
    )
    .toEqual([]);
}
const object: SceneObjectInput = {
  id: "platform-audit",
  parentId: null,
  name: "Acceptance platform",
  group: "set",
  role: "platform",
  kind: "platform",
  params: { deckThickness: 0.1 },
  position: { x: 0, y: 0.5, z: 0 },
  size: { width: 4, depth: 2, height: 1 },
  rotation: { x: 0, y: 0, z: 0 },
  status: "blockout",
  asset: null,
  material: "oak",
  notes: null,
  visible: true,
  locked: false,
};
for (const viewport of [
  { width: 1440, height: 900 },
  { width: 834, height: 1112 },
  { width: 390, height: 844 },
])
  test(`design contracts and accessible workflow boundaries at ${viewport.width}px`, async ({
    page,
    context,
  }, info) => {
    test.setTimeout(180000);
    await page.setViewportSize(viewport);
    await page.emulateMedia({ reducedMotion: "reduce" });
    // Independent scenes, one legitimate fixture owner; do not burst registrations.
    await fixtureOwner(context, "design-audit");
    const api = context.request;
    const project = await (
      await api.post("/api/projects", {
        data: {
          title: "Acceptance audit",
          category: "stage-design",
          chatType: "concept",
        },
      })
    ).json();
    let scene = await (
      await api.post(`/api/projects/${project.id}/scenes`, {
        data: { title: "Acceptance audit scene" },
      })
    ).json();
    const edited = await api.post(`/api/scenes/${scene.id}/ops`, {
      data: {
        baseRevision: scene.revision,
        ops: [
          { type: "add", object },
          {
            type: "set scene setting",
            key: "parts-materials",
            value: {
              locked: false,
              materials: [
                {
                  id: "oak",
                  name: "Oak",
                  color: "#a07850",
                  roughness: 0.7,
                  metalness: 0,
                },
                {
                  id: "steel",
                  name: "Steel",
                  color: "#8899aa",
                  roughness: 0.2,
                  metalness: 1,
                },
              ],
            },
          },
        ],
      },
    });
    expect(edited.status()).toBe(200);
    scene = await edited.json();
    await page.goto(`/studio/${scene.id}`);
    await expect(
      page.getByRole("heading", { name: scene.title, exact: true }),
    ).toBeVisible();
    const colors = await page.evaluate(async () => {
      const faces = await Promise.all([
        document.fonts.load('12.5px "JetBrains Mono"'),
        document.fonts.load('24px "Instrument Serif"'),
      ]);
      const tokens = [
        "background",
        "card",
        "foreground",
        "secondary-foreground",
        "muted-foreground",
        "primary",
      ];
      const values = tokens.map((token) => {
        const el = document.createElement("span");
        el.style.color = `hsl(var(--${token}))`;
        document.body.append(el);
        const color = getComputedStyle(el).color;
        el.remove();
        return color;
      });
      return {
        values,
        bodyFont: getComputedStyle(document.body).fontFamily,
        fonts: faces.map(
          (loaded) =>
            loaded.length > 0 &&
            loaded.every((face) => face.status === "loaded"),
        ),
      };
    });
    expect(colors.values).toEqual([
      "rgb(7, 9, 11)",
      "rgb(10, 13, 16)",
      "rgb(230, 233, 236)",
      "rgb(164, 171, 179)",
      "rgb(141, 149, 158)",
      "rgb(83, 247, 204)",
    ]);
    expect(colors.bodyFont).toContain("JetBrains Mono");
    expect(colors.fonts).toEqual([true, true]);
    for (const name of ["Share", "Export", /^\+ New scene/]) {
      const box = await page
        .getByRole("button", { name, exact: typeof name === "string" })
        .boundingBox();
      expect(box, `${name} has visible geometry`).not.toBeNull();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width);
    }
    await page.getByRole("button", { name: "Dress 2", exact: true }).click();
    if (viewport.width < 1024)
      await page.getByRole("button", { name: "Outliner", exact: true }).click();
    await page.getByRole("button", { name: object.name, exact: true }).click();
    if (viewport.width < 1024)
      await page
        .getByRole("button", { name: "Inspector", exact: true })
        .click();
    await expect(page.getByLabel("Name", { exact: true })).toHaveValue(
      object.name,
    );
    await audit(page, `inspector-${viewport.width}`);
    if (viewport.width < 1024)
      await page.getByRole("button", { name: "Viewport", exact: true }).click();
    await expect(
      page.getByLabel("Scene viewport").locator("canvas"),
    ).toBeVisible();
    // The scene comes first (#156), then the budget bar, then the Dress note, at
    // every width, so no button covers the bar or the viewport's controls.
    const budget = await page.getByLabel("Scene budget").boundingBox();
    const note = await page
      .getByRole("note", { name: "Nothing dressed yet" })
      .boundingBox();
    const scenery = await page.getByLabel("Scene viewport").boundingBox();
    const rail = await page.getByTestId("command-rail").boundingBox();
    expect(budget && note && scenery && rail).toBeTruthy();
    expect(note!.y).toBeGreaterThanOrEqual(budget!.y + budget!.height);
    expect(budget!.y).toBeGreaterThanOrEqual(scenery!.y + scenery!.height);
    expect(note!.y + note!.height).toBeLessThanOrEqual(rail!.y);
    await audit(page, `viewport-${viewport.width}`);
    await page.getByRole("button", { name: "Materials", exact: true }).click();
    const palette = page.getByRole("region", { name: "Material palette" });
    await expect(palette.getByText("Oak", { exact: true })).toBeVisible();
    await palette
      .getByRole("button", { name: "Replace", exact: true })
      .first()
      .click();
    await expect(
      page.getByRole("dialog", { name: "Replace material", exact: true }),
    ).toBeVisible();
    await audit(page, `material-preview-${viewport.width}`);
    await page
      .getByRole("dialog", { name: "Replace material", exact: true })
      .getByRole("button", { name: "Cancel", exact: true })
      .click();
    await expect(page.getByRole("dialog", { name: "Replace material", exact: true })).toHaveCount(0);
    await page
      .getByRole("button", { name: "Build sheet", exact: true })
      .click();
    await expect(page.getByTestId("build-sheet")).toBeVisible();
    await audit(page, `build-sheet-${viewport.width}`);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("build-sheet")).toHaveCount(0);
    await page.getByRole("button", { name: "Export", exact: true }).click();
    await expect(
      page.getByRole("dialog", { name: "Export", exact: true }),
    ).toBeVisible();
    await page.getByTestId("pack-stage").click();
    // File detail sits under Check files in the Export sheet (#140).
    await page.getByText("Check files", { exact: true }).click();
    await expect(page.getByTestId("export-file-tree")).toBeVisible();
    await audit(page, `export-${viewport.width}`);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "Export", exact: true })).toHaveCount(0);
    await page.evaluate(() => {
      if (document.activeElement instanceof HTMLElement)
        document.activeElement.blur();
    });
    await page.keyboard.press("ControlOrMeta+k");
    await expect(
      page.getByRole("dialog", { name: "Commands", exact: true }),
    ).toBeVisible();
    await expect(page.getByPlaceholder("Find a command")).toBeFocused();
    await audit(page, `commands-${viewport.width}`);
    await page.keyboard.press("Escape");
    await expect(
      page.getByRole("dialog", { name: "Commands", exact: true }),
    ).toHaveCount(0);
    await page.keyboard.press("?");
    await expect(
      page.getByRole("dialog", { name: "Keyboard shortcuts", exact: true }),
    ).toBeVisible();
    await expect(page.getByPlaceholder("Keyboard shortcuts")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(
      page.getByRole("dialog", { name: "Keyboard shortcuts", exact: true }),
    ).toHaveCount(0);
    const saved = await api.post(`/api/scenes/${scene.id}/takes`, {
      data: { name: "Acceptance review" },
    });
    expect(saved.status()).toBe(201);
    await page.getByRole("button", { name: "Share", exact: true }).click();
    await page.getByTestId("share-create").click();
    const link = page.getByLabel("Created review link");
    await expect(link).toHaveValue(/\/review\//);
    const reviewUrl = await link.inputValue();
    await page.keyboard.press("Escape");
    const guest = await context
      .browser()!
      .newContext({ viewport, reducedMotion: "reduce" });
    const review = await guest.newPage();
    await review.goto(reviewUrl);
    await expect(
      review.getByRole("heading", { name: scene.title, exact: true }),
    ).toBeVisible();
    await expect(
      review.getByLabel("Scene viewport").locator("canvas"),
    ).toBeVisible();
    await audit(review, `review-${viewport.width}`);
    expect(
      await review.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await guest.close();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  });
