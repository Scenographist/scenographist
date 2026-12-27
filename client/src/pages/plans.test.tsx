import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PLANS } from "@shared/plans";
import { queryClient } from "@/lib/queryClient";
import App from "@/App";

// Authored fixture, not a live price.
const products = PLANS.map(({ id, name }, i) => ({
  id: `prod_${id}`, name, description: "Priority support", active: true, metadata: { tier: id },
  prices: [{ id: `price_${id}`, unit_amount: [0, 4900, 9900][i], currency: "usd", recurring: { interval: "month" }, active: true, lookup_key: id }],
}));

function open(prices: () => Response, tier = "concept") {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith("/api/auth/user"))
      return Response.json({ id: "u1", email: "ada@example.test", firstName: "Ada", subscriptionTier: tier, stripeCustomerId: null, subscriptionStatus: null });
    return url.startsWith("/api/stripe/products") ? prices() : Response.json([]);
  }));
  window.history.replaceState(null, "", "/settings/plans");
  render(<App />);
}

beforeEach(() => {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false }));
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

it("lists the three plans with Stripe's prices and only the lines the app keeps", async () => {
  open(() => Response.json({ data: products }));
  expect((await screen.findByRole("heading", { level: 1 })).textContent).toBe("Plans and tokens");
  expect(await screen.findByRole("button", { name: /^Choose Studio · \$49 a month/ })).toBeTruthy();
  for (const plan of PLANS) {
    const card = within(screen.getByTestId(`plan-card-${plan.id}`));
    expect(card.getByText(plan.description)).toBeTruthy();
    expect(card.queryAllByRole("listitem").map((item) => item.textContent)).toEqual(plan.includes);
  }
  expect((screen.getByRole("button", { name: /^Not open yet/ }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByRole("main", { hidden: true }).textContent).not.toMatch(/priority support|dedicated support|collaboration|integrations|popular|\d+ tokens/i);
  expect(screen.getByText(/Tokens are not on sale yet/)).toBeTruthy();
  expect(screen.queryByText("Everything else still works")).toBeNull();
  expect(screen.getByRole("link", { name: "Settings" }).getAttribute("href")).toBe("/settings");
});

it("says prices did not load, when it last tried and what still works, and sells nothing", async () => {
  open(() => Response.json({ error: "boom" }, { status: 502 }));
  expect((await screen.findByText(/Prices could not be loaded/)).textContent).toMatch(/Nothing was charged.*Your plan has not changed/);
  expect(screen.getByText(/Last tried/).querySelector("time")).toBeTruthy();
  expect(screen.getByTestId("button-retry-prices")).toBeTruthy();
  expect(screen.getByText("Everything else still works")).toBeTruthy();
  expect(screen.getByRole("link", { name: "Open Scenes" }).getAttribute("href")).toBe("/dashboard");
  for (const id of ["studio", "production"]) expect((screen.getByTestId(`button-plan-${id}`) as HTMLButtonElement).disabled).toBe(true);
});

it("keeps Production for someone who already has it", async () => {
  open(() => Response.json({ data: products }), "production");
  expect(await within(await screen.findByTestId("plan-card-production")).findByText("Current")).toBeTruthy();
  expect(screen.getByTestId("button-plan-production").textContent).toBe("Current Plan");
  expect(screen.getByTestId("button-plan-studio").textContent).toBe("Change in billing");
});
