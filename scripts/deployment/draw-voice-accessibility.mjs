/**
 * Read-only Chrome accessibility check against a served Scenographist build:
 * sketching and speaking a brief in New scene, which the old Draw and Voice
 * addresses open (#155).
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

/** The board slides in over the brief: wait until it has stopped moving. */
async function settled(locator) {
  let box = await locator.boundingBox();
  for (let i = 0; i < 40; i++) {
    await new Promise(resolve => setTimeout(resolve, 100));
    const next = await locator.boundingBox();
    if (box && next && box.x === next.x && box.y === next.y && box.width === next.width && box.height === next.height) return next;
    box = next;
  }
  throw new Error("The sketch board did not come to rest");
}

/** `/draw` opens New scene with the sketch board over the brief (#155). */
async function checkDraw(page, writes) {
  const board = page.getByRole("dialog", { name: "Draw a reference", exact: true });
  const rail = page.locator(drawRail);
  const canvas = page.getByLabel("Drawing canvas", { exact: true });
  await expect(canvas).toBeVisible();
  const idle = await axButtons(page, drawRail);
  assert.deepEqual(idle.map(button => button.name), expectedDrawNames);
  assert.equal(idle.find(button => button.name === "Pen tool")?.pressed, "true");
  const add = board.getByRole("button", { name: "Add to brief", exact: true });
  await expect(add).toBeDisabled();
  await expect(board.getByRole("button", { name: "Cancel", exact: true })).toBeEnabled();

  const button = name => rail.getByRole("button", { name, exact: true });
  await button("Eraser tool").press("Enter");
  const eraserSelected = await axButtons(page, drawRail);
  assert.deepEqual(eraserSelected.filter(control => control.pressed === "true").map(control => control.name), ["Eraser tool"]);
  await button("Pen tool").press("Space");

  const box = await settled(canvas);
  const y = box.y + box.height * 0.35;
  await page.mouse.move(box.x + box.width * 0.25, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.6, y, { steps: 6 });
  await page.mouse.up();
  const undo = button("Undo"), redo = button("Redo");
  await expect(undo).toBeEnabled();
  await expect(add).toBeEnabled();
  await undo.press("Enter");
  await expect(undo).toBeDisabled();
  await expect(add).toBeDisabled();
  await expect(redo).toBeEnabled();
  await redo.press("Enter");
  await expect(redo).toBeDisabled();
  await expect(undo).toBeEnabled();
  assert.deepEqual(writes, [], "Opening the board and drawing must send nothing");
  return { idle, eraserSelected, keyboardUndoRedo: "passed after a synthetic pointer stroke", addToBrief: "disabled until there is a stroke" };
}

const briefTools = '[data-testid="brief-tools"]';

/** `/voice` opens New scene on the brief, with Voice in focus (#155). */
async function checkSpeak(page, writes) {
  const sheet = page.getByRole("dialog", { name: "New scene", exact: true });
  const brief = sheet.getByRole("textbox", { name: "Design brief or script page", exact: true });
  const tools = sheet.locator(briefTools), status = sheet.getByTestId("brief-speech");
  const speak = tools.getByRole("button", { name: "Voice", exact: true });
  await expect(brief).toBeVisible();
  await expect(speak).toBeFocused();
  const idle = await axButtons(page, briefTools);
  assert.deepEqual(idle.map(button => button.name), ["Voice", "Draw", "Use sample", "Clear"]);
  assert.ok(idle.find(button => button.name === "Clear")?.disabled, "Chrome did not expose Clear as disabled on an empty brief");

  await speak.press("Space");
  // The first press says where speech goes, and listening waits for an answer.
  const start = page.getByRole("alertdialog", { name: "Where your speech goes", exact: true }).getByRole("button", { name: "Start listening", exact: true });
  await expect(start).toBeFocused();
  await expect(page.getByTestId("brief-speech")).toHaveText("");
  await start.press("Space");
  await expect(status).toContainText("Listening");
  const recording = await axButtons(page, briefTools);
  const stop = tools.getByRole("button", { name: "Stop", exact: true });
  await expect(stop).toBeFocused();
  // The name is the next action; a pressed state beside it would read "Stop, pressed".
  assert.deepEqual(recording.map(button => [button.name, button.pressed]), [["Stop", undefined], ["Draw", undefined], ["Use sample", undefined], ["Clear", undefined]]);
  await stop.press("Space");
  await expect(speak).toBeFocused();
  await expect(status).toContainText("Stopped.");

  const draft = "Synthetic stage brief";
  await brief.pressSequentially(draft);
  await expect(brief).toHaveValue(draft);
  assert.deepEqual(writes, [], "Speaking, stopping and typing a brief must send nothing");
  return { idle, recording, typedBrief: "kept after a recording, with nothing sent" };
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

    // Nothing here may write: every request that is not a read is recorded and stopped.
    const writes = [];
    await context.route("**/*", async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== origin) return route.abort();
      if (request.method() !== "GET") {
        writes.push(`${request.method()} ${url.pathname}`);
        return route.abort();
      }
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
      writes.length = 0;
      const page = await context.newPage();
      await page.setViewportSize(viewport);
      await openBuildPage(page, origin, "/draw", manifest);
      const sketch = await checkDraw(page, writes);
      await openBuildPage(page, origin, "/voice", manifest);
      const speak = await checkSpeak(page, writes);
      viewports.push({ ...viewport, sketch, speak });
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
