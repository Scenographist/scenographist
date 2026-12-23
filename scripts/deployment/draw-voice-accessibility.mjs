/**
 * Read-only Chrome accessibility check against a served Scenographist build.
 * node --import tsx scripts/deployment/draw-voice-accessibility.mjs <origin> [expected-build-id]
 */
import assert from "node:assert/strict";
import { chromium, expect } from "@playwright/test";
import { BUILD_FILE, describeShell, parseBuildManifest, sha256Hex } from "./build-manifest.ts";

const originArg = process.argv[2];
if (!originArg || process.argv.length > 4) {
  console.error("Usage: node --import tsx scripts/deployment/draw-voice-accessibility.mjs <origin> [expected-build-id]");
  process.exit(2);
}

function targetOrigin(value) {
  const url = new URL(value);
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.username || url.password || url.pathname !== "/" || url.search || url.hash ||
    (url.protocol !== "https:" && !(url.protocol === "http:" && loopback))) {
    throw new Error("Use an HTTPS origin or a local loopback HTTP origin");
  }
  return url.origin;
}

function shellMatches(response, manifest, html, path, origin) {
  assert.equal(response?.url(), origin + path, `Unexpected navigation for ${path}`);
  assert.equal(response?.status(), 200, `The ${path} shell was unavailable`);
  assert.deepEqual(describeShell(html), { mount: true, entry: manifest.entry, buildId: manifest.buildId }, `Build mismatch on ${path}`);
}

async function openBuildPage(page, origin, path, manifest) {
  const [entry, response] = await Promise.all([
    page.waitForResponse(res => res.url() === origin + manifest.entry && res.request().resourceType() === "script"),
    page.goto(origin + path, { waitUntil: "domcontentloaded" }),
  ]);
  assert.equal(entry.status(), 200, "The application entry script was unavailable");
  assert.equal(sha256Hex(await entry.body()), manifest.entrySha256, "The application entry script differs from the build manifest");
  shellMatches(response, manifest, await response.text(), path, origin);
}

async function axButtons(page, selector) {
  const session = await page.context().newCDPSession(page);
  try {
    const { root } = await session.send("DOM.getDocument", { depth: 0 });
    const { nodeId } = await session.send("DOM.querySelector", { nodeId: root.nodeId, selector });
    assert.ok(nodeId, `Chrome could not find ${selector}`);
    const { nodes } = await session.send("Accessibility.queryAXTree", { nodeId, role: "button" });
    const buttons = nodes.filter(node => !node.ignored).map(node => {
      const props = Object.fromEntries((node.properties ?? []).map(prop => [prop.name, prop.value?.value]));
      return { name: String(node.name?.value ?? "").trim(), disabled: props.disabled === true,
        ...(props.pressed !== undefined ? { pressed: String(props.pressed) } : {}) };
    });
    assert.ok(buttons.length > 0 && buttons.every(button => button.name), `${selector} exposes an unnamed button or no buttons`);
    assert.equal(new Set(buttons.map(button => button.name)).size, buttons.length, `${selector} exposes duplicate button names`);
    return buttons;
  } finally {
    await session.detach();
  }
}

const drawRail = '[data-testid="draw-tool-rail"]';
const expectedDrawNames = [
  "Select tool", "Pen tool", "Eraser tool", "Line tool", "Rectangle tool", "Circle tool",
  "Stroke colour: Black", "Stroke width: 3 px", "Undo", "Redo",
  "Download drawing as PNG to this device", "Clear drawing",
];

async function checkDraw(page) {
  const rail = page.locator(drawRail);
  const canvas = page.getByLabel("Drawing canvas", { exact: true });
  await expect(canvas).toBeVisible();
  const idle = await axButtons(page, drawRail);
  assert.deepEqual(idle.map(button => button.name), expectedDrawNames);
  assert.equal(idle.find(button => button.name === "Pen tool")?.pressed, "true");

  const button = name => rail.getByRole("button", { name, exact: true });
  await button("Eraser tool").press("Enter");
  const eraserSelected = await axButtons(page, drawRail);
  assert.deepEqual(eraserSelected.filter(control => control.pressed === "true").map(control => control.name), ["Eraser tool"]);
  await button("Pen tool").press("Space");

  const box = await canvas.boundingBox();
  assert.ok(box, "The Draw canvas has no visible bounds");
  const y = box.y + box.height * 0.35;
  await page.mouse.move(box.x + box.width * 0.25, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.6, y, { steps: 6 });
  await page.mouse.up();
  const undo = button("Undo"), redo = button("Redo");
  await expect(undo).toBeEnabled();
  await undo.press("Enter");
  await expect(undo).toBeDisabled();
  await expect(redo).toBeEnabled();
  await redo.press("Enter");
  await expect(redo).toBeDisabled();
  await expect(undo).toBeEnabled();
  return { idle, eraserSelected, keyboardUndoRedo: "passed after a synthetic pointer stroke" };
}

async function checkVoice(page, typedRequests) {
  const main = page.getByRole("main");
  const brief = main.getByRole("textbox", { name: "Scene brief" });
  const send = main.getByRole("button", { name: "Send", exact: true });
  const mic = main.getByRole("button", { name: "Start voice input", exact: true });
  await expect(brief).toBeVisible();
  await expect(send).toBeDisabled();
  const idle = await axButtons(page, "main");
  assert.ok(idle.some(button => button.name === "Send" && button.disabled), "Chrome did not expose disabled Send");

  await mic.press("Space");
  await expect(main.getByRole("status")).toContainText("Recording.");
  const recording = await axButtons(page, "main");
  const stop = main.getByRole("button", { name: "Stop recording", exact: true });
  await expect(stop).toBeFocused();
  assert.ok(recording.some(button => button.name === "Stop recording"));
  await stop.press("Space");
  await expect(mic).toBeFocused();
  await expect(main.getByRole("status")).toContainText("Recording stopped.");
  assert.equal(typedRequests.length, 0, "Starting or stopping the recorder must not send a brief");

  const draft = "Synthetic stage brief";
  await brief.pressSequentially(draft);
  await brief.press("Enter");
  await expect(page.getByText("Failed to create project. Please try again.").first()).toBeVisible();
  await expect(brief).toHaveValue(draft);
  assert.equal(typedRequests.length, 1, "The typed brief should submit exactly once to the fixture");
  assert.equal(typedRequests[0]?.title, draft, "The submitted fixture should contain the typed brief");
  return { idle, recording, keyboardTypedRecovery: "passed with a synthetic refusal" };
}

async function audit(origin, expectedBuildId) {
  const browser = await chromium.launch({
    ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {}),
    args: ["--enable-unsafe-swiftshader"],
  });
  try {
    const context = await browser.newContext({ serviceWorkers: "block" });
    context.setDefaultTimeout(15_000);
    const manifestResponse = await context.request.get(`${origin}/${BUILD_FILE}`, { maxRedirects: 0 });
    assert.equal(manifestResponse.status(), 200, "The public build manifest was unavailable");
    const manifest = parseBuildManifest(await manifestResponse.json());
    if (expectedBuildId) assert.equal(manifest.buildId, expectedBuildId, "The served build is not the requested build");

    const typedRequests = [];
    await context.route("**/*", async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== origin) return route.abort();
      if (request.method() === "POST" && url.pathname === "/api/projects") {
        typedRequests.push(request.postDataJSON());
        return route.fulfill({ status: 503, json: { error: "Synthetic project refusal" } });
      }
      if (request.method() !== "GET") return route.abort();
      if (url.pathname === "/api/auth/user") {
        return route.fulfill({ json: { id: "accessibility-fixture", email: "accessibility@example.test", firstName: "Accessibility" } });
      }
      if (url.pathname === "/api" || url.pathname.startsWith("/api/")) return route.fulfill({ json: [] });
      return route.continue();
    });
    await context.addInitScript(() => {
      // Simulate the browser's speech state without granting mic permission.
      delete window.webkitSpeechRecognition;
      window.SpeechRecognition = class {
        start() {}
        stop() { queueMicrotask(() => this.onend?.()); }
      };
    });
    const viewports = [];
    for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
      typedRequests.length = 0;
      const page = await context.newPage();
      await page.setViewportSize(viewport);
      await openBuildPage(page, origin, "/draw", manifest);
      const draw = await checkDraw(page);
      await openBuildPage(page, origin, "/voice", manifest);
      const voice = await checkVoice(page, typedRequests);
      viewports.push({ ...viewport, draw, voice });
      await page.close();
    }
    return { origin, observedAt: new Date().toISOString(), browser: browser.version(), build: manifest, session: "synthetic", viewports };
  } finally {
    await browser.close();
  }
}

try {
  console.log(JSON.stringify(await audit(targetOrigin(originArg), process.argv[3]), null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
