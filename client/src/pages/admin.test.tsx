// Operations console (#129): every state, against fixture responses in the
// shape of the /api/admin/* contract. No backend is involved.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import axe from "axe-core";
import { queryClient } from "@/lib/queryClient";
import { safeText } from "@/components/admin/api";
import App from "@/App";
import { answerPaged } from "@/test/paged-answer";

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;
Element.prototype.scrollIntoView ??= () => {};

// Synthetic fixtures: ids only, no people.
const me = (isSuperAdmin?: boolean) => ({
  id: "user-operator-1",
  email: "operator@example.test",
  firstName: "Fixture",
  subscriptionTier: "studio",
  ...(isSuperAdmin === undefined ? {} : { isSuperAdmin }),
});
const ago = (ms = 0) => new Date(Date.now() - ms).toISOString();
const ok = <T,>(data: T, over: object = {}) => ({ status: "ok", asOf: ago(), reason: null, data, ...over });

const sections = () => ({
  api: ok({
    windowMinutes: 60,
    requests: 1204,
    errors5xx: 3,
    errors4xx: 41,
    p50Ms: 87,
    maxMs: 2310,
    byRoute: [{ route: "GET /api/scenes/:id", requests: 640, errors5xx: 2, avgMs: 95 }],
    recentErrors: [
      { correlationId: "corr-aaa-111", route: "POST /api/scenes/:id/jobs", status: 502, at: "2026-12-08T09:58:00.000Z" },
      { correlationId: "corr-bbb-222", route: "GET /api/packages/:id", status: 500, at: "2026-12-08T09:41:00.000Z" },
    ],
  }),
  queue: ok({
    workloads: [
      { workload: "generation", queued: 7, running: 2, oldestQueuedSeconds: 185, failedLast24h: 4, succeededLast24h: 312, interruptedLast24h: 1, cancelledLast24h: 2, blockedLast24h: 0, retriedLast24h: 3, awaitingRetry: 1 },
      { workload: "export", queued: 0, running: 0, oldestQueuedSeconds: null, failedLast24h: 0, succeededLast24h: 28, interruptedLast24h: null, cancelledLast24h: 3, blockedLast24h: null, retriedLast24h: null, awaitingRetry: null },
    ],
  }),
  providers: ok({
    providers: [
      { id: "meshy", status: "ok", configured: true, reason: null, failedLast24h: 1, succeededLast24h: 120 },
      // An address must never reach the screen, whatever a field carries.
      { id: "sam3d", status: "unavailable", configured: false, reason: "API key missing; ask ops-contact@example.test", failedLast24h: null, succeededLast24h: null },
    ],
  }),
  usage: ok({ users: 512, newUsers7d: 19, scenes: 2048, jobsLast24h: 316, creditsLast24h: 940, creditsLast30d: 21500, tiers: { concept: 430, studio: 70, production: 12 } }),
  storage: ok({ d1: { ok: true, latencyMs: 12 }, r2: { ok: true, latencyMs: null } }),
  exports: ok({
    failedLast24h: 2,
    succeededLast24h: 28,
    cancelledLast24h: 3,
    queued: 1,
    oldestQueuedSeconds: 42,
    recentFailures: [{ packageId: "pkg-777", kind: "ifc", at: "2026-12-08T08:15:00.000Z" }],
  }),
  auth: ok({ signInsLast24h: 88, failedSignInsLast24h: 6, rateLimitedLast24h: 1, activeSessions: 143 }),
  connectors: ok({ activeTokens: 9, revokedTokens: 2, tokensUsedLast24h: 5, mcpErrorsLast24h: null }),
  capabilities: ok(
    {
      environment: "staging",
      checkedAt: ago(),
      counts: { available: 1, disabled: 1, unconfigured: 1, unavailable: 1 },
      providerRunsRead: true,
      capabilities: [
        { id: "billing.checkout", area: "billing", label: "Payment", state: "available", reason: "ok", since: null, provider: "stripe", missing: [] },
        { id: "billing.webhook", area: "billing", label: "Subscription sync", state: "unconfigured", reason: "setting_missing", since: null, provider: "stripe", missing: ["STRIPE_WEBHOOK_SECRET"] },
        { id: "generation.video", area: "generation", label: "Video generation", state: "disabled", reason: "not_offered", since: null, provider: null, missing: [] },
        { id: "generation.prompt.meshy", area: "generation", label: "3D generation from a prompt", state: "unavailable", reason: "provider_failing", since: "2026-12-08T08:15:00.000Z", provider: "meshy", missing: [] },
      ],
    },
    { status: "degraded", reason: "1 capability(ies) not configured in this environment; 1 capability(ies) unavailable: provider failing", sourceAsOf: "2026-12-08T08:15:00.000Z" },
  ),
});
type Sections = ReturnType<typeof sections>;
const overview = (over: Partial<Record<keyof Sections, unknown>> = {}) =>
  Response.json({ contractVersion: 3, generatedAt: ago(), sections: { ...sections(), ...over } }, { headers: { "x-correlation-id": "corr-overview" } });
const unavailable = (reason: string) => ({ status: "unavailable", asOf: ago(), reason });

let adminCalls: string[] = [];
let adminInits: (RequestInit | undefined)[] = [];
type Handler = (url: URL, call: number, init?: RequestInit) => Response | Promise<Response>;
function serve(admin: Handler, user: object | null = me(true)) {
  adminCalls = [];
  adminInits = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://console.test");
      if (url.pathname === "/api/auth/user")
        return user ? Response.json(user) : Response.json({ message: "Not authenticated" }, { status: 401 });
      if (url.pathname.startsWith("/api/admin/")) {
        adminCalls.push(`${init?.method ?? "GET"} ${url.pathname}${url.search}`.replace(/^GET /, ""));
        adminInits.push(init);
        return admin(url, adminCalls.length, init);
      }
      return answerPaged(String(input), () => Response.json([]));
    }),
  );
}
function open(path: string) {
  window.history.replaceState(null, "", path);
  return render(<App />);
}
const card = (id: string) => screen.findByTestId(`admin-section-${id}`);
const text = (el: Element) => el.textContent ?? "";
/** A card's text without its freshness line, whose timestamp is not a measurement. */
function figuresText(el: Element) {
  const copy = el.cloneNode(true) as Element;
  copy.querySelector("[data-testid=section-freshness]")?.remove();
  return text(copy);
}
function setVisibility(state: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
  document.dispatchEvent(new Event("visibilitychange"));
}

// App loads the console on first use. Load it once here, so that no test's wait
// includes compiling it: on a busy machine that alone can take longer than the wait.
beforeAll(() => import("@/pages/admin"), 60_000);
beforeEach(() => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }));
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete (document as unknown as Record<string, unknown>).visibilityState;
  window.history.replaceState(null, "", "/");
});

describe("navigation", () => {
  it.each([
    ["is missing", undefined],
    ["is false", false],
  ])("hides the Operations link and command when isSuperAdmin %s", async (_name, flag) => {
    serve(() => overview(), me(flag));
    open("/dashboard");
    // The rail and the workspace chooser offer Operations only to its operators.
    fireEvent.click(await screen.findByTestId("button-more"));
    await screen.findByTestId("link-render-queue");
    expect(screen.queryByTestId("link-operations")).toBeNull();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    fireEvent.click(screen.getByTestId("button-workspace-chooser"));
    // Listed with a lock and the role it needs, but never as a link.
    expect((await screen.findByTestId("workspace-operations-locked")).textContent).toContain("Admin role");
    expect(screen.queryByTestId("link-operations")).toBeNull();
    expect(screen.queryByTestId("link-workspace-operations")).toBeNull();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: /^Open commands/ }));
    await screen.findByText("Open Studio");
    expect(screen.queryByText("Open Operations")).toBeNull();
    expect(adminCalls).toEqual([]);
  });

  it("shows the Operations link and a palette command to a super admin", async () => {
    serve(() => overview(), me(true));
    open("/dashboard");
    fireEvent.click(await screen.findByTestId("button-workspace-chooser"));
    const link = await screen.findByTestId("link-workspace-operations");
    expect(text(link)).toBe("Operations");
    expect(link.getAttribute("href")).toBe("/admin");
    // Nothing is requested from the admin API until the console is opened.
    expect(adminCalls).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: /^Open commands/ }));
    fireEvent.click(await screen.findByText("Open Operations"));
    expect(await screen.findByRole("heading", { level: 1, name: "Operations" })).toBeTruthy();
    expect(window.location.pathname).toBe("/admin");
  });
});

describe("access denied", () => {
  it.each([401, 403, 404])("shows the denied state for HTTP %i, renders no data and does not retry", async (status) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    serve(() => Response.json({ error: "Forbidden", correlationId: "corr-denied" }, { status }), me(false));
    open("/admin");
    const denied = await screen.findByTestId("admin-denied");
    expect(text(denied)).toContain("You do not have operator access");
    expect(denied.getAttribute("role")).toBe("alert");
    expect(screen.queryByTestId("admin-sections")).toBeNull();
    expect(screen.queryByRole("navigation", { name: "Operations views" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Refresh" })).toBeNull();
    // Three auto-refresh periods later there is still exactly one request.
    await act(() => vi.advanceTimersByTimeAsync(185_000));
    expect(adminCalls).toEqual(["/api/admin/overview"]);
    expect(screen.getByTestId("admin-denied")).toBeTruthy();
  });

  it.each(["/admin/audit", "/admin/grants", "/admin/fleet", "/admin/incidents/corr-aaa-111"])("denies %s the same way", async (path) => {
    serve(() => Response.json({ error: "Forbidden" }, { status: 403 }), me(false));
    open(path);
    expect(text(await screen.findByTestId("admin-denied", {}, { timeout: 5_000 }))).toContain("You do not have operator access");
    expect(screen.queryByRole("table")).toBeNull();
    expect(adminCalls).toHaveLength(path === "/admin/fleet" ? 2 : 1);
  });
});

describe("Fleet", () => {
  const fleetMissing = (url: URL) => url.pathname === "/api/admin/fleet"
    ? Response.json({ error: "Not found" }, { status: 404 })
    : overview({ queue: ok(sections().queue.data, { asOf: ago(360_000) }) });

  it("separates stale D1 work from unavailable queue transport and GPU readings", async () => {
    serve(fleetMissing);
    open("/admin/fleet");
    const jobs = await screen.findByRole("region", { name: "D1 workload" }, { timeout: 5_000 });
    expect(within(jobs).getByText("Stale")).toBeTruthy();
    expect(within(jobs).getByText("7")).toBeTruthy();
    expect(within(jobs).getByText("nothing queued")).toBeTruthy();
    const transport = screen.getByRole("region", { name: "Cloudflare queue transport" });
    expect(within(transport).getByText("Unavailable")).toBeTruthy();
    expect(within(transport).queryByText("7")).toBeNull();
    expect(within(screen.getByRole("region", { name: "Worker capacity" })).getAllByText("not reported")).toHaveLength(4);
    expect(screen.getByText("Fleet telemetry is unavailable in this environment.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Fleet" }).getAttribute("aria-current")).toBe("page");
    expect(adminCalls).toEqual(expect.arrayContaining(["/api/admin/overview", "/api/admin/fleet"]));
  });

  it("recovers a missing workload report while keeping focus on Refresh fleet", async () => {
    let overviewReads = 0;
    serve((url) => {
      if (url.pathname === "/api/admin/fleet") return Response.json({ error: "Not found" }, { status: 404 });
      overviewReads += 1;
      return overviewReads === 1 ? overview({ queue: unavailable("Workload source unavailable") }) : overview();
    });
    open("/admin/fleet");
    expect(await screen.findByText("Workload source unavailable", {}, { timeout: 5_000 })).toBeTruthy();
    const refresh = screen.getByRole("button", { name: "Refresh fleet" });
    refresh.focus();
    fireEvent.click(refresh);
    await within(screen.getByRole("region", { name: "D1 workload" })).findByText("7", {}, { timeout: 5_000 });
    expect(document.activeElement).toBe(refresh);
    expect(adminCalls.filter((call) => call === "/api/admin/overview")).toHaveLength(2);
  });

  it("lists what the clean-up sweep did and a node stopped after failures", async () => {
    serve((url) => url.pathname === "/api/admin/fleet" ? Response.json({
      environment: "test", asOf: ago(), partial: false, pools: [],
      nodes: [{ id: "node-1", pool: "cloud", status: "online", lastSeen: ago(), slots: [], failing: true }],
      queue: { scope: "local-fixture", queued: 0, oldestWaitMs: null, multipleSlotsRequired: 0 },
      sweeps: [
        { at: Date.now(), action: "failed", resourceId: "orphan-disk", kind: "disk", reason: "provider request failed" },
        { at: Date.now(), action: "blocked", reason: "lease inventory unavailable" },
      ],
    }) : overview());
    const { container } = open("/admin/fleet");
    const list = await screen.findByRole("list", { name: "Clean-up" }, { timeout: 5_000 });
    expect(within(list).getAllByRole("listitem").map(item => item.textContent)).toEqual([
      expect.stringContaining("Could not remove disk orphan-disk · provider request failed"),
      expect.stringContaining("Clean-up stopped · lease inventory unavailable"),
    ]);
    expect(screen.getByText(/no new work after repeated failures/)).toBeTruthy();
    expect((await axe.run(container, { rules: { "color-contrast": { enabled: false } } })).violations).toEqual([]);
  });
});

describe("overview", () => {
  it("recovery check: runs only when asked, then shows counts, partial bounds and sample ids", async () => {
    const report = {
      status: "degraded",
      asOf: ago(),
      sourceAsOf: ago(),
      reason: "1 row(s) name an object R2 no longer holds; partial check: bound reached for R2 listing",
      data: {
        generatedAt: ago(),
        retries: { continuationsLast24h: 2, failedLast24h: 5 },
        deadLetters: { observable: true, last24h: 6, reason: "6 message(s) failed every delivery in the last 24 hours." },
        missing: [
          { source: "generation_jobs", rowsChecked: 200, rowsWithMissingObjects: 1, sample: ["job-lost"], truncated: false },
          { source: "export_files", rowsChecked: 3, rowsWithMissingObjects: 0, sample: [], truncated: false },
        ],
        orphans: { objectsListed: 5000, orphanedObjects: 0, orphanedOwners: [], truncated: true },
      },
    };
    serve((url) => (url.pathname === "/api/admin/recovery" ? Response.json(report) : overview()));
    open("/admin");
    const panel = await screen.findByTestId("admin-recovery");
    expect(panel.dataset.status).toBe("not-run");
    expect(adminCalls.filter((c) => c.startsWith("/api/admin/recovery"))).toHaveLength(0);
    fireEvent.click(within(panel).getByTestId("button-recovery-run"));
    await waitFor(() => expect(panel.dataset.status).toBe("degraded"));
    expect(adminCalls.filter((c) => c.startsWith("/api/admin/recovery"))).toHaveLength(1);
    const figures = figuresText(panel);
    expect(figures).toContain("Generation outputs missing1 of 200 checked");
    expect(figures).toContain("Objects with no row0 of 5,000 listed, partial");
    expect(figures).toContain("Dead letters, 24 h6");
    expect(text(within(panel).getByTestId("recovery-reason"))).toContain("partial check");
    expect(text(within(panel).getByTestId("recovery-sample"))).toContain("job-lost");
  });

  it("recovery check: an unavailable report shows its reason and no figures", async () => {
    serve((url) =>
      url.pathname === "/api/admin/recovery"
        ? Response.json({ status: "unavailable", asOf: ago(), sourceAsOf: null, reason: "source query failed" })
        : overview(),
    );
    open("/admin");
    const panel = await screen.findByTestId("admin-recovery");
    fireEvent.click(within(panel).getByTestId("button-recovery-run"));
    await waitFor(() => expect(panel.dataset.status).toBe("unavailable"));
    expect(text(within(panel).getByTestId("recovery-reason"))).toContain("source query failed");
    expect(panel.querySelector("dl")).toBeNull();
  });

  it("shows a loading state before the first response", async () => {
    serve(() => new Promise<Response>(() => {}));
    open("/admin");
    const loading = await screen.findByTestId("admin-loading");
    expect(loading.getAttribute("role")).toBe("status");
    expect(loading.getAttribute("aria-label")).toBe("Loading operations overview");
    expect(screen.queryByTestId("admin-sections")).toBeNull();
  });

  it("renders one card per section with status text, freshness and figures with units", async () => {
    serve(() => overview({ api: { ...sections().api, asOf: ago(42_000) } }));
    open("/admin");
    const titles = { api: "API", queue: "Queue", providers: "Providers", usage: "Usage", storage: "Storage", exports: "Exports", auth: "Sign-in", connectors: "Connectors" };
    for (const [id, title] of Object.entries(titles)) {
      const el = await card(id);
      expect(within(el).getByRole("heading", { level: 3, name: title })).toBeTruthy();
      // Status is a word; the dot beside it is hidden decoration.
      const status = within(el).getByTestId("section-status");
      expect(text(status)).toBe("ok");
      expect(status.querySelector("[aria-hidden]")).toBeTruthy();
      expect(within(el).queryByTestId("section-stale")).toBeNull();
      expect(within(el).queryByTestId("section-recovered")).toBeNull();
    }
    const api = await card("api");
    const time = within(api).getByTestId("section-freshness").querySelector("time")!;
    expect(text(time)).toMatch(/^as of 4\d s ago \(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d UTC\)$/);
    expect(time.getAttribute("title")).toMatch(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d UTC$/);
    expect(text(api)).toContain("Requests1,204 in 60 min");
    expect(text(api)).toContain("Median duration87 ms");
    expect(text(api)).toContain("Slowest request2,310 ms");
    const routes = within(api).getByRole("table", { name: "Requests by route" });
    expect(within(routes).getAllByRole("columnheader").map(text)).toEqual(["Route", "Requests", "5xx errors", "Average"]);
    expect(text(within(routes).getAllByRole("row")[1])).toBe("GET /api/scenes/:id640295 ms");
    // Tables scroll inside a labelled, focusable region.
    const region = within(api).getByRole("region", { name: "Requests by route" });
    expect(region.getAttribute("tabindex")).toBe("0");

    const queue = within(await card("queue")).getByRole("table", { name: "Queue workloads" });
    expect(within(queue).getAllByRole("columnheader").map(text)).toEqual([
      "Workload", "Queued", "Running", "Oldest queued", "Failed, 24 h", "Succeeded, 24 h",
      "Interrupted, 24 h", "Cancelled, 24 h", "Blocked, 24 h", "Retried, 24 h", "Awaiting retry",
    ]);
    expect(text(within(queue).getAllByRole("row")[1])).toBe("generation723 min 5 s431212031");
    // A null is said in words, a real zero stays a zero.
    expect(text(within(queue).getAllByRole("row")[2])).toBe("export00nothing queued028not tracked3not trackednot recordednot recorded");
    expect(text(await card("usage"))).toContain("Credits spent, 24 h940 credits");
    expect(text(await card("usage"))).toContain("Studio plan70 users");
    expect(text(await card("storage"))).toContain("D1 databasereachable");
    expect(text(await card("storage"))).toContain("D1 database latency12 ms");
    expect(text(await card("storage"))).toContain("R2 storage latencynot measured");
    expect(text(await card("exports"))).toContain("Oldest queued42 s");
    // Owner-cancelled packages are their own figure, not failures (contract v3).
    expect(text(await card("exports"))).toContain("Cancelled3 in 24 h");
    expect(text(await card("auth"))).toContain("Failed sign-ins6 in 24 h");
    expect(text(await card("connectors"))).toContain("MCP errorsnot measured");
    expect(text(await card("providers"))).toContain("sam3dnot configured");
  });

  it("environment readiness: tells a decision from a fault, names missing settings, and keeps freshness", async () => {
    serve(() => overview());
    open("/admin");
    const el = await card("capabilities");
    expect(within(el).getByRole("heading", { level: 3, name: "Environment readiness" })).toBeTruthy();
    expect(text(within(el).getByTestId("section-status"))).toBe("degraded");
    expect(text(within(el).getByTestId("section-reason"))).toContain("not configured in this environment");
    expect(within(el).getByTestId("section-source")).toBeTruthy();
    const states = within(el).getAllByTestId("capability-state").map((s) => [s.dataset.state, text(s)]);
    expect(states).toEqual([
      ["available", "available"],
      ["unconfigured", "not configured here"],
      ["disabled", "off by decision"],
      ["unavailable", "provider failing"],
    ]);
    const rows = within(el).getAllByRole("row").map(text);
    expect(rows.find((r) => r.startsWith("Subscription sync"))).toContain("STRIPE_WEBHOOK_SECRET");
    expect(rows.find((r) => r.startsWith("Video generation"))).toContain("none");
    expect(text(within(el).getByTestId("capabilities-environment"))).toContain("staging");
  });

  it("environment readiness: billing reads configured-not-verified until a signed Stripe event is on record", async () => {
    const base = sections().capabilities;
    const billing = (over: object) => [
      { id: "billing.checkout", area: "billing", label: "Payment", state: "available", reason: "ok", since: null, provider: "stripe", missing: [], ...over },
    ];
    serve(() => overview({ capabilities: { ...base, data: { ...base.data, billingEvidenceRead: true, capabilities: billing({ verifiedAt: null }) } } }));
    open("/admin");
    let state = within(await card("capabilities")).getByTestId("capability-state");
    expect(state.dataset.state).toBe("available");
    expect(text(state)).toBe("available · configured, not verified");
    cleanup();
    queryClient.clear();

    serve(() => overview({ capabilities: { ...base, data: { ...base.data, billingEvidenceRead: true, capabilities: billing({ verifiedAt: "2026-12-08T08:15:00.000Z" }) } } }));
    open("/admin");
    state = within(await card("capabilities")).getByTestId("capability-state");
    expect(text(state)).toMatch(/^available · verified 2026-12-08 08:15:00 UTC$/);
    cleanup();
    queryClient.clear();

    serve(() => overview({ capabilities: { ...base, data: { ...base.data, billingEvidenceRead: false, capabilities: billing({}) } } }));
    open("/admin");
    state = within(await card("capabilities")).getByTestId("capability-state");
    expect(text(state)).toBe("available · verification not checked");
  });

  it("environment readiness: unread provider runs show as not checked, not as zero", async () => {
    const base = sections().capabilities;
    serve(() => overview({ capabilities: { ...base, data: { ...base.data, providerRunsRead: false, counts: { ...base.data.counts, unavailable: 0 } } } }));
    open("/admin");
    expect(figuresText(await card("capabilities"))).toContain("Provider failingnot checked");
  });

  it("environment readiness: an older server's missing section is not reported, not empty", async () => {
    const { capabilities: _c, ...older } = sections();
    serve(() => Response.json({ contractVersion: 2, generatedAt: ago(), sections: older }));
    open("/admin");
    const el = await card("capabilities");
    expect(text(within(el).getByTestId("section-status"))).toBe("unavailable");
    expect(text(within(el).getByTestId("section-reason"))).toContain("not reported by the server");
  });

  it.each([["on", "Alerting is on"], ["off", "Alerting is off"], ["invalid", "Alerting is not working"]])("says when alerting is %s", async (alerting, words) => {
    serve(() => Response.json({ contractVersion: 3, generatedAt: ago(), alerting, sections: sections() }));
    open("/admin");
    expect(text(await screen.findByTestId("admin-alerting"))).toContain(words);
  });

  it("labels each window by what it covers", async () => {
    serve(() => overview());
    open("/admin");
    const api = await card("api");
    // The rollup figures cover windowMinutes; the recent errors list covers 24 h.
    expect(text(api)).toContain("Requests1,204 in 60 min");
    expect(within(api).getByRole("heading", { level: 4 }).textContent).toBe("Recent API errors, last 24 h");
    expect(within(api).getByRole("table", { name: "Recent API errors, last 24 h" })).toBeTruthy();
    const exports = await card("exports");
    expect(text(exports)).toContain("Failed");
    expect(within(exports).getByRole("table", { name: "Recent export failures, last 7 days" })).toBeTruthy();
    expect(text(exports)).not.toContain("Recent export failures, last 24 h");
  });

  it("says when a window has nothing in it, naming the window", async () => {
    serve(() =>
      overview({
        api: ok({ ...sections().api.data, recentErrors: [], byRoute: [] }),
        exports: ok({ ...sections().exports.data, recentFailures: [] }),
      }),
    );
    open("/admin");
    expect(text(await card("api"))).toContain("No requests in the last 60 min.");
    expect(text(await card("api"))).toContain("No API errors in the last 24 h.");
    expect(text(await card("exports"))).toContain("No export failures in the last 7 days.");
  });

  it("shows no counts for a provider that is not configured", async () => {
    serve(() => overview());
    open("/admin");
    const table = within(await card("providers")).getByRole("table", { name: "Provider configuration" });
    const rows = within(table).getAllByRole("row");
    const configured = rows.find((r) => text(r).startsWith("meshy"))!;
    expect(text(configured)).toBe("meshyconfiguredoknone1120");
    const unconfigured = rows.find((r) => text(r).startsWith("sam3d"))!;
    const cells = within(unconfigured).getAllByRole("cell").map(text);
    expect(cells[1]).toBe("not configured");
    expect(cells[2]).toBe("unavailable");
    expect(cells[4]).toBe("not configured");
    expect(cells[5]).toBe("not configured");
    // No figure at all past the provider id (whose own name carries a digit).
    expect(cells.slice(1).join(" ")).not.toMatch(/\d/);
  });

  it("shows each provider's own status, and unavailable for an unconfigured one from an older server", async () => {
    serve(() =>
      overview({
        providers: ok({
          providers: [
            { id: "meshy", status: "degraded", configured: true, reason: "failed more jobs than it completed in the last 24 hours", failedLast24h: 9, succeededLast24h: 2 },
            { id: "tripo", status: "ok", configured: true, reason: null, failedLast24h: 0, succeededLast24h: 0 },
            // Contract v1: no per-provider status and zero counts.
            { id: "worldlabs", configured: false, reason: "not configured", failedLast24h: 0, succeededLast24h: 0 },
          ],
        }),
      }),
    );
    open("/admin");
    const table = within(await card("providers")).getByRole("table", { name: "Provider configuration" });
    expect(within(table).getAllByRole("columnheader").map(text)).toEqual(["Provider", "Configured", "Status", "Note", "Failed, 24 h", "Succeeded, 24 h"]);
    const statuses = within(table).getAllByTestId("provider-status").map((el) => [text(el), el.getAttribute("data-status")]);
    expect(statuses).toEqual([
      ["degraded", "degraded"],
      ["ok", "ok"],
      ["unavailable", "unavailable"],
    ]);
    const worldlabs = within(table).getAllByRole("row").find((r) => text(r).startsWith("worldlabs"))!;
    // The v1 zeros are not shown as counts.
    expect(within(worldlabs).getAllByRole("cell").map(text).slice(4)).toEqual(["not configured", "not configured"]);
    // A configured idle provider keeps its measured zeros.
    expect(text(within(table).getAllByRole("row").find((r) => text(r).startsWith("tripo"))!)).toBe("tripoconfiguredoknone00");
  });

  it("shows stale API collection as not measured, not as zero", async () => {
    serve(() =>
      overview({
        api: {
          status: "degraded",
          asOf: ago(),
          sourceAsOf: ago(2 * 60 * 60_000 + 60_000),
          reason: "no telemetry in the last 60 minutes",
          data: { windowMinutes: 60, requests: null, errors5xx: null, errors4xx: null, p50Ms: null, maxMs: null, byRoute: null, recentErrors: [] },
        },
      }),
    );
    open("/admin");
    const api = await card("api");
    expect(text(within(api).getByTestId("section-status"))).toBe("degraded");
    expect(text(within(api).getByTestId("section-reason"))).toBe("Reason: no telemetry in the last 60 minutes");
    expect(text(within(api).getByTestId("section-source"))).toMatch(/^ · newest data 2 h ago \(/);
    expect(text(api)).toContain("Requestsnot measured");
    expect(text(api)).toContain("5xx errorsnot measured");
    expect(text(api)).toContain("4xx errorsnot measured");
    expect(text(api)).toContain("Requests by route: not reported.");
    expect(text(api)).not.toContain("No requests in the last 60 min.");
  });

  it("says which contract version the server sent when it is newer than the console", async () => {
    serve(() => Response.json({ contractVersion: 4, generatedAt: ago(), sections: sections() }));
    open("/admin");
    await card("api");
    expect(text(screen.getByTestId("admin-contract-notice"))).toContain("contract version 4");
    cleanup();
    queryClient.clear();
    serve(() => overview());
    open("/admin");
    await card("api");
    expect(screen.queryByTestId("admin-contract-notice")).toBeNull();
  });

  it("never renders an address, even when a field carries one", async () => {
    serve(() => overview());
    open("/admin");
    const providers = await card("providers");
    expect(text(providers)).toContain("API key missing; ask [withheld]");
    expect(text(screen.getByTestId("admin-page"))).not.toContain("@");
    expect(safeText("mail a.b+c@example.test now")).toBe("mail [withheld] now");
    expect(safeText("GET /api/users/:id")).toBe("GET /api/users/:id");
    // The server's private-shape detector applies on screen too.
    expect(safeText("see users/u-1/models/job-1.glb and https://x.example.test/a?sig=1")).toBe("see [redacted] and [redacted]");
    expect(safeText("paged @oncall")).toBe("paged @oncall");
  });

  it("shows real route patterns as they are, while still redacting non-canonical private shapes", async () => {
    const base = sections();
    const api = base.api as { data: Record<string, unknown> };
    api.data.byRoute = [{ route: "POST /api/worlds/scans/upload", requests: 12, errors5xx: 1, avgMs: 40 }];
    api.data.recentErrors = [
      { correlationId: "corr-ccc-333", route: "POST /api/worlds/scans/upload", status: 500, at: "2026-12-08T09:58:00.000Z" },
    ];
    serve(() => overview({ api: base.api }));
    open("/admin");
    const card_ = await card("api");
    const routes = within(card_).getByRole("table", { name: "Requests by route" });
    expect(text(within(routes).getAllByRole("row")[1])).toBe("POST /api/worlds/scans/upload12140 ms");
    const errors = within(card_).getByRole("table", { name: "Recent API errors, last 24 h" });
    expect(text(within(errors).getAllByRole("row")[1])).toContain("POST /api/worlds/scans/upload");
    expect(text(card_)).not.toContain("[redacted]");
    expect(safeText("Covering models/layouts/worlds work")).toBe("Covering models/layouts/worlds work");
    const id = "3f2a9c7e-1b4d-4e8f-9a0b-1c2d3e4f5a6b";
    expect(safeText(`see users%2F${id}%2Fmodels%2Fjob.glb`)).toBe("see [redacted]");
    expect(safeText(`users/ ${id}/models/job.glb`)).not.toContain(id);
    expect(safeText("ops\uFF20example.test")).not.toContain("example");
  });

  it("partially unavailable: the section shows its reason and no figures, the others keep theirs", async () => {
    serve(() =>
      overview({
        queue: unavailable("Queue telemetry binding is not configured"),
        // An unavailable section that still carries data is not shown as data.
        storage: { ...sections().storage, status: "unavailable", reason: "Probe timed out" },
        // A degraded section keeps its figures and says why.
        providers: { ...sections().providers, status: "degraded", reason: "One provider is not configured" },
      }),
    );
    open("/admin");
    for (const [id, reason] of [["queue", "Queue telemetry binding is not configured"], ["storage", "Probe timed out"]] as const) {
      const el = await card(id);
      expect(text(within(el).getByTestId("section-status"))).toBe("unavailable");
      expect(text(within(el).getByTestId("section-reason"))).toBe(`Reason: ${reason}`);
      expect(within(el).queryByRole("table")).toBeNull();
      expect(el.querySelector("dl")).toBeNull();
      // No digit and no dash: nothing that could be read as a measurement.
      expect(figuresText(el)).not.toMatch(/\d|[—–]| - /);
    }
    const providers = await card("providers");
    expect(text(within(providers).getByTestId("section-status"))).toBe("degraded");
    expect(text(within(providers).getByTestId("section-reason"))).toBe("Reason: One provider is not configured");
    expect(within(providers).getByRole("table", { name: "Provider configuration" })).toBeTruthy();
    expect(text(within(await card("usage")).getByTestId("section-status"))).toBe("ok");
    expect(text(await card("usage"))).toContain("Users512");
  });

  it("treats a missing section, a section without data and an unknown status as unavailable, not as zero", async () => {
    const { usage: _usage, ...rest } = sections();
    serve(() =>
      Response.json({
        generatedAt: ago(),
        sections: { ...rest, auth: { status: "ok", asOf: ago(), reason: null }, connectors: { ...rest.connectors, status: "fine" } },
      }),
    );
    open("/admin");
    for (const id of ["usage", "auth", "connectors"]) {
      const el = await card(id);
      expect(text(within(el).getByTestId("section-status"))).toBe("unavailable");
      expect(el.querySelector("dl")).toBeNull();
      expect(figuresText(el)).not.toMatch(/\d/);
    }
    expect(text(within(await card("usage")).getByTestId("section-reason"))).toContain("not reported by the server");
  });

  it("marks a section older than 5 minutes as stale", async () => {
    serve(() => overview({ exports: { ...sections().exports, asOf: ago(6 * 60_000 + 5_000) }, auth: { ...sections().auth, asOf: ago(4 * 60_000) } }));
    open("/admin");
    const exportsCard = await card("exports");
    expect(text(within(exportsCard).getByTestId("section-stale"))).toBe("stale");
    expect(text(within(exportsCard).getByTestId("section-freshness"))).toContain("as of 6 min ago");
    expect(text(within(exportsCard).getByTestId("section-freshness"))).toContain("older than 5 min");
    // Still its own status, and still its figures.
    expect(text(within(exportsCard).getByTestId("section-status"))).toBe("ok");
    expect(text(exportsCard)).toContain("Failed2 in 24 h");
    expect(within(await card("auth")).queryByTestId("section-stale")).toBeNull();
  });

  it("shows recovered when an unavailable or degraded section is ok after Refresh", async () => {
    serve((_url, call) =>
      call === 1
        ? overview({ queue: unavailable("Queue telemetry is warming up"), storage: { ...sections().storage, status: "degraded", reason: "R2 probe slow" } })
        : overview(),
    );
    open("/admin");
    expect(text(within(await card("queue")).getByTestId("section-status"))).toBe("unavailable");
    expect(screen.queryByTestId("section-recovered")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(async () => expect(text(within(await card("queue")).getByTestId("section-status"))).toBe("ok"));
    expect(text(within(await card("queue")).getByTestId("section-recovered"))).toBe("recovered");
    expect(text(within(await card("storage")).getByTestId("section-recovered"))).toBe("recovered");
    expect(within(await card("queue")).queryByTestId("section-reason")).toBeNull();
    // Only the sections that changed say so, and the live region names them.
    expect(screen.getAllByTestId("section-recovered")).toHaveLength(2);
    expect(text(screen.getByTestId("admin-refresh-status"))).toContain("recovered: Queue, Storage");
    // The next refresh with nothing to recover clears the note.
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(screen.queryByTestId("section-recovered")).toBeNull());
    expect(adminCalls).toHaveLength(3);
  });

  it("moves a measured section through unavailable, stale and recovered without keeping old figures", async () => {
    const steps = [
      () => overview(),
      // Unavailable after measured: the previous figures must not linger, and no zero stands in.
      () => overview({ usage: { ...sections().usage, status: "unavailable", reason: "Usage source timed out" } }),
      () => overview({ usage: { ...sections().usage, asOf: ago(7 * 60_000) } }),
      () => overview(),
    ];
    serve((_url, call) => steps[Math.min(call, steps.length) - 1]());
    open("/admin");
    expect(text(await card("usage"))).toContain("Users512");
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(async () => expect(text(within(await card("usage")).getByTestId("section-status"))).toBe("unavailable"));
    let usage = await card("usage");
    expect(text(within(usage).getByTestId("section-reason"))).toBe("Reason: Usage source timed out");
    expect(figuresText(usage)).not.toMatch(/\d|[—–]| - /);
    expect(screen.queryByText("Showing the figures from the last successful load.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(async () => expect(within(await card("usage")).queryByTestId("section-stale")).not.toBeNull());
    usage = await card("usage");
    expect(text(within(usage).getByTestId("section-status"))).toBe("ok");
    expect(within(usage).queryByTestId("section-reason")).toBeNull();
    // Back to ok after unavailable is recovered, and its old report is still labelled stale.
    expect(text(within(usage).getByTestId("section-recovered"))).toBe("recovered");
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(async () => expect(within(await card("usage")).queryByTestId("section-stale")).toBeNull());
    expect(screen.queryByTestId("section-recovered")).toBeNull();
    expect(text(await card("usage"))).toContain("Users512");
    expect(adminCalls).toHaveLength(4);
  });

  it("refreshes every 60 s, pauses while the tab is hidden and catches up when it is shown", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    serve(() => overview());
    open("/admin");
    await card("api");
    expect(adminCalls).toHaveLength(1);
    await act(() => vi.advanceTimersByTimeAsync(59_000));
    expect(adminCalls).toHaveLength(1);
    await act(() => vi.advanceTimersByTimeAsync(1_500));
    expect(adminCalls).toHaveLength(2);
    act(() => setVisibility("hidden"));
    await act(() => vi.advanceTimersByTimeAsync(125_000));
    expect(adminCalls).toHaveLength(2);
    act(() => setVisibility("visible"));
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(adminCalls).toHaveLength(3);
  });

  it("request failure: says what failed with the correlation id, and Retry loads the overview", async () => {
    serve((_url, call) =>
      call === 1
        ? Response.json({ error: "Internal error", correlationId: "corr-500-xyz" }, { status: 500, headers: { "x-correlation-id": "corr-500-xyz" } })
        : overview(),
    );
    open("/admin");
    const failed = await screen.findByTestId("admin-failed");
    expect(failed.getAttribute("role")).toBe("alert");
    expect(text(failed)).toContain("The operations overview could not be loaded (HTTP 500).");
    expect(text(failed)).toContain("corr-500-xyz");
    expect(screen.queryByTestId("admin-sections")).toBeNull();
    expect(screen.queryByTestId("admin-denied")).toBeNull();
    fireEvent.click(within(failed).getByRole("button", { name: "Retry" }));
    await card("api");
    expect(screen.queryByTestId("admin-failed")).toBeNull();
    expect(adminCalls).toHaveLength(2);
  });

  it("keeps Refresh focusable while it runs instead of disabling it", async () => {
    let finish!: (r: Response) => void;
    serve((_url, call) => (call === 2 ? new Promise<Response>((resolve) => { finish = resolve; }) : overview()));
    open("/admin");
    await card("api");
    const refresh = screen.getByRole("button", { name: "Refresh" });
    refresh.focus();
    fireEvent.click(refresh);
    await waitFor(() => expect(refresh.getAttribute("aria-disabled")).toBe("true"));
    expect((refresh as HTMLButtonElement).disabled).toBe(false);
    expect(document.activeElement).toBe(refresh);
    // A busy Refresh ignores another activation.
    fireEvent.click(refresh);
    expect(adminCalls).toHaveLength(2);
    await act(async () => finish(overview()));
    await waitFor(() => expect(refresh.getAttribute("aria-disabled")).toBeNull());
    expect(document.activeElement).toBe(refresh);
  });

  it("keeps the last figures, labelled, when a later refresh fails", async () => {
    serve((_url, call) => (call === 2 ? Promise.reject(new TypeError("offline")) : overview()));
    open("/admin");
    await card("api");
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    const failed = await screen.findByTestId("admin-failed");
    expect(text(failed)).toContain("The latest refresh of the overview could not be loaded (no response).");
    expect(screen.getByText("Showing the figures from the last successful load.")).toBeTruthy();
    expect(text(await card("usage"))).toContain("Users512");
  });

  it("has no axe violations in the loaded, partially unavailable and denied states", async () => {
    const check = async () => {
      const result = await axe.run(screen.getByTestId("admin-page"), { rules: { "color-contrast": { enabled: false } } });
      expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html).join(" | ")}`)).toEqual([]);
    };
    serve(() => overview({ queue: unavailable("Queue telemetry binding is not configured"), exports: { ...sections().exports, asOf: ago(7 * 60_000) } }));
    open("/admin");
    await card("api");
    await check();
    cleanup();
    queryClient.clear();
    serve(() => Response.json({ error: "Forbidden" }, { status: 403 }), me(false));
    open("/admin");
    await screen.findByTestId("admin-denied");
    await check();
  });
});

describe("incident detail", () => {
  const incident = {
    correlationId: "corr-aaa-111",
    route: "POST /api/scenes/:id/jobs",
    status: 502,
    at: "2026-12-08T09:58:00.000Z",
    durationMs: 1840,
    job: { id: "job-42", kind: "generation", status: "failed" },
    export: null,
  };
  const serveIncidents = () =>
    serve((url) =>
      url.pathname === "/api/admin/overview"
        ? overview()
        : url.pathname === "/api/admin/incidents/corr-aaa-111"
          ? Response.json(incident)
          : Response.json({ error: "Not found", correlationId: "corr-404" }, { status: 404 }),
    );

  it("opens from the recent errors list, moves focus to the detail and back to the link", async () => {
    serveIncidents();
    open("/admin");
    const errors = within(await card("api")).getByRole("table", { name: "Recent API errors, last 24 h" });
    expect(within(errors).getAllByRole("columnheader").map(text)).toEqual(["Correlation id", "Route", "Status", "At"]);
    expect(text(within(errors).getAllByRole("row")[1])).toBe("corr-aaa-111POST /api/scenes/:id/jobs5022026-12-08 09:58:00 UTC");
    fireEvent.click(within(errors).getByRole("link", { name: "Incident corr-aaa-111" }));

    const detail = await screen.findByTestId("admin-incident");
    expect(window.location.pathname).toBe("/admin/incidents/corr-aaa-111");
    const heading = screen.getByRole("heading", { level: 2, name: "Incident corr-aaa-111" });
    expect(document.activeElement).toBe(heading);
    expect(text(detail)).toContain("RoutePOST /api/scenes/:id/jobs");
    expect(text(detail)).toContain("HTTP status502");
    expect(text(detail)).toContain("At2026-12-08 09:58:00 UTC");
    expect(text(detail)).toContain("Duration1,840 ms");
    expect(text(detail)).toContain("Jobjob-42 · generation · failed");
    expect(text(detail)).toContain("ExportNo export is linked to this request.");

    fireEvent.click(screen.getByTestId("link-admin-back"));
    await card("api");
    expect(window.location.pathname).toBe("/admin");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("link", { name: "Incident corr-aaa-111" })));
  });

  it("shows a not-found state for an unknown correlation id, reached from the lookup form", async () => {
    serveIncidents();
    open("/admin");
    await card("api");
    fireEvent.change(screen.getByLabelText("Correlation id"), { target: { value: " corr-unknown/9 " } });
    fireEvent.click(screen.getByRole("button", { name: "Open incident" }));
    const missing = await screen.findByTestId("admin-incident-missing");
    expect(text(missing)).toContain("No incident is recorded for this correlation id.");
    expect(adminCalls.at(-1)).toBe("/api/admin/incidents/corr-unknown%2F9");
    expect(screen.queryByTestId("admin-incident")).toBeNull();
    // Not found is not access denied: the console stays usable.
    expect(screen.queryByTestId("admin-denied")).toBeNull();
    expect(screen.getByRole("navigation", { name: "Operations views" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("offers Retry when the incident request fails", async () => {
    serve((_url, call) => (call === 1 ? Response.json({ error: "boom" }, { status: 503 }) : Response.json(incident)));
    open("/admin/incidents/corr-aaa-111");
    fireEvent.click(within(await screen.findByTestId("admin-failed")).getByRole("button", { name: "Retry" }));
    expect(text(await screen.findByTestId("admin-incident"))).toContain("Duration1,840 ms");
  });

  it("moves keyboard focus from a Retry that recovered to the incident heading", async () => {
    serve((_url, call) => (call === 1 ? Response.json({ error: "boom" }, { status: 503 }) : Response.json(incident)));
    open("/admin/incidents/corr-aaa-111");
    const retry = within(await screen.findByTestId("admin-failed")).getByRole("button", { name: "Retry" });
    retry.focus();
    fireEvent.click(retry);
    await screen.findByTestId("admin-incident");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { level: 2, name: "Incident corr-aaa-111" })));
  });

  it("ignores a late incident answer after leaving for another incident", async () => {
    let late!: (r: Response) => void;
    serve((url) =>
      url.pathname === "/api/admin/overview"
        ? overview()
        : url.pathname === "/api/admin/incidents/corr-aaa-111"
          ? new Promise<Response>((resolve) => { late = resolve; })
          : Response.json({ ...incident, correlationId: "corr-bbb-222", durationMs: 2222 }),
    );
    open("/admin/incidents/corr-aaa-111");
    await screen.findByTestId("admin-loading");
    act(() => window.history.pushState(null, "", "/admin/incidents/corr-bbb-222"));
    act(() => window.dispatchEvent(new PopStateEvent("popstate")));
    expect(text(await screen.findByTestId("admin-incident"))).toContain("Duration2,222 ms");
    await act(async () => late(Response.json({ ...incident, durationMs: 9999 })));
    expect(text(screen.getByTestId("admin-incident"))).toContain("corr-bbb-222");
    expect(text(screen.getByTestId("admin-incident"))).not.toContain("9,999");
  });

  it("returns focus to an incident link only when the overview is reached from that incident", async () => {
    serve((url) =>
      url.pathname === "/api/admin/overview" ? overview() : url.pathname.startsWith("/api/admin/audit") ? Response.json({ entries: [], nextCursor: null }) : Response.json(incident),
    );
    open("/admin/incidents/corr-aaa-111");
    await screen.findByTestId("admin-incident");
    fireEvent.click(screen.getByRole("link", { name: "Audit history" }));
    await screen.findByTestId("admin-audit-empty");
    const tab = screen.getByRole("link", { name: "Overview" });
    tab.focus();
    fireEvent.click(tab);
    await card("api");
    await new Promise((r) => setTimeout(r, 50));
    expect(document.activeElement).toBe(tab);
  });
});

describe("audit history", () => {
  const entry = (n: number, over: object = {}) => ({
    id: `audit-${n}`,
    at: `2026-12-0${n}T12:00:00.000Z`,
    actorUserId: "user-operator-1",
    action: "grant.create",
    target: `user-${n}`,
    reason: `Fixture reason ${n}`,
    outcome: "success",
    correlationId: `corr-audit-${n}`,
    ...over,
  });

  it("shows an empty state", async () => {
    serve(() => Response.json({ entries: [], nextCursor: null }));
    open("/admin/audit");
    expect(text(await screen.findByTestId("admin-audit-empty"))).toBe("No audit entries have been recorded yet.");
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
    expect(screen.getByRole("link", { name: "Audit history" }).getAttribute("aria-current")).toBe("page");
  });

  it("lists entries in a table with headers and loads more through nextCursor", async () => {
    serve((url) =>
      url.searchParams.get("cursor") === "cursor-2"
        ? Response.json({ entries: [entry(3, { actorUserId: null, reason: null, target: "contact person@example.test" })], nextCursor: null })
        : Response.json({ entries: [entry(1), entry(2, { outcome: "denied" })], nextCursor: "cursor-2" }),
    );
    open("/admin/audit");
    const table = await screen.findByRole("table", { name: "Audit entries, newest first" });
    expect(within(table).getAllByRole("columnheader").map(text)).toEqual(["At", "Actor user id", "Action", "Target", "Reason", "Outcome", "Correlation id"]);
    expect(screen.getAllByTestId("admin-audit-row").map(text)).toEqual([
      "2026-12-01 12:00:00 UTCuser-operator-1grant.createuser-1Fixture reason 1successcorr-audit-1",
      "2026-12-02 12:00:00 UTCuser-operator-1grant.createuser-2Fixture reason 2deniedcorr-audit-2",
    ]);
    expect(text(screen.getByTestId("admin-audit-count"))).toBe("2 entries shown · more available");
    expect(screen.getByRole("region", { name: "Audit entries" }).getAttribute("tabindex")).toBe("0");
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    await waitFor(() => expect(screen.getAllByTestId("admin-audit-row")).toHaveLength(3));
    expect(text(screen.getAllByTestId("admin-audit-row")[2])).toBe("2026-12-03 12:00:00 UTCnonegrant.createcontact [withheld]nonesuccesscorr-audit-3");
    expect(adminCalls).toEqual(["/api/admin/audit", "/api/admin/audit?cursor=cursor-2"]);
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
    expect(text(screen.getByTestId("admin-audit-count"))).toBe("3 entries shown · end of history");
  });

  it("sends the filters and says when nothing matches", async () => {
    serve((url) => Response.json({ entries: url.search ? [] : [entry(1)], nextCursor: null }));
    open("/admin/audit");
    await screen.findByRole("table");
    fireEvent.change(screen.getByLabelText("Actor user id"), { target: { value: " user-operator-1 " } });
    fireEvent.change(screen.getByLabelText("Action"), { target: { value: "grant.revoke" } });
    fireEvent.change(screen.getByLabelText("From (local time)"), { target: { value: "2026-12-01T00:00" } });
    fireEvent.change(screen.getByLabelText("To (local time)"), { target: { value: "2026-12-08T00:00" } });
    // Nothing is requested until the filters are applied.
    expect(adminCalls).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Apply filters" }));
    expect(text(await screen.findByTestId("admin-audit-empty"))).toBe("No audit entries match these filters.");
    const sent = new URL(adminCalls[1], "http://console.test").searchParams;
    expect(Object.fromEntries(sent)).toEqual({
      actor: "user-operator-1",
      action: "grant.revoke",
      from: new Date("2026-12-01T00:00").toISOString(),
      to: new Date("2026-12-08T00:00").toISOString(),
    });
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    await screen.findByRole("table");
    expect((screen.getByLabelText("Action") as HTMLInputElement).value).toBe("");
  });

  it("keeps applied filters in the address for Back, Forward and reload", async () => {
    serve((url) => Response.json({ entries: url.searchParams.get("action") === "grant.revoke" ? [] : [entry(1)], nextCursor: null }));
    const from = new Date("2026-12-01T00:00").toISOString();
    // A reload or copied link of a filtered view reapplies it before the first request.
    open(`/admin/audit?actor=user-operator-1&action=grant.revoke&from=${encodeURIComponent(from)}`);
    expect(text(await screen.findByTestId("admin-audit-empty"))).toBe("No audit entries match these filters.");
    expect(adminCalls).toEqual([`/api/admin/audit?actor=user-operator-1&action=grant.revoke&from=${encodeURIComponent(from)}`]);
    expect((screen.getByLabelText("Actor user id") as HTMLInputElement).value).toBe("user-operator-1");
    expect((screen.getByLabelText("Action") as HTMLInputElement).value).toBe("grant.revoke");
    expect((screen.getByLabelText("From (local time)") as HTMLInputElement).value).toBe("2026-12-01T00:00");
    // Applying another filter is a new history entry.
    const depth = window.history.length;
    fireEvent.change(screen.getByLabelText("Action"), { target: { value: "grant.create" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply filters" }));
    expect(await screen.findAllByTestId("admin-audit-row")).toHaveLength(1);
    expect(window.location.pathname + window.location.search).toBe(
      `/admin/audit?actor=user-operator-1&action=grant.create&from=${encodeURIComponent(from)}`,
    );
    expect(window.history.length).toBe(depth + 1);
    // Back restores the previous filters in the form and the results.
    act(() => window.history.back());
    await waitFor(() => expect((screen.getByLabelText("Action") as HTMLInputElement).value).toBe("grant.revoke"));
    expect(text(await screen.findByTestId("admin-audit-empty"))).toBe("No audit entries match these filters.");
    // Clear returns to the unfiltered address; clearing again adds no entry.
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    await waitFor(() => expect(window.location.search).toBe(""));
    const cleared = window.history.length;
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(window.history.length).toBe(cleared);
    // An unreadable time in a hand-edited address is ignored, not sent.
    cleanup();
    queryClient.clear();
    open("/admin/audit?from=not-a-time");
    await screen.findAllByTestId("admin-audit-row");
    expect(adminCalls.at(-1)).toBe("/api/admin/audit");
  });

  it("offers Retry when the audit request fails", async () => {
    serve((_url, call) => (call === 1 ? Response.json({ error: "boom" }, { status: 500 }) : Response.json({ entries: [entry(1)], nextCursor: null })));
    open("/admin/audit");
    const failed = await screen.findByTestId("admin-failed");
    expect(text(failed)).toContain("The audit history could not be loaded (HTTP 500).");
    fireEvent.click(within(failed).getByRole("button", { name: "Retry" }));
    expect(await screen.findAllByTestId("admin-audit-row")).toHaveLength(1);
  });

  it("has no axe violations with entries", async () => {
    serve(() => Response.json({ entries: [entry(1)], nextCursor: "cursor-2" }));
    open("/admin/audit");
    await screen.findByRole("table");
    const result = await axe.run(screen.getByTestId("admin-page"), { rules: { "color-contrast": { enabled: false } } });
    expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html).join(" | ")}`)).toEqual([]);
  });
});

describe("grants", () => {
  it("lists grants by user id with a revoke action on active grants", async () => {
    serve(() =>
      Response.json({
        grants: [
          { userId: "user-operator-1", grantedAt: "2026-12-01T08:00:00.000Z", grantedBy: null, revokedAt: null, revokedBy: null, reason: "First operator" },
          { userId: "user-operator-2", grantedAt: "2026-12-02T08:00:00.000Z", grantedBy: "user-operator-1", revokedAt: "2026-12-05T08:00:00.000Z", revokedBy: "user-operator-1", reason: "Cover ended" },
        ],
      }),
    );
    open("/admin/grants");
    const table = await screen.findByRole("table", { name: "Operator grants" });
    expect(within(table).getAllByRole("columnheader").map(text)).toEqual(["User id", "State", "Granted at", "Granted by", "Revoked at", "Revoked by", "Reason", "Action"]);
    expect(screen.getAllByTestId("admin-grant-row").map(text)).toEqual([
      "user-operator-1active2026-12-01 08:00:00 UTCnonenonenoneFirst operatorRevoke",
      "user-operator-2revoked2026-12-02 08:00:00 UTCuser-operator-12026-12-05 08:00:00 UTCuser-operator-1Cover endednone",
    ]);
    expect(text(screen.getByTestId("admin-grants-note"))).toContain("need a reason");
    const page = screen.getByTestId("admin-page");
    expect(within(table).getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual(["Revoke access for user-operator-1"]);
    expect(text(page)).not.toContain("@");
    expect(adminCalls).toEqual(["/api/admin/grants"]);
    const result = await axe.run(page, { rules: { "color-contrast": { enabled: false } } });
    expect(result.violations.map((v) => v.id)).toEqual([]);
  });

  it("shows empty and failed states", async () => {
    serve((_url, call) => (call === 1 ? Response.json({ error: "boom" }, { status: 502 }) : Response.json({ grants: [] })));
    open("/admin/grants");
    fireEvent.click(within(await screen.findByTestId("admin-failed")).getByRole("button", { name: "Retry" }));
    expect(text(await screen.findByTestId("admin-grants-empty"))).toBe("No operator grants are recorded.");
  });

  it("grants access with a same-origin JSON POST, then refreshes the list", async () => {
    let granted = false;
    serve((url, _call, init) => {
      if (init?.method === "POST") {
        granted = true;
        return Response.json({ grant: { userId: "user-target-2" } }, { status: 201 });
      }
      return Response.json({
        grants: granted
          ? [{ userId: "user-target-2", grantedAt: "2026-12-08T08:00:00.000Z", grantedBy: "user-operator-1", revokedAt: null, revokedBy: null, reason: "On call cover" }]
          : [],
      });
    });
    open("/admin/grants");
    await screen.findByTestId("admin-grants-empty");
    const form = screen.getByTestId("admin-grant-form");
    const submit = within(form).getByRole("button", { name: "Grant access" }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    fireEvent.change(within(form).getByLabelText("User id"), { target: { value: " user-target-2 " } });
    fireEvent.change(within(form).getByLabelText("Reason"), { target: { value: "On call cover" } });
    expect(submit.disabled).toBe(false);
    fireEvent.click(submit);
    expect(text(await screen.findByTestId("admin-grant-done"))).toBe("Access granted to user-target-2.");
    expect(text((await screen.findAllByTestId("admin-grant-row"))[0])).toContain("user-target-2active");
    const post = adminInits[adminCalls.indexOf("POST /api/admin/grants")];
    expect(post?.method).toBe("POST");
    expect(new Headers(post?.headers).get("Content-Type")).toBe("application/json");
    expect(JSON.parse(String(post?.body))).toEqual({ userId: "user-target-2", reason: "On call cover" });
    expect(adminCalls).toEqual(["/api/admin/grants", "POST /api/admin/grants", "/api/admin/grants"]);
  });

  it("shows the server's refusal with its correlation id", async () => {
    serve((_url, _call, init) =>
      init?.method === "POST"
        ? Response.json(
            { error: "The user must exist and have a linked Google identity", correlationId: "corr-refused-1" },
            { status: 400, headers: { "x-correlation-id": "corr-refused-1" } },
          )
        : Response.json({ grants: [] }),
    );
    open("/admin/grants");
    await screen.findByTestId("admin-grants-empty");
    const form = screen.getByTestId("admin-grant-form");
    fireEvent.change(within(form).getByLabelText("User id"), { target: { value: "user-unknown" } });
    fireEvent.change(within(form).getByLabelText("Reason"), { target: { value: "Cover" } });
    fireEvent.click(within(form).getByRole("button", { name: "Grant access" }));
    const error = text(await screen.findByTestId("admin-grant-error"));
    expect(error).toContain("The user must exist and have a linked Google identity (HTTP 400)");
    expect(error).toContain("corr-refused-1");
    expect(screen.queryByTestId("admin-denied")).toBeNull();
  });

  it("revokes with a reason and shows a 409 refusal", async () => {
    serve((url, _call, init) =>
      init?.method === "POST"
        ? Response.json({ error: "The last usable grant cannot be revoked" }, { status: 409 })
        : Response.json({
            grants: [{ userId: "user-operator-1", grantedAt: "2026-12-01T08:00:00.000Z", grantedBy: null, revokedAt: null, revokedBy: null, reason: "First operator" }],
          }),
    );
    open("/admin/grants");
    fireEvent.click(await screen.findByRole("button", { name: "Revoke access for user-operator-1" }));
    const confirm = screen.getByRole("button", { name: "Confirm revoke" }) as HTMLButtonElement;
    expect(text(screen.getByTestId("admin-revoke-effect"))).toBe(
      "This also signs them out everywhere and revokes all their connector and API tokens. Their account stays.",
    );
    expect(confirm.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Reason for revoking user-operator-1"), { target: { value: "Rotation ended" } });
    fireEvent.click(confirm);
    expect(text(await screen.findByTestId("admin-revoke-error"))).toContain("The last usable grant cannot be revoked (HTTP 409)");
    const i = adminCalls.indexOf("POST /api/admin/grants/user-operator-1/revoke");
    expect(i).toBeGreaterThan(-1);
    expect(JSON.parse(String(adminInits[i]?.body))).toEqual({ reason: "Rotation ended" });
    expect(new Headers(adminInits[i]?.headers).get("Content-Type")).toBe("application/json");
  });
});

const STALE = 5 * 60_000;
describe("edge states (11 Dec)", () => {
  const T0 = Date.parse("2026-12-11T00:00:30.000Z");
  const at = (offsetMs: number) => new Date(T0 + offsetMs).toISOString();
  const freeze = () => {
    // Only the wall clock is fixed; timers keep running so queries resolve.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(T0);
  };

  it("queue delay: a real zero, a sub-second wait and a missing wait with items queued read differently", async () => {
    const base = sections().queue.data.workloads;
    serve(() =>
      overview({
        queue: ok({
          workloads: [
            { ...base[0], queued: 3, oldestQueuedSeconds: null },
            { ...base[1], queued: 1, oldestQueuedSeconds: 0 },
            { ...base[1], workload: "preview", queued: 1, oldestQueuedSeconds: 0.4 },
          ],
        }),
        exports: { ...sections().exports, data: { ...sections().exports.data, queued: 2, oldestQueuedSeconds: null } },
      }),
    );
    open("/admin");
    const rows = within(within(await card("queue")).getByRole("table", { name: "Queue workloads" })).getAllByRole("row");
    const oldest = (row: HTMLElement) => text(within(row).getAllByRole("cell")[3]);
    // Items are queued, so a missing wait is not reported; it is never "nothing queued".
    expect(oldest(rows[1])).toBe("not reported");
    // Zero is a measurement (whole seconds), with its unit; so is a sub-second wait.
    expect(oldest(rows[2])).toBe("0 s");
    expect(oldest(rows[3])).toBe("0 s");
    expect(text(await card("exports"))).toContain("Queued2 packages");
    expect(text(await card("exports"))).toContain("Oldest queuednot reported");
    expect(text(await card("exports"))).not.toContain("nothing queued");
  });

  it("freshness: stale only past exactly 5 minutes; a missing or future time is said, never shown as an age", async () => {
    freeze();
    serve(() =>
      overview({
        api: { ...sections().api, asOf: at(-STALE) },
        queue: { ...sections().queue, asOf: at(-STALE - 1000) },
        usage: { ...sections().usage, asOf: undefined },
        auth: { ...sections().auth, asOf: at(10 * 60_000) },
      }),
    );
    open("/admin");
    const freshness = async (id: string) => text(within(await card(id)).getByTestId("section-freshness"));
    expect(within(await card("api")).queryByTestId("section-stale")).toBeNull();
    expect(await freshness("api")).toMatch(/^as of 5 min ago \(2026-12-10 23:55:30 UTC\)$/);
    expect(text(within(await card("queue")).getByTestId("section-stale"))).toBe("stale");
    expect(await freshness("queue")).toContain("older than 5 min");
    // No time: said in words, and not claimed fresh or stale; the figures stay.
    expect(await freshness("usage")).toBe("as of time not reported");
    expect(within(await card("usage")).queryByTestId("section-stale")).toBeNull();
    expect(text(await card("usage"))).toContain("Users512");
    // A time ahead of this clock (clock skew) is not a negative age; its absolute time is kept.
    expect(await freshness("auth")).toBe("as of just now (2026-12-11 00:10:30 UTC)");
    expect(within(await card("auth")).queryByTestId("section-stale")).toBeNull();
  });

  it("one card recovers while another stays stale, and stale stays labelled while a refresh runs", async () => {
    freeze();
    let hold!: (r: Response) => void;
    const old = at(-7 * 60_000);
    serve((_url, call) =>
      call === 1
        ? overview({ queue: { ...unavailable("Queue source timed out"), asOf: at(0) }, auth: { ...sections().auth, asOf: old } })
        : call === 2
          ? new Promise<Response>((resolve) => { hold = resolve; })
          : overview({ queue: { ...sections().queue, asOf: at(0) }, auth: { ...sections().auth, asOf: old } }),
    );
    open("/admin");
    expect(text(within(await card("auth")).getByTestId("section-stale"))).toBe("stale");
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(text(screen.getByTestId("admin-refresh-status"))).toBe("Refreshing…"));
    // While the refresh runs, the old report keeps its stale label and its status.
    expect(text(within(await card("auth")).getByTestId("section-stale"))).toBe("stale");
    expect(text(within(await card("queue")).getByTestId("section-status"))).toBe("unavailable");
    await act(async () => hold(overview({ queue: { ...sections().queue, asOf: at(0) }, auth: { ...sections().auth, asOf: old } })));
    await waitFor(() => expect(text(within(screen.getByTestId("admin-section-queue")).getByTestId("section-status"))).toBe("ok"));
    expect(text(within(await card("queue")).getByTestId("section-recovered"))).toBe("recovered");
    expect(within(await card("queue")).queryByTestId("section-stale")).toBeNull();
    const auth = await card("auth");
    expect(text(within(auth).getByTestId("section-stale"))).toBe("stale");
    expect(within(auth).queryByTestId("section-recovered")).toBeNull();
    expect(text(screen.getByTestId("admin-refresh-status"))).toContain("recovered: Queue");
    expect(text(screen.getByTestId("admin-refresh-status"))).not.toContain("Sign-in");
  });

  it("keeps keyboard focus on the same incident link when a refresh adds a newer error above it", async () => {
    const errors = sections().api.data.recentErrors;
    const newer = { correlationId: "corr-ccc-333", route: "GET /api/takes/:id", status: 503, at: errors[0].at };
    serve((url, call) =>
      url.pathname !== "/api/admin/overview"
        ? Response.json({ error: "no" }, { status: 404 })
        : call === 1
          ? overview()
          : overview({ api: { ...sections().api, data: { ...sections().api.data, recentErrors: [newer, ...errors] } } }),
    );
    open("/admin");
    const link = within(await card("api")).getByRole("link", { name: "Incident corr-bbb-222" });
    link.focus();
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(screen.getByRole("link", { name: "Incident corr-ccc-333" })).toBeTruthy());
    // The focused element is still the link to corr-bbb-222, not whatever now sits in its row.
    expect((document.activeElement as HTMLElement).dataset.incidentLink).toBe("corr-bbb-222");
    expect(document.activeElement?.getAttribute("href")).toBe("/admin/incidents/corr-bbb-222");
    // Same timestamps, distinct rows.
    const rows = within(within(await card("api")).getByRole("table", { name: "Recent API errors, last 24 h" })).getAllByRole("row");
    expect(rows.slice(1).map((r) => text(r.querySelector("a")!))).toEqual(["corr-ccc-333", "corr-aaa-111", "corr-bbb-222"]);
  });

  it("opens a correlation id with punctuation from the overview and keeps it exact through Back", async () => {
    const id = "corr/a?b#c%d.e";
    const errors = [{ correlationId: id, route: "GET /api/packages/:id", status: 500, at: "2026-12-08T09:41:00.000Z" }];
    serve((url) =>
      url.pathname === "/api/admin/overview"
        ? overview({ api: { ...sections().api, data: { ...sections().api.data, recentErrors: errors } } })
        : Response.json({ correlationId: id, route: "GET /api/packages/:id", status: 500, at: errors[0].at, durationMs: 12, job: null, export: null }),
    );
    open("/admin");
    fireEvent.click(within(await card("api")).getByRole("link", { name: `Incident ${id}` }));
    expect(text(await screen.findByTestId("admin-incident"))).toContain(`Correlation id${id}`);
    expect(adminCalls.at(-1)).toBe(`/api/admin/incidents/${encodeURIComponent(id)}`);
    expect(screen.getByRole("heading", { level: 2, name: `Incident ${id}` })).toBeTruthy();
    act(() => window.history.back());
    await waitFor(() => expect((document.activeElement as HTMLElement).dataset.incidentLink).toBe(id));
  });

  const row = (n: number, at: string, action = "grant.create") => ({
    id: `edge-${n}`, at, actorUserId: n % 2 ? "user-a" : "user-b", action, target: `user-${n}`, reason: null, outcome: "success", correlationId: `corr-edge-${n}`,
  });
  const rows = [row(1, "2026-12-11T00:00:00.000Z"), row(2, "2026-12-10T23:59:59.000Z", "grant.revoke"), row(3, "2026-12-10T23:59:59.000Z")];
  const answer = (url: URL) =>
    Response.json({
      entries: rows.filter((r) => (!url.searchParams.get("actor") || r.actorUserId === url.searchParams.get("actor")) && (!url.searchParams.get("action") || r.action === url.searchParams.get("action"))),
      nextCursor: null,
    });
  const shown = () => screen.getAllByTestId("admin-audit-row").map((r) => text(r));

  it("audit: two filters together, one cleared alone, then Clear restores the original rows across midnight", async () => {
    serve(answer);
    open("/admin/audit");
    await screen.findByRole("table");
    const original = shown();
    // Midnight UTC either side, in the one absolute form, rows with one timestamp kept apart.
    expect(original.map((r) => r.slice(0, 23))).toEqual(["2026-12-11 00:00:00 UTC", "2026-12-10 23:59:59 UTC", "2026-12-10 23:59:59 UTC"]);
    fireEvent.change(screen.getByLabelText("Actor user id"), { target: { value: "user-a" } });
    fireEvent.change(screen.getByLabelText("Action"), { target: { value: "grant.create" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply filters" }));
    await waitFor(() => expect(window.location.search).toBe("?actor=user-a&action=grant.create"));
    await waitFor(() => expect(shown()).toHaveLength(2));
    fireEvent.change(screen.getByLabelText("Action"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply filters" }));
    await waitFor(() => expect(window.location.search).toBe("?actor=user-a"));
    expect((screen.getByLabelText("Actor user id") as HTMLInputElement).value).toBe("user-a");
    expect(adminCalls.at(-1)).toBe("/api/admin/audit?actor=user-a");
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    await waitFor(() => expect(window.location.search).toBe(""));
    await waitFor(() => expect(shown()).toEqual(original));
  });

  it("audit: a page that arrives after the filters changed is not added to the new results", async () => {
    let late!: (r: Response) => void;
    serve((url) =>
      url.searchParams.get("cursor")
        ? new Promise<Response>((resolve) => { late = resolve; })
        : url.searchParams.get("action")
          ? Response.json({ entries: [row(9, "2026-12-09T10:00:00.000Z", "grant.revoke")], nextCursor: null })
          : Response.json({ entries: rows.slice(0, 2), nextCursor: "page-2" }),
    );
    open("/admin/audit");
    fireEvent.click(await screen.findByRole("button", { name: "Load more" }));
    await waitFor(() => expect(adminCalls.at(-1)).toBe("/api/admin/audit?cursor=page-2"));
    fireEvent.change(screen.getByLabelText("Action"), { target: { value: "grant.revoke" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply filters" }));
    await waitFor(() => expect(shown()).toHaveLength(1));
    await act(async () => late(Response.json({ entries: [rows[2]], nextCursor: null })));
    expect(shown()).toHaveLength(1);
    expect(shown()[0]).toContain("corr-edge-9");
    expect(text(screen.getByTestId("admin-audit-count"))).toBe("1 entry shown · end of history");
  });

  it("audit: leaving while the history is still loading shows the overview only, and returning loads it", async () => {
    let late!: (r: Response) => void;
    serve((url, call) => (url.pathname === "/api/admin/overview" ? overview() : call === 1 ? new Promise<Response>((resolve) => { late = resolve; }) : answer(url)));
    open("/admin/audit");
    await screen.findByTestId("admin-loading");
    fireEvent.click(screen.getByRole("link", { name: "Overview" }));
    await card("api");
    await act(async () => late(answer(new URL("http://console.test/api/admin/audit"))));
    expect(screen.queryByTestId("admin-audit-row")).toBeNull();
    expect(screen.queryByTestId("admin-failed")).toBeNull();
    fireEvent.click(screen.getByRole("link", { name: "Audit history" }));
    await waitFor(() => expect(shown()).toHaveLength(3));
  });

  it("letter shortcuts do not fire while typing in console fields, and do outside them", async () => {
    serve((url) => (url.pathname === "/api/admin/overview" ? overview() : answer(url)));
    open("/admin/audit");
    await screen.findByRole("table");
    // "s" opens Studio anywhere else in the app.
    for (const label of ["Actor user id", "Action"]) {
      const field = screen.getByLabelText(label);
      field.focus();
      fireEvent.keyDown(field, { key: "s" });
      expect(window.location.pathname).toBe("/admin/audit");
    }
    fireEvent.click(screen.getByRole("link", { name: "Overview" }));
    const lookup = await screen.findByLabelText("Correlation id");
    lookup.focus();
    fireEvent.keyDown(lookup, { key: "s" });
    expect(window.location.pathname).toBe("/admin");
    fireEvent.keyDown(document.body, { key: "s" });
    await waitFor(() => expect(window.location.pathname).toBe("/dashboard"));
  });

  it("access refused on a later view: focus lands on the denied message, not the page body", async () => {
    serve((url) => (url.pathname === "/api/admin/overview" ? Response.json({ error: "Forbidden" }, { status: 403 }) : answer(url)));
    open("/admin/audit");
    await screen.findByRole("table");
    const tab = screen.getByRole("link", { name: "Overview" });
    tab.focus();
    fireEvent.click(tab);
    const denied = await screen.findByTestId("admin-denied");
    await waitFor(() => expect(denied.contains(document.activeElement)).toBe(true));
  });

  it("read-only navigation across every view sends GET requests only", async () => {
    serve((url) =>
      url.pathname === "/api/admin/overview" ? overview() : url.pathname.startsWith("/api/admin/audit") ? answer(url) : url.pathname === "/api/admin/grants" ? Response.json({ grants: [] }) : Response.json({ ...rows[0], correlationId: "corr-aaa-111", route: "GET /x", status: 500, durationMs: 1, job: null, export: null }),
    );
    open("/admin");
    fireEvent.click(within(await card("api")).getByRole("link", { name: "Incident corr-aaa-111" }));
    await screen.findByTestId("admin-incident");
    fireEvent.click(screen.getByTestId("link-admin-back"));
    fireEvent.click(await screen.findByRole("button", { name: "Refresh" }));
    fireEvent.click(screen.getByRole("link", { name: "Audit history" }));
    await screen.findByRole("table");
    fireEvent.change(screen.getByLabelText("Action"), { target: { value: "grant.revoke" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply filters" }));
    await waitFor(() => expect(shown()).toHaveLength(1));
    fireEvent.click(screen.getByRole("link", { name: "Grants" }));
    await waitFor(() => expect(adminCalls).toContain("/api/admin/grants"));
    expect(adminCalls.length).toBeGreaterThanOrEqual(6);
    expect(adminInits.every((init) => (init?.method ?? "GET") === "GET" && init?.body === undefined)).toBe(true);
  });

  it("a detail that expired after the list showed it says so, and Back returns to filtered audit", async () => {
    serve((url) =>
      url.pathname === "/api/admin/overview"
        ? overview()
        : url.pathname.startsWith("/api/admin/audit")
          ? Response.json({ entries: [], nextCursor: null })
          : Response.json({ error: "Not found" }, { status: 404 }),
    );
    open("/admin/audit?action=grant.revoke");
    await screen.findByTestId("admin-audit-empty");
    fireEvent.click(screen.getByRole("link", { name: "Overview" }));
    fireEvent.click(within(await card("api")).getByRole("link", { name: "Incident corr-aaa-111" }));
    expect(text(await screen.findByTestId("admin-incident-missing"))).toContain("No incident is recorded");
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    act(() => window.history.back());
    await waitFor(() => expect(window.location.pathname).toBe("/admin"));
    await waitFor(() => expect((document.activeElement as HTMLElement).dataset.incidentLink).toBe("corr-aaa-111"));
    act(() => window.history.back());
    await waitFor(() => expect((screen.getByLabelText("Action") as HTMLInputElement).value).toBe("grant.revoke"));
    expect(window.location.search).toBe("?action=grant.revoke");
    expect(text(await screen.findByTestId("admin-audit-empty"))).toBe("No audit entries match these filters.");
  });
});
