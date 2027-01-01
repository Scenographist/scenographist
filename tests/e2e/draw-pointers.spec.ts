import { expect, test, type CDPSession, type Page } from "@playwright/test";

// Full Chromium new-headless input path, not the separate minimal headless shell.
test.use({ channel: "chromium", isMobile: true, hasTouch: true, deviceScaleFactor: 2, screenshot: "off", trace: "off" });
test.beforeAll(async ({ browser }) => {
  console.log("Draw input runtime", { channel: "chromium", version: browser.version() });
});

test.afterEach(async ({ page }, info) => {
  if (info.status !== info.expectedStatus && !page.isClosed()) {
    // Only authored control IDs and native event scalars: no DOM, URLs or images.
    console.log("Draw input diagnostics", await page.evaluate(() => ({
      controls: (window as any).drawControlEvents, pointers: (window as any).drawEvents,
      probe: (window as any).probe, probeTimes: (window as any).probeTimes, globalClicks: (window as any).drawGlobalClicks,
      focused: document.hasFocus(), visibility: document.visibilityState,
      activeTag: document.activeElement?.tagName,
    })));
  }
});
// Use CDP's default primary contact (also used by Playwright taps) throughout.
type Input = "touch" | "pen" | "mouse";
type Point = [number, number];
const path: Point[] = [[.15, .2], [.23, .3], [.31, .4], [.4, .35], [.48, .5], [.56, .6], [.64, .55], [.72, .65], [.8, .75]];

async function openDraw(page: Page, width: number) {
  await page.setViewportSize({ width, height: 844 });
  // Authored read-only shell data. Generation must never be submitted by these tests.
  await page.route("**/api/**", route => {
    if (route.request().method() !== "GET") throw new Error("Unexpected write from Draw fixture");
    const url = new URL(route.request().url());
    // A list asked for by the page answers with an empty page, as the server does.
    return route.fulfill({ json: url.pathname === "/api/auth/user"
      ? { id: "draw-fixture", email: "draw@scenographist.test", firstName: "Draw" }
      : url.searchParams.has("limit") ? { items: [], next: null, total: 0, formats: [] } : [] });
  });
  await page.goto("/draw");
  await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width);
  await expect(page.getByTestId("canvas-drawing")).toBeVisible();
  await expect(page.getByTestId("button-use-sketch")).toBeDisabled();
  await page.evaluate(() => {
    const canvas = document.querySelector("canvas")!;
    (window as any).drawEvents = [];
    (window as any).drawControlEvents = [];
    (window as any).drawGlobalClicks = [];
    (window as any).drawTouchStarts = [];
    document.addEventListener("touchstart", e => (window as any).drawTouchStarts.push({
      target: (e.target as HTMLElement).dataset?.testid, prevented: e.defaultPrevented, trusted: e.isTrusted,
    }));
    document.addEventListener("click", e => (window as any).drawGlobalClicks.push({
      tag: (e.target as Element).tagName, target: (e.target as HTMLElement).dataset?.testid,
      trusted: e.isTrusted, pointerType: (e as PointerEvent).pointerType,
    }), true);
    for (const type of ["pointerdown", "pointerup", "click"]) document.addEventListener(type, event => {
      const e = event as PointerEvent, target = (event.target as Element).closest("button");
      if (target?.dataset.testid) (window as any).drawControlEvents.push({ type, target: target.dataset.testid,
        pointerType: e.pointerType, id: e.pointerId, trusted: e.isTrusted, time: e.timeStamp,
        x: e.clientX, y: e.clientY, pressure: e.pressure });
    }, true);
    // Observe native commands without replacing rendering. Resizes may change
    // raster antialiasing, but must never change the document's vector geometry.
    const ctx = canvas.getContext("2d")!;
    (window as any).drawCommands = [];
    const fill = ctx.fillRect.bind(ctx);
    ctx.fillRect = (x, y, w, h) => { (window as any).drawCommands = []; fill(x, y, w, h); };
    for (const method of ["beginPath", "moveTo", "lineTo", "stroke", "strokeRect", "arc"] as const) {
      const original = ctx[method];
      (ctx as any)[method] = (...args: number[]) => {
        (window as any).drawCommands.push([method, ...args, ctx.strokeStyle, ctx.lineWidth]);
        return Reflect.apply(original, ctx, args);
      };
    }
    for (const type of ["pointerdown", "pointermove", "pointerup", "pointercancel", "lostpointercapture"]) {
      canvas.addEventListener(type, event => {
        const e = event as PointerEvent;
        (window as any).drawEvents.push({ type, pointerType: e.pointerType, trusted: e.isTrusted,
          id: e.pointerId, captured: canvas.hasPointerCapture(e.pointerId), time: e.timeStamp });
      });
    }
  });
}

async function coordinates(page: Page, points: Point[]) {
  await page.bringToFront();
  const canvas = page.getByTestId("canvas-drawing");
  // Raw CDP bypasses locator actionability. Wait for the actual surface to be
  // visible/stable before gesture start, when the browser latches touch-action.
  await expect(canvas).toBeVisible();
  await canvas.scrollIntoViewIfNeeded();
  // Request a presented surface before raw touch as well as DOM layout. Discard this
  // in-memory frame; never attach/save it or include it in public diagnostics.
  await canvas.screenshot({ caret: "initial" });
  const box = (await canvas.boundingBox())!;
  return points.map(([x, y]) => ({ x: box.x + x * box.width, y: box.y + y * box.height }));
}

async function pointer(cdp: CDPSession, input: Input, type: "down" | "move" | "up" | "cancel", point: { x: number; y: number }) {
  if (input === "touch") {
    await cdp.send("Input.dispatchTouchEvent", {
      type: { down: "touchStart", move: "touchMove", up: "touchEnd", cancel: "touchCancel" }[type] as "touchStart" | "touchMove" | "touchEnd" | "touchCancel",
      touchPoints: type === "up" || type === "cancel" ? [] : [{ ...point, id: 0, radiusX: 1, radiusY: 1, force: .5 }],
    });
  } else {
    if (type === "cancel") throw new Error("Use touchCancel or lost capture for cancellation");
    await cdp.send("Input.dispatchMouseEvent", { type: { down: "mousePressed", move: "mouseMoved", up: "mouseReleased" }[type] as "mousePressed" | "mouseMoved" | "mouseReleased",
      ...point, button: "left", buttons: type === "up" ? 0 : 1, clickCount: type === "move" ? 0 : 1,
      pointerType: input, force: input === "pen" && type !== "up" ? .5 : 0 });
  }
}

async function stroke(page: Page, cdp: CDPSession, input: Input, points = path) {
  const positions = await coordinates(page, points);
  await pointer(cdp, input, "down", positions[0]);
  for (const p of positions.slice(1)) {
    // Deliver authored samples on rendered frames, as coalesced hardware input
    // would be delivered, rather than an unconstrained high-velocity CDP burst.
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
    await pointer(cdp, input, "move", p);
  }
  await pointer(cdp, input, "up", positions.at(-1)!);
  if (input === "touch") expect(await page.evaluate(() => (window as any).drawTouchStarts.filter((e: any) =>
    e.target === "canvas-drawing").at(-1))).toEqual({ target: "canvas-drawing", prevented: true, trusted: true });
}

async function tapControl(page: Page, cdp: CDPSession, id: string) {
  const control = page.getByTestId(id);
  await expect(control).toBeEnabled();
  await control.scrollIntoViewIfNeeded();
  await control.screenshot({ caret: "initial" });
  const clicks = await page.evaluate(id => (window as any).drawControlEvents.filter((e: any) =>
    e.target === id && e.type === "click" && e.trusted).length, id);
  // One raw input session for the stroke and later taps, representing one
  // physical touchscreen. Do not mix a second automation session's touch state.
  const box = (await control.boundingBox())!;
  const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await pointer(cdp, "touch", "down", point);
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
  await pointer(cdp, "touch", "up", point);
  await expect.poll(() => page.evaluate(id => (window as any).drawControlEvents.filter((e: any) =>
    e.target === id && e.type === "click" && e.trusted).length, id)).toBe(clicks + 1);
  expect(await page.evaluate(id => (window as any).drawTouchStarts.filter((e: any) => e.target === id).at(-1), id))
    .toEqual({ target: id, prevented: false, trusted: true });
  const contacts = await page.evaluate(id => (window as any).drawControlEvents.filter((e: any) =>
    e.target === id && e.type !== "click").slice(-2), id);
  expect(contacts.map((e: any) => [e.type, e.pointerType, e.trusted]))
    .toEqual([["pointerdown", "touch", true], ["pointerup", "touch", true]]);
}

async function pixels(page: Page) {
  return page.getByTestId("canvas-drawing").evaluate((element) => {
    const c = element as HTMLCanvasElement, ctx = c.getContext("2d")!;
    const data = ctx.getImageData(0, 0, c.width, c.height).data;
    let ink = 0, hash = 2166136261, left = c.width, right = -1, top = c.height, bottom = -1;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] < 128 && data[i + 1] < 128 && data[i + 2] < 128 && data[i + 3]) {
        ink++;
        const x = (i / 4) % c.width, y = Math.floor(i / 4 / c.width);
        left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y);
      }
      for (let j = 0; j < 4; j++) hash = Math.imul(hash ^ data[i + j], 16777619) >>> 0;
    }
    return { ink, hash, width: c.width, height: c.height, bounds: [left, top, right, bottom], commands: (window as any).drawCommands };
  });
}

async function expectSameGeometry(page: Page, before: Awaited<ReturnType<typeof pixels>>) {
  const after = await pixels(page);
  expect([after.width, after.height]).toEqual([before.width, before.height]);
  expect(after.ink).toBeGreaterThan(100);
  expect(after.commands).toEqual(before.commands);
  for (let i = 0; i < 4; i++) expect(Math.abs(after.bounds[i] - before.bounds[i])).toBeLessThanOrEqual(2);
}

async function expectFits(page: Page) {
  const viewport = page.viewportSize()!;
  // A mobile context must not silently render a wider, scaled desktop layout.
  await expect.poll(() => page.evaluate(() => innerWidth)).toBe(viewport.width);
  await expect.poll(() => page.getByTestId("canvas-drawing").evaluate(el => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.left >= 0 && r.top >= 0 &&
      r.right <= innerWidth && r.bottom <= innerHeight;
  })).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}

test("phone input driver activates an independent plain button after a captured stroke", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 });
  await page.setContent(`<meta name="viewport" content="width=device-width,initial-scale=1">
    <canvas data-testid="canvas-drawing" width="800" height="600" style="display:block;width:200px;height:150px;touch-action:none"></canvas>
    <button data-testid="probe" style="width:80px;height:36px">Undo probe</button>`);
  await expect.poll(() => page.evaluate(() => innerWidth)).toBe(320);
  await page.evaluate(() => {
    const canvas = document.querySelector("canvas")!;
    canvas.addEventListener("pointerdown", e => canvas.setPointerCapture((e as PointerEvent).pointerId));
    // The same canvas-local native gesture policy, independent of Draw/React.
    for (const type of ["touchstart", "touchmove"]) canvas.addEventListener(type, e => e.preventDefault(), { passive: false });
    (window as any).probe = [];
    (window as any).probeTimes = [];
    (window as any).drawGlobalClicks = [];
    (window as any).drawTouchStarts = [];
    document.addEventListener("touchstart", e => (window as any).drawTouchStarts.push({
      target: (e.target as HTMLElement).dataset?.testid, prevented: e.defaultPrevented, trusted: e.isTrusted,
    }));
    document.addEventListener("click", e => (window as any).drawGlobalClicks.push({
      tag: (e.target as Element).tagName, target: (e.target as HTMLElement).dataset?.testid,
      trusted: e.isTrusted, pointerType: (e as PointerEvent).pointerType,
    }), true);
    for (const type of ["pointerdown", "pointerup", "click"]) document.querySelector("button")!.addEventListener(type, e => {
      (window as any).probe.push([type, (e as PointerEvent).pointerType, e.isTrusted]);
      (window as any).probeTimes.push(e.timeStamp);
    });
  });
  const cdp = await page.context().newCDPSession(page);
  const records: Record<string, number> = {};
  cdp.on("Tracing.dataCollected", ({ value }) => {
    for (const event of value) {
      const name = event.name as string;
      if (!/^(EventDispatch|InputLatency|InputRouter|Touch|Gesture|Tap|Fling|FilterTapSuppression|NoActiveFling|SyntheticGesture|InputHandler|WebInputEvent)/.test(name)) continue;
      if (!/^[A-Za-z0-9_: .<>/()-]{1,140}$/.test(name)) continue;
      const args = event.args as unknown as { data?: { type?: unknown }; type?: unknown };
      const type = args?.data?.type ?? args?.type;
      const key = name + (typeof type === "string" && /^[A-Za-z_:-]{1,60}$/.test(type) ? `:${type}` : "");
      records[key] = (records[key] ?? 0) + 1;
    }
  });
  await cdp.send("Tracing.start", { categories: "input,latencyInfo,devtools.timeline", transferMode: "ReportEvents" });
  try {
    await stroke(page, cdp, "touch");
    await page.getByTestId("probe").screenshot({ caret: "initial" });
    const box = (await page.getByTestId("probe").boundingBox())!;
    const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await pointer(cdp, "touch", "down", point);
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
    await pointer(cdp, "touch", "up", point);
    await expect.poll(() => page.evaluate(() => (window as any).probe)).toEqual([
      ["pointerdown", "touch", true], ["pointerup", "touch", true], ["click", "touch", true],
    ]);
  } finally {
    const complete = new Promise<void>(resolve => cdp.once("Tracing.tracingComplete", () => resolve()));
    await cdp.send("Tracing.end");
    await complete;
    console.log("Draw native input trace record counts", records);
  }
});

for (const width of [320, 390]) {
  test(`Draw board fits at ${width}px and rotation preserves its buffer`, async ({ page }) => {
    await openDraw(page, width);
    await expectFits(page);
    const cdp = await page.context().newCDPSession(page);
    await stroke(page, cdp, "mouse");
    const before = await pixels(page);
    expect(before.ink).toBeGreaterThan(100);
    await page.setViewportSize({ width: 844, height: width });
    await expectFits(page);
    await expectSameGeometry(page, before);
    await page.setViewportSize({ width, height: 844 });
    await expectFits(page);
    await expectSameGeometry(page, before);
  });

  for (const input of ["touch", "pen", "mouse"] as const) {
    test(`Draw ${input} enables Add to brief and retains the same stroke on rotation at ${width}px`, async ({ page }) => {
      await openDraw(page, width);
      const cdp = await page.context().newCDPSession(page);
      await stroke(page, cdp, input);
      await expect(page.getByTestId("button-use-sketch")).toBeEnabled();
      expect((await pixels(page)).ink).toBeGreaterThan(100);
      await expectFits(page);
      // Check the intended buffer point, not just a nonempty canvas. CSS size and DPR differ.
      expect(await page.getByTestId("canvas-drawing").evaluate((el, [x, y]) => {
        const c = el as HTMLCanvasElement;
        const data = c.getContext("2d")!.getImageData(Math.round(x * c.width) - 2, Math.round(y * c.height) - 2, 5, 5).data;
        return data.some((v, i) => i % 4 === 0 && v < 128);
      }, path[4])).toBe(true);
      const events = await page.evaluate(() => (window as any).drawEvents);
      expect(events.some((e: any) => e.type === "pointermove" && e.pointerType === input && e.trusted && e.captured)).toBe(true);
      const before = await pixels(page);
      await page.setViewportSize({ width: 844, height: width });
      await expectFits(page);
      await expectSameGeometry(page, before);
      await page.setViewportSize({ width, height: 844 });
      await expectFits(page);
      await expectSameGeometry(page, before);
      await tapControl(page, cdp, "button-undo");
      await expect(page.getByTestId("button-use-sketch")).toBeDisabled();
      expect((await pixels(page)).ink).toBe(0);
      await tapControl(page, cdp, "button-redo");
      await expect(page.getByTestId("button-use-sketch")).toBeEnabled();
    });
  }

  test(`Draw touch capture reaches all edges and undo/redo survive rotation at ${width}px`, async ({ page }) => {
    await openDraw(page, width);
    const cdp = await page.context().newCDPSession(page);
    for (const end of [[-.1, .5], [1.1, .5], [.5, -.1], [.5, 1.1]] as Point[]) {
      await stroke(page, cdp, "touch", [[.5, .5], end]);
    }
    const before = await pixels(page);
    expect(before.ink).toBeGreaterThan(1000);
    expect(await page.getByTestId("canvas-drawing").evaluate(el => {
      const c = el as HTMLCanvasElement, ctx = c.getContext("2d")!;
      return [[0, c.height / 2], [c.width - 1, c.height / 2], [c.width / 2, 0], [c.width / 2, c.height - 1]]
        .map(([x, y]) => ctx.getImageData(x, y, 1, 1).data[0] < 128);
    })).toEqual([true, true, true, true]);
    await page.setViewportSize({ width: 844, height: width });
    await expectFits(page);
    await expectSameGeometry(page, before);
    const rotated = await pixels(page);
    await tapControl(page, cdp, "button-undo");
    expect((await pixels(page)).ink).toBeLessThan(rotated.ink);
    await tapControl(page, cdp, "button-redo");
    await expectSameGeometry(page, before);
    expect(await page.getByTestId("canvas-drawing").evaluate(el => getComputedStyle(el).touchAction)).toBe("none");
    expect(await page.getByTestId("button-tool-pen").evaluate(el => getComputedStyle(el).touchAction)).not.toBe("none");
  });

  test(`Draw ignores a second contact without ending the primary stroke at ${width}px`, async ({ page }) => {
    await openDraw(page, width);
    const cdp = await page.context().newCDPSession(page);
    const points = await coordinates(page, path), palm = (await coordinates(page, [[.9, .05]]))[0];
    await pointer(cdp, "touch", "down", points[0]);
    await pointer(cdp, "touch", "move", points[1]);
    const primary = { ...points[1], id: 0, force: .5 };
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [primary, { ...palm, id: 1, force: .5 }] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [primary, { ...palm, x: palm.x - 10, id: 1, force: .5 }] });
    // CDP touchMove supplies the remaining active contacts; touchEnd ends the sequence.
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [primary] });
    await expect(page.getByTestId("button-use-sketch")).toBeDisabled();
    for (const p of points.slice(2)) await pointer(cdp, "touch", "move", p);
    await pointer(cdp, "touch", "up", points.at(-1)!);
    await expect(page.getByTestId("button-use-sketch")).toBeEnabled();
    const result = await pixels(page);
    expect(result.bounds[1]).toBeGreaterThan(100); // No stroke to the secondary contact at 5% height.
    expect(await page.evaluate(() => (window as any).drawEvents.filter((e: any) => e.type === "pointerdown" && e.trusted).length)).toBe(2);
    await tapControl(page, cdp, "button-undo");
    expect((await pixels(page)).ink).toBe(0); // Exactly one committed action.
  });

  test(`Draw cancels incomplete touch and lost capture without corrupting history at ${width}px`, async ({ page }) => {
    await openDraw(page, width);
    const cdp = await page.context().newCDPSession(page);
    const points = await coordinates(page, path);
    await pointer(cdp, "touch", "down", points[0]);
    for (const p of points.slice(1)) await pointer(cdp, "touch", "move", p);
    expect((await pixels(page)).ink).toBeGreaterThan(0);
    await pointer(cdp, "touch", "cancel", points.at(-1)!);
    await expect(page.getByTestId("button-use-sketch")).toBeDisabled();
    expect((await pixels(page)).ink).toBe(0);
    await expect(page.getByTestId("button-undo")).toBeDisabled();
    await stroke(page, cdp, "pen");
    const completed = await pixels(page);
    await tapControl(page, cdp, "button-undo");
    await pointer(cdp, "mouse", "down", points[0]);
    await pointer(cdp, "mouse", "move", points[4]);
    await page.getByTestId("canvas-drawing").evaluate(el => {
      const events = (window as any).drawEvents;
      const id = events.filter((e: any) => e.type === "pointerdown").at(-1).id;
      (el as HTMLCanvasElement).releasePointerCapture(id);
    });
    await pointer(cdp, "mouse", "move", points[5]);
    await pointer(cdp, "mouse", "up", points[5]);
    expect((await pixels(page)).ink).toBe(0);
    await expect(page.getByTestId("button-use-sketch")).toBeDisabled();
    await tapControl(page, cdp, "button-redo");
    expect(await pixels(page)).toEqual(completed);
    // A resize during a live gesture cancels only the draft, never the committed stroke.
    await pointer(cdp, "touch", "down", points[0]);
    await pointer(cdp, "touch", "move", points[4]);
    await page.setViewportSize({ width: 844, height: width });
    await expectFits(page);
    await pointer(cdp, "touch", "up", points[4]);
    expect(await pixels(page)).toEqual(completed);
  });
}

test("Draw retains shape and eraser history through display resizing", async ({ page }) => {
  await openDraw(page, 390);
  const cdp = await page.context().newCDPSession(page);
  for (const tool of ["line", "rectangle", "circle"]) {
    await tapControl(page, cdp, `button-tool-${tool}`);
    await stroke(page, cdp, "touch", [[.3, .3], [.55, .55]]);
    const before = await pixels(page);
    expect(before.ink).toBeGreaterThan(100);
    await page.setViewportSize({ width: 844, height: 390 });
    await expectFits(page);
    await expectSameGeometry(page, before);
    await tapControl(page, cdp, "button-undo");
    expect((await pixels(page)).ink).toBe(0);
    await tapControl(page, cdp, "button-redo");
    await expectSameGeometry(page, before);
    await tapControl(page, cdp, "button-clear");
    await page.setViewportSize({ width: 390, height: 844 });
    await expectFits(page);
  }
  await tapControl(page, cdp, "button-tool-pen");
  await stroke(page, cdp, "touch");
  const ink = await pixels(page);
  await tapControl(page, cdp, "button-tool-eraser");
  await stroke(page, cdp, "touch");
  expect((await pixels(page)).ink).toBe(0);
  await tapControl(page, cdp, "button-undo");
  await expectSameGeometry(page, ink);
  await tapControl(page, cdp, "button-redo");
  expect((await pixels(page)).ink).toBe(0);
  await tapControl(page, cdp, "button-clear");
  await expect(page.getByTestId("button-redo")).toBeDisabled();
  await tapControl(page, cdp, "button-tool-select");
  await stroke(page, cdp, "mouse");
  await expect(page.getByTestId("button-use-sketch")).toBeDisabled();
});
