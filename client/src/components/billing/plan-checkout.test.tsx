import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { queryClient } from "@/lib/queryClient";
import { markCheckoutPending, rememberPlanIntent, stripeRedirect } from "@/lib/plan-checkout";
import { CONFIRMING_CHECK_MS } from "@/hooks/use-checkout-confirming";
import { REFRESH_AFTER_MS } from "./plan-checkout-runner";
import App from "@/App";
import { answerPaged } from "@/test/paged-answer";

// Authored fixtures, not live plan prices.
const products = {
  data: (["concept", "studio", "production"] as const).map((tier, i) => ({
    id: `prod_${tier}`,
    name: `${tier[0].toUpperCase()}${tier.slice(1)} Plan`,
    description: null,
    active: true,
    metadata: { tier },
    prices: [
      { id: `price_${tier}`, unit_amount: [0, 4900, 9900][i], currency: "usd", recurring: { interval: "month" }, active: true, lookup_key: tier },
    ],
  })),
};
const user = (tier: string, customer: string | null = null, status: string | null = null) => ({
  id: "u1",
  email: "owner@scenographist.test",
  firstName: "Maya",
  subscriptionTier: tier,
  stripeCustomerId: customer,
  subscriptionStatus: status,
});

let posts: Array<[string, unknown]> = [];
// Set to true to answer /api/stripe/products as the Worker does without Stripe keys.
let billingOff = false;
let userFetches = 0;
/** GET /api/billing/status; null answers as an older or broken server would. */
let status: () => object | null = () => null;
function serve(me: object | null | (() => object | null)) {
  posts = [];
  userFetches = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === "POST") {
        posts.push([url, init.body ? JSON.parse(String(init.body)) : null]);
        if (url === "/api/stripe/checkout") return Response.json({ url: "https://checkout.stripe.test/s" });
        if (url === "/api/stripe/portal") return Response.json({ url: "https://billing.stripe.test/p" });
      }
      if (url.startsWith("/api/auth/user")) {
        userFetches++;
        const body = typeof me === "function" ? me() : me;
        return body ? Response.json(body) : Response.json({ message: "Not authenticated" }, { status: 401 });
      }
      if (url.startsWith("/api/stripe/products")) {
        return billingOff ? Response.json({ error: "Billing is not configured" }, { status: 503 }) : Response.json(products);
      }
      if (url === "/api/billing/status") {
        const body = status();
        return body ? Response.json(body) : Response.json({ error: "Unavailable" }, { status: 503 });
      }
      return answerPaged(String(input), () => Response.json([]));
    }),
  );
}

let go: ReturnType<typeof vi.fn<(url: string) => void>>;
beforeEach(() => {
  go = vi.fn<(url: string) => void>();
  vi.spyOn(stripeRedirect, "go").mockImplementation(go);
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
  billingOff = false;
  status = () => null;
  cleanup();
  queryClient.clear();
  sessionStorage.clear();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

it("keeps a plan picked on the landing page through sign-in and says checkout follows", async () => {
  window.history.replaceState(null, "", "/login?next=checkout&tier=studio");
  serve(null);
  render(<App />);
  expect((await screen.findByTestId("text-plan-intent")).textContent).toContain("continue to Studio checkout");
  expect(JSON.parse(sessionStorage.getItem("scenographist.plan-intent")!).tier).toBe("studio");
  // The visitor can drop the plan before signing in.
  fireEvent.click(screen.getByTestId("button-skip-plan-intent"));
  expect(screen.queryByTestId("text-plan-intent")).toBeNull();
  expect(sessionStorage.getItem("scenographist.plan-intent")).toBeNull();
});

it("keeps the plan through a failed Google return but forgets it on a plain login visit", async () => {
  rememberPlanIntent("studio");
  window.history.replaceState(null, "", "/login?error=google_failed");
  serve(null);
  render(<App />);
  expect((await screen.findByTestId("text-plan-intent")).textContent).toContain("Studio checkout");
  cleanup();
  window.history.replaceState(null, "", "/login");
  render(<App />);
  await screen.findByText(/Sign in to continue/);
  expect(screen.queryByTestId("text-plan-intent")).toBeNull();
  expect(sessionStorage.getItem("scenographist.plan-intent")).toBeNull();
});

it.each(["concept", "production"])("does not remember the free plan or one that is not open (%s)", async (tier) => {
  window.history.replaceState(null, "", `/login?next=checkout&tier=${tier}`);
  serve(null);
  render(<App />);
  await screen.findByText(/Sign in to continue/);
  expect(screen.queryByTestId("text-plan-intent")).toBeNull();
  expect(sessionStorage.getItem("scenographist.plan-intent")).toBeNull();
});

it("starts checkout for the remembered plan once a free user is signed in", async () => {
  rememberPlanIntent("studio");
  window.history.replaceState(null, "", "/dashboard");
  serve(user("concept"));
  render(<App />);
  await waitFor(() => expect(go).toHaveBeenCalledWith("https://checkout.stripe.test/s"));
  expect(posts).toEqual([["/api/stripe/checkout", { priceId: "price_studio" }]]);
  expect(sessionStorage.getItem("scenographist.plan-intent")).toBeNull();
});

it("sends a paying subscriber to the billing portal instead of a second subscription", async () => {
  rememberPlanIntent("studio");
  window.history.replaceState(null, "", "/dashboard");
  serve(user("production", "cus_1"));
  render(<App />);
  await waitFor(() => expect(go).toHaveBeenCalledWith("https://billing.stripe.test/p"));
  expect(posts.map(([url]) => url)).toEqual(["/api/stripe/portal"]);
});

it("does not start checkout for the plan the user already has", async () => {
  rememberPlanIntent("studio");
  window.history.replaceState(null, "", "/dashboard");
  serve(user("studio", "cus_1"));
  render(<App />);
  expect(await screen.findByText("You are already on the Studio plan.")).toBeTruthy();
  expect(posts).toEqual([]);
  expect(go).not.toHaveBeenCalled();
});

it("on return from Stripe, blocks a second checkout and keeps checking until the plan is recorded", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  let tier = "concept";
  window.history.replaceState(null, "", "/projects?checkout=success&view=grid");
  serve(() => user(tier, tier === "concept" ? null : "cus_1", tier === "concept" ? null : "active"));
  render(<App />);
  expect(await screen.findByText("Thanks — confirming your payment")).toBeTruthy();
  expect(window.location.search).toBe("?view=grid&show=projects");
  expect(localStorage.getItem("scenographist.checkout-pending")).not.toBeNull();
  // Still recorded as free: the plan page offers no second checkout.
  const before = userFetches;
  await vi.advanceTimersByTimeAsync(REFRESH_AFTER_MS[3]);
  expect(userFetches).toBeGreaterThan(before + 2);
  // The webhook records the plan; the next check picks it up.
  tier = "studio";
  await vi.advanceTimersByTimeAsync(REFRESH_AFTER_MS[4] - REFRESH_AFTER_MS[3]);
  expect(await screen.findByText("Your Studio plan is active")).toBeTruthy();
  expect(localStorage.getItem("scenographist.checkout-pending")).toBeNull();
  vi.useRealTimers();
});

it("shows Confirming payment instead of a second checkout while Stripe confirms", async () => {
  markCheckoutPending();
  window.history.replaceState(null, "", "/settings");
  serve(user("concept"));
  render(<App />);
  await waitFor(() => expect(screen.getByTestId("button-plan-studio").textContent).toBe("Confirming payment…"));
  expect((screen.getByTestId("button-plan-production") as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByTestId("button-plan-studio") as HTMLButtonElement).disabled).toBe(true);
});

it("shows a payment made on another device, then its plan, without a reload", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  let tier = "concept", pendingCheckout = "confirming";
  status = () => ({ tier, status: tier === "concept" ? null : "active", pendingCheckout });
  window.history.replaceState(null, "", "/settings");
  serve(() => user(tier, "cus_1", tier === "concept" ? null : "active"));
  render(<App />);
  // This browser has no note of its own.
  expect(localStorage.getItem("scenographist.checkout-pending")).toBeNull();
  await waitFor(() => expect(screen.getByTestId("button-plan-studio").textContent).toBe("Confirming payment…"));
  expect((screen.getByTestId("button-plan-studio") as HTMLButtonElement).disabled).toBe(true);
  tier = "studio";
  pendingCheckout = "none";
  await vi.advanceTimersByTimeAsync(CONFIRMING_CHECK_MS);
  await waitFor(() => expect(within(screen.getByTestId("plan-card-studio")).getByText("Current")).toBeTruthy());
  expect(screen.getByTestId("button-plan-concept").textContent).toBe("Downgrade in billing");
  vi.useRealTimers();
});

it.each(["none", "open"])("offers the plans again when the server says %s, whatever this browser noted", async (pendingCheckout) => {
  markCheckoutPending();
  status = () => ({ tier: "concept", status: null, pendingCheckout });
  window.history.replaceState(null, "", "/settings");
  serve(user("concept"));
  render(<App />);
  await waitFor(() => expect(screen.getByTestId("button-plan-studio").textContent).toBe("Choose Studio · $49 a month"));
});

it("does not start a remembered plan's checkout while a payment from another device is being confirmed", async () => {
  rememberPlanIntent("studio");
  status = () => ({ tier: "concept", status: null, pendingCheckout: "confirming" });
  window.history.replaceState(null, "", "/dashboard");
  serve(user("concept"));
  render(<App />);
  expect(await screen.findByText(/still being confirmed/)).toBeTruthy();
  expect(posts).toEqual([]);
});

it("reports a cancelled checkout without marking anything pending", async () => {
  window.history.replaceState(null, "", "/projects?checkout=cancelled");
  serve(user("concept"));
  render(<App />);
  expect(await screen.findByText("Checkout cancelled")).toBeTruthy();
  expect(screen.getByText("Nothing was charged.")).toBeTruthy();
  expect(window.location.search).toBe("?show=projects");
  expect(localStorage.getItem("scenographist.checkout-pending")).toBeNull();
});

it("sends a subscriber whose payment failed to the portal, not to a second checkout", async () => {
  rememberPlanIntent("studio");
  window.history.replaceState(null, "", "/dashboard");
  serve(user("concept", "cus_1", "past_due"));
  render(<App />);
  await waitFor(() => expect(go).toHaveBeenCalledWith("https://billing.stripe.test/p"));
  expect(posts.map(([url]) => url)).toEqual(["/api/stripe/portal"]);
});

it("Settings shows Stripe prices and the stored plan, and buys a plan through Stripe", async () => {
  window.history.replaceState(null, "", "/settings");
  serve(user("concept"));
  render(<App />);
  await waitFor(() => expect((screen.getByTestId("text-plan-price-studio")).textContent).toContain("$49 a month"));
  expect((screen.getByTestId("text-plan-price-production")).textContent).toContain("$99 a month");
  expect((screen.getByTestId("text-plan-price-concept")).textContent).toContain("Free");
  expect(within(screen.getByTestId("plan-card-concept")).getByText("Current")).toBeTruthy();
  expect((screen.getByTestId("button-plan-concept") as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByTestId("button-manage-billing") as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByText("Available after your first subscription")).toBeTruthy();
  // Production has a price in Stripe and is still not sold.
  expect(screen.getByTestId("button-plan-production").textContent).toBe("Not open yet");
  fireEvent.click(screen.getByTestId("button-plan-production"));
  expect(posts).toEqual([]);
  fireEvent.click(screen.getByTestId("button-plan-studio"));
  await waitFor(() => expect(go).toHaveBeenCalledWith("https://checkout.stripe.test/s"));
  expect(posts).toEqual([["/api/stripe/checkout", { priceId: "price_studio" }]]);
  expect(screen.queryByText(/Demo/)).toBeNull();
});

it("Settings sends a subscriber's plan changes and Manage billing to the portal", async () => {
  window.history.replaceState(null, "", "/settings");
  serve(user("studio", "cus_1"));
  render(<App />);
  // The portal is not offered as a way into a plan that is not open.
  await waitFor(() => expect((screen.getByTestId("button-plan-production")).textContent).toBe("Not open yet"));
  expect(within(screen.getByTestId("plan-card-studio")).getByText("Current")).toBeTruthy();
  expect((screen.getByTestId("button-plan-concept")).textContent).toContain("Downgrade in billing");
  fireEvent.click(screen.getByTestId("button-manage-billing"));
  await waitFor(() => expect(go).toHaveBeenCalledWith("https://billing.stripe.test/p"));
  expect(posts.map(([url]) => url)).toEqual(["/api/stripe/portal"]);
});

it("says payment is unavailable and sends no checkout when billing is not set up (#132)", async () => {
  billingOff = true;
  rememberPlanIntent("studio");
  window.history.replaceState(null, "", "/dashboard");
  serve(user("concept"));
  render(<App />);
  expect(await screen.findByText(/Payment is unavailable: billing is not set up yet/)).toBeTruthy();
  expect(posts).toEqual([]);
  expect(go).not.toHaveBeenCalled();
});

it("Settings says payment is unavailable and does not post a checkout when billing is not set up (#132)", async () => {
  billingOff = true;
  window.history.replaceState(null, "", "/settings");
  serve(user("concept"));
  render(<App />);
  expect((await screen.findByTestId("billing-unavailable")).textContent).toMatch(/Payment is unavailable/);
  const studio = screen.getByTestId("button-plan-studio") as HTMLButtonElement;
  expect(studio.disabled).toBe(true);
  fireEvent.click(studio);
  expect((screen.getByTestId("text-plan-price-studio")).textContent).toContain("Price unavailable");
  expect(posts).toEqual([]);
  expect(go).not.toHaveBeenCalled();
});

it("Settings withdraws earlier prices when a refresh fails, then recovers on retry", async () => {
  window.history.replaceState(null, "", "/settings");
  serve(user("concept"));
  render(<App />);
  const studio = () => screen.getByTestId("button-plan-studio") as HTMLButtonElement;
  await waitFor(() => expect(studio().disabled).toBe(false));
  billingOff = true;
  await act(async () => void (await queryClient.refetchQueries({ queryKey: ["/api/stripe/products"] })));
  await waitFor(() => expect(studio().disabled).toBe(true));
  expect(screen.getByTestId("text-plan-price-studio").textContent).toBe("Price unavailable");
  expect(screen.getByTestId("text-plan-price-concept").textContent).toBe("Free");
  billingOff = false;
  fireEvent.click(screen.getByTestId("button-retry-prices"));
  await waitFor(() => expect(studio().disabled).toBe(false));
  expect(posts).toEqual([]);
});

it.each([
  ["reads the prices again when they are older than five minutes", 5 * 60 * 1000 + 1, false],
  ["uses prices loaded a moment ago", 1000, true],
])("a plan picked before sign-in %s", async (_name, age, opens) => {
  rememberPlanIntent("studio");
  window.history.replaceState(null, "", "/dashboard");
  serve(user("concept"));
  // Loaded earlier in this tab; billing has since been switched off.
  queryClient.setQueryData(["/api/stripe/products"], products, { updatedAt: Date.now() - age });
  billingOff = true;
  render(<App />);
  if (opens) await waitFor(() => expect(go).toHaveBeenCalled());
  else {
    expect(await screen.findByText(/Payment is unavailable/)).toBeTruthy();
    expect(posts).toEqual([]);
  }
});
