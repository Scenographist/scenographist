import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getQueryFn, queryClient } from "@/lib/queryClient";
import App from "@/App";
import LandingPage, { plansFromProducts } from "./landing";
import * as content from "./landing-content";
import { PLANS } from "@shared/plans";

afterEach(() => {
  cleanup();
  // App uses the shared client; drop the cached session between tests.
  queryClient.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  window.history.replaceState(null, "", "/");
});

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

const products = (overrides: Partial<Record<"concept" | "studio" | "production", unknown>> = {}) => ({
  data: (["concept", "studio", "production"] as const)
    .map((tier, i) => ({
      id: `prod_${tier}`,
      name: `${tier} plan`,
      description: `${tier} description from Stripe`,
      active: true,
      metadata: { tier },
      prices: [
        { id: `price_${tier}_y`, unit_amount: 99000, currency: "usd", recurring: { interval: "year" }, active: true, lookup_key: null },
        { id: `price_${tier}`, unit_amount: [1900, 4900, 9900][i], currency: "usd", recurring: { interval: "month" }, active: true, lookup_key: tier },
      ],
      ...(overrides[tier] as object | undefined),
    }))
    .filter((p) => overrides[p.metadata.tier] !== null),
});

// Authored contract fixtures, not live plan prices or a currency availability claim.
it.each([
  ['jpy', 1200, '¥1,200'],
  ['krw', 9900, '₩9,900'],
  ['mga', 1234, 'MGA\u00a01,234'],
  ['isk', 500, 'ISK\u00a05'],
  ['ugx', 500, 'UGX\u00a05'],
  ['huf', 1045, 'HUF\u00a010.45'],
  ['twd', 80045, 'NT$800.45'],
  ['usd', 1950, '$19.50'],
  ['usd', 0, 'Free'],
  ['usd', Number.MAX_SAFE_INTEGER, '$90,071,992,547,409.91'],
] as const)('displays the supplied %s minor-unit amount %s exactly', (currency, unit_amount, expected) => {
  const fixture = products({ concept: { prices: [{ ...products().data[0].prices[1], currency, unit_amount }] } }).data;
  const before = structuredClone(fixture);
  expect(plansFromProducts(fixture)[0].price).toBe(expected);
  expect(fixture).toEqual(before);
});

it.each([NaN, Infinity, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])('refuses malformed unit_amount %s as a plan quote', unit_amount => {
  const fixture = products({ concept: { prices: [{ ...products().data[0].prices[1], unit_amount }] } }).data;
  expect(plansFromProducts(fixture)[0].price).toBeNull();
});

it.each(['ZZZ', 'not-a-currency', ' USD '])('refuses unrecognized currency %s', currency => {
  const fixture = products({ concept: { prices: [{ ...products().data[0].prices[1], currency }] } }).data;
  expect(plansFromProducts(fixture)[0].price).toBeNull();
});

it('does not present an explicitly metered unit rate as a fixed monthly quote', () => {
  const fixture = products({ concept: { prices: [{ ...products().data[0].prices[1], recurring: { interval: 'month', usage_type: 'metered' } }] } }).data;
  expect(plansFromProducts(fixture)[0].price).toBeNull();
});

function serve(routes: Record<string, { status: number; body?: unknown } | (() => Promise<Response>)>) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    const key = Object.keys(routes).find((k) => url.startsWith(k));
    if (!key) return new Response("not found", { status: 404 });
    const route = routes[key];
    if (typeof route === "function") return route();
    return new Response(JSON.stringify(route.body ?? {}), { status: route.status });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function withClient(ui: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { queryFn: getQueryFn({ on401: "throw" }), retry: false } } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

it("shows the landing to anonymous visitors at /", async () => {
  serve({ "/api/auth/user": { status: 401 }, "/api/stripe/products": { status: 200, body: products() } });
  render(<App />);
  expect(await screen.findByRole("heading", { level: 1, name: /Imagine the space\. Build it for real\./ })).toBeTruthy();
  expect(screen.getByRole("link", { name: "Log in" }).getAttribute("href")).toBe("/login");
  expect(screen.getByRole("link", { name: "Open studio" }).getAttribute("href")).toBe("/login");
  expect(screen.getByRole("link", { name: "Start designing →" }).getAttribute("href")).toBe("/login");
  expect(screen.getByRole("link", { name: "Skip to content" }).getAttribute("href")).toBe("#main");
  expect(screen.getByRole("main")).toBeTruthy();
  const footer = screen.getByRole("navigation", { name: "Footer" });
  // Help opens the public articles in this app (#550), from the header and the footer.
  const help = screen.getAllByRole("link", { name: "Help" });
  expect(help.map((link) => link.getAttribute("href"))).toEqual(["/knowledge", "/knowledge"]);
  expect(within(footer).getByRole("link", { name: "Terms" }).getAttribute("href")).toBe("https://scenographist.com/tos");
  expect(within(footer).getByRole("link", { name: "Privacy" }).getAttribute("href")).toBe("https://scenographist.com/privacy-policy");
});

it("renders the existing login form at /login for anonymous visitors", async () => {
  window.history.replaceState(null, "", "/login");
  serve({ "/api/auth/user": { status: 401 } });
  render(<App />);
  expect(await screen.findByTestId("button-login-email")).toBeTruthy();
  expect(screen.queryByRole("heading", { level: 1, name: /Imagine the space/ })).toBeNull();
});

it("keeps other anonymous paths on the login form", async () => {
  window.history.replaceState(null, "", "/studio/abc");
  serve({ "/api/auth/user": { status: 401 } });
  render(<App />);
  expect(await screen.findByTestId("button-login-email")).toBeTruthy();
});

it("redirects signed-in visitors at / to /dashboard", async () => {
  serve({ "/api/auth/user": { status: 200, body: { id: "u1", email: "owner@scenographist.test", firstName: "Maya" } } });
  render(<App />);
  await waitFor(() => expect(window.location.pathname).toBe("/dashboard"));
  expect(screen.queryByRole("heading", { level: 1, name: /Imagine the space/ })).toBeNull();
});

it("redirects signed-in visitors at /login to /dashboard", async () => {
  window.history.replaceState(null, "", "/login");
  serve({ "/api/auth/user": { status: 200, body: { id: "u1", email: "owner@scenographist.test", firstName: "Maya" } } });
  render(<App />);
  await waitFor(() => expect(window.location.pathname).toBe("/dashboard"));
});

it("points Open studio at /studio when signed in", () => {
  serve({ "/api/stripe/products": { status: 200, body: products() } });
  withClient(<LandingPage signedIn />);
  expect(screen.getByRole("link", { name: "Open studio" }).getAttribute("href")).toBe("/dashboard");
  expect(screen.queryByRole("link", { name: "Log in" })).toBeNull();
});

it("shows Stripe's monthly prices, with Studio highlighted and checkout redirects", async () => {
  serve({ "/api/stripe/products": { status: 200, body: products() } });
  withClient(<LandingPage />);
  const studio = await screen.findByTestId("plan-studio");
  expect(within(studio).getByText("$49")).toBeTruthy();
  // The app says what a plan gives, not a text kept in Stripe.
  expect(within(studio).getByText(PLANS[1].description)).toBeTruthy();
  expect(screen.queryByText(/description from Stripe/)).toBeNull();
  expect(within(studio).getByRole("link", { name: "Start Studio →" }).getAttribute("href")).toBe("/login?next=checkout&tier=studio");
  expect(within(screen.getByTestId("plan-concept")).getByText("$19")).toBeTruthy();
  const production = within(screen.getByTestId("plan-production"));
  expect(production.getByText("Not open yet")).toBeTruthy();
  expect(production.queryByRole("link")).toBeNull();
  // No design sample price is shown.
  expect(screen.queryByText("$29")).toBeNull();
  expect(screen.queryByText("$79")).toBeNull();
});

it("shows skeleton plan cards while prices load", async () => {
  let release!: () => void;
  serve({
    "/api/stripe/products": () =>
      new Promise<Response>((resolve) => {
        release = () => resolve(new Response(JSON.stringify(products()), { status: 200 }));
      }),
  });
  withClient(<LandingPage />);
  expect(screen.getByTestId("plan-skeleton-studio")).toBeTruthy();
  expect(screen.getByRole("region", { name: "Choose your creative tier" }).getAttribute("aria-busy")).toBe("true");
  await act(async () => release());
  expect(await screen.findByTestId("plan-studio")).toBeTruthy();
});

it("shows Price unavailable when billing is not configured", async () => {
  serve({ "/api/stripe/products": { status: 503, body: { error: "Billing is not configured" } } });
  withClient(<LandingPage />);
  expect(await screen.findByText(/Payment is unavailable: billing is not set up yet/)).toBeTruthy();
  const concept = screen.getByTestId("plan-concept");
  expect(within(concept).getByText("Free")).toBeTruthy();
  expect(within(concept).getByRole("link", { name: "Choose Concept" }).getAttribute("href")).toBe("/login");
  for (const tier of ["studio", "production"]) {
    const plan = screen.getByTestId(`plan-${tier}`);
    expect(within(plan).getByText("Price unavailable")).toBeTruthy();
    expect(within(plan).getByText(tier === "studio" ? "Cannot be bought right now" : "Not open yet")).toBeTruthy();
    expect(within(plan).queryByRole("link")).toBeNull();
  }
  expect(screen.queryByText(/Prices could not be loaded/)).toBeNull();
});

it("keeps the generic notice when prices fail for another reason", async () => {
  serve({ "/api/stripe/products": { status: 500, body: { error: "boom" } } });
  withClient(<LandingPage />);
  expect(await screen.findByText(/Prices could not be loaded/)).toBeTruthy();
  expect(screen.queryByText(/Payment is unavailable/)).toBeNull();
});

it("offers paid plans again after a retry loads the prices, and keeps keyboard focus", async () => {
  let up = false;
  serve({ "/api/stripe/products": async () => up ? Response.json(products()) : Response.json({ error: "boom" }, { status: 502 }) });
  withClient(<LandingPage />);
  const retry = await screen.findByTestId("button-retry-prices");
  retry.focus();
  await act(async () => retry.click());
  expect(within(screen.getByTestId("plan-studio")).queryByRole("link")).toBeNull();
  expect(screen.getByTestId("button-retry-prices").textContent).toBe("Try loading prices again");
  up = true;
  await act(async () => screen.getByTestId("button-retry-prices").click());
  await waitFor(() => expect(within(screen.getByTestId("plan-studio")).getByRole("link").getAttribute("href")).toBe("/login?next=checkout&tier=studio"));
  expect(screen.queryByTestId("button-retry-prices")).toBeNull();
  expect(document.activeElement?.textContent).toBe("Prices loaded.");
});

it("shows Price unavailable for a tier with no active monthly price", () => {
  const cards = plansFromProducts(
    products({
      studio: { prices: [{ id: "p", unit_amount: 4900, currency: "usd", recurring: { interval: "year" }, active: true, lookup_key: null }] },
      production: null,
    }).data as never,
  );
  expect(cards.map((c) => c.price)).toEqual(["$19", null, null]);
});

it("shows the scene concepts with truthful captions and descriptive alt text", () => {
  serve({ "/api/stripe/products": { status: 200, body: products() } });
  withClient(<LandingPage />);
  const stage = screen.getByTestId("landing-hero-stage");
  expect(within(stage).getAllByRole("img", { hidden: true })).toHaveLength(6);
  expect(screen.getByRole("heading", { name: "Scene concepts" })).toBeTruthy();
  expect(screen.queryByText(/Made with Scenographist/)).toBeNull();
  // Design sample project names are not used as captions.
  for (const name of ["Orbital Opera", "Derelict freighter", "Palace of the Sun King"]) expect(screen.queryByText(new RegExp(name))).toBeNull();
  for (const item of content.SHOWCASE) {
    expect(item.src).toMatch(/^\/landing\/scenographist-[a-z0-9]+\.webp$/);
    expect(item.kind).toMatch(/^Scene concept · /);
    expect(item.alt.length).toBeGreaterThan(30);
  }
  expect(screen.getByRole("link", { name: "See the concepts" }).getAttribute("href")).toBe("#work");
  expect(screen.getByRole("link", { name: "Concepts" }).getAttribute("href")).toBe("#work");
});

it("does not render the stage or grid when no image has a source", () => {
  vi.spyOn(content, "SHOWCASE", "get").mockReturnValue(content.SHOWCASE.map(({ src: _src, ...rest }) => rest));
  serve({ "/api/stripe/products": { status: 200, body: products() } });
  withClient(<LandingPage />);
  expect(screen.queryByTestId("landing-hero-stage")).toBeNull();
  expect(screen.queryByRole("heading", { name: "Scene concepts" })).toBeNull();
  expect(screen.getByRole("link", { name: "See the plans" }).getAttribute("href")).toBe("#plans");
});

const cleared = content.SHOWCASE.map((s, i) => ({ ...s, src: s.src ?? `/landing/test-${i}.webp` }));

it("crossfades cleared images every 5 s, stops on a manual pick, and lazy-loads all but the first", async () => {
  vi.spyOn(content, "SHOWCASE", "get").mockReturnValue(cleared);
  vi.useFakeTimers();
  serve({ "/api/stripe/products": { status: 200, body: products() } });
  withClient(<LandingPage />);
  const stage = screen.getByTestId("landing-hero-stage");
  const imgs = stage.querySelectorAll("img");
  expect(imgs[0].getAttribute("loading")).toBe("eager");
  expect(imgs[1].getAttribute("loading")).toBe("lazy");
  const dots = within(stage).getAllByRole("button");
  expect(dots[0].getAttribute("aria-pressed")).toBe("true");
  act(() => vi.advanceTimersByTime(5000));
  expect(dots[1].getAttribute("aria-pressed")).toBe("true");
  act(() => dots[4].click());
  expect(dots[4].getAttribute("aria-pressed")).toBe("true");
  act(() => vi.advanceTimersByTime(15000));
  expect(dots[4].getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByRole("heading", { name: "Scene concepts" })).toBeTruthy();
});

it("does not auto-advance with prefers-reduced-motion", () => {
  vi.spyOn(content, "SHOWCASE", "get").mockReturnValue(cleared);
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("reduce"), media: query, addEventListener: () => {}, removeEventListener: () => {} }));
  vi.useFakeTimers();
  serve({ "/api/stripe/products": { status: 200, body: products() } });
  withClient(<LandingPage />);
  const dots = within(screen.getByTestId("landing-hero-stage")).getAllByRole("button");
  act(() => vi.advanceTimersByTime(20000));
  expect(dots[0].getAttribute("aria-pressed")).toBe("true");
});
