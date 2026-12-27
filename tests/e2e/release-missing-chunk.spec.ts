import { expect, test, type Page } from "@playwright/test";
import { fixtureOwner } from "./fixture-auth";

test.use({ screenshot: "off", trace: "off" });

async function recoverRoute(page: Page, path: string, module: "studio" | "review") {
  const chunk = new RegExp(`/assets/${module}-[^/]+\\.js$`, "i");
  let refused = 0;
  let navigations = 0;
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame()) navigations++;
  });
  await page.route(chunk, async (route) => {
    refused++;
    await route.abort("failed");
  });
  await page.goto(path);
  await expect(page.getByRole("heading", { name: "This view could not load" })).toBeVisible();
  expect(refused).toBeGreaterThan(0);
  expect(navigations).toBe(1);
  await page.unroute(chunk);
  await expect(page.getByRole("button", { name: "Reload page" })).toBeVisible();
  await Promise.all([
    page.waitForEvent("framenavigated", { predicate: (frame) => frame === page.mainFrame() }),
    page.getByRole("button", { name: "Reload page" }).click(),
  ]);
  await expect(page.getByRole("heading", { name: "This view could not load" })).toHaveCount(0);
  expect(navigations).toBe(2);
}

test("missing Studio and Review chunks hold the tab until an explicit reload", async ({ context, page, browser, baseURL }) => {
  await fixtureOwner(context, "release-chunk");
  const projectResponse = await context.request.post("/api/projects", {
    data: { title: "Release fixture", category: "stage-design", chatType: "concept" },
  });
  expect(projectResponse.status()).toBe(201);
  const project = await projectResponse.json();
  const sceneResponse = await context.request.post(`/api/projects/${project.id}/scenes`, {
    data: { title: "Release fixture scene" },
  });
  expect(sceneResponse.ok()).toBe(true);
  const scene = await sceneResponse.json();
  const draftUrl = `/api/projects/${project.id}/brief-draft`;
  const draft = {
    baseVersion: 0, mutationId: "mut-release-fixture",
    brief: "Synthetic release fixture saved before changing the client build.",
    discipline: "stage", fields: {}, references: [],
  };
  const saved = await context.request.put(draftUrl, { data: draft });
  expect(saved.ok()).toBe(true);

  await recoverRoute(page, `/studio/${scene.id}`, "studio");
  await expect(page.getByLabel("Scene viewport").first()).toBeVisible();
  const replay = await context.request.put(draftUrl, { data: draft });
  expect(replay.ok()).toBe(true);
  expect(await replay.json()).toMatchObject({ replayed: true, draft: { version: 1, brief: draft.brief } });
  expect(await (await context.request.get(draftUrl)).json()).toMatchObject({ version: 1, brief: draft.brief });

  const created = await context.request.post(`/api/scenes/${scene.id}/review-links`, { data: { access: "view" } });
  expect(created.status()).toBe(201);
  const { token } = await created.json();
  const anonymous = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 } });
  try {
    const review = await anonymous.newPage();
    await recoverRoute(review, `/review/${token}`, "review");
    await expect(review.getByRole("heading", { name: scene.title, exact: true })).toBeVisible();
  } finally {
    await anonymous.close();
  }
});

test("a missing page file leaves the other pages usable without a reload", async ({ context, page }) => {
  await fixtureOwner(context, "release-chunk-others");
  await page.route(/\/assets\/tasks-[^/]+\.js$/i, (route) => route.abort("failed"));
  await page.goto("/tasks");
  const failed = page.getByRole("heading", { name: "This view could not load" });
  await expect(failed).toBeVisible();
  await page.evaluate(() => { (window as unknown as { sameTab?: boolean }).sameTab = true; });
  await page.getByTestId("link-logo").click();
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(failed).toHaveCount(0);
  await expect(page.getByRole("main")).toBeVisible();
  await page.goBack();
  await expect(failed).toBeVisible();
  await expect(page.getByRole("button", { name: "Reload page" })).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { sameTab?: boolean }).sameTab)).toBe(true);
});

test("missing parts of a page say so in their place, and the app stays", async ({ context, page }) => {
  await fixtureOwner(context, "release-chunk-parts");
  await page.route(/\/assets\/(draw|workflow-search)-[^/]+\.js$/i, (route) => route.abort("failed"));
  await page.goto("/dashboard");
  await page.getByRole("button", { name: /Open commands/ }).press("Enter");
  await page.getByRole("dialog", { name: "Commands" }).getByRole("combobox").fill("Find a task");
  await page.keyboard.press("Enter");
  const search = page.getByRole("dialog", { name: "Find a task" });
  await expect(search.getByRole("alert")).toContainText("Task search could not load");
  await search.getByRole("button", { name: "Close" }).first().click();
  await expect(search).toHaveCount(0);

  // This address opens New scene on the brief.
  await page.goto("/voice");
  const brief = page.getByRole("textbox", { name: "Design brief or script page" });
  await brief.fill("A bare black-box stage.");
  await page.getByTestId("button-brief-sketch").click();
  const board = page.getByTestId("brief-sketch");
  await expect(board.getByRole("alert")).toContainText("What you wrote is still in the brief");
  await expect(board.getByRole("button", { name: "Reload page" })).toBeVisible();
  await board.getByRole("button", { name: "Back to the brief" }).click();
  await expect(board).toHaveCount(0);
  await expect(brief).toHaveValue("A bare black-box stage.");
});
