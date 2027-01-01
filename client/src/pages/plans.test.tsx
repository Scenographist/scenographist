import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PLANS } from "@shared/plans";
import { queryClient } from "@/lib/queryClient";
import App from "@/App";

// Authored fixture, not a live price.
const products = PLANS.map(({ id, name }, i) => ({
  id: `prod_${id}`, name, description: "Priority support", active: true, metadata: { tier: id },
  prices: [{ id: `price_${id}`, unit_amount: [0, 4900, 9900][i], currency: "usd", recurring: { interval: "month" }, active: true, lookup_key: id }],
}));

function open(prices: () => Response | Promise<Response>, tier = "concept", pendingCheckout = "none", plan: () => Response = () => Response.json([])) {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith("/api/auth/user"))
      return Response.json({ id: "u1", email: "ada@example.test", firstName: "Ada", subscriptionTier: tier, stripeCustomerId: null, subscriptionStatus: null });
    if (url.startsWith("/api/billing/status")) return Response.json({ tier, status: null, pendingCheckout });
    if (url === "/api/billing/plan") return plan();
    if (url === "/api/billing/credits/top-ups") return Response.json({ offered: false, reason: "price_missing", packs: [], expiresAfterDays: null });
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
  expect(await screen.findByText("Credits are not on sale yet.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /credits/i })).toBeNull();
  expect(screen.queryByText("Everything else still works")).toBeNull();
  expect(within(screen.getByRole("main")).getByRole("link", { name: "Settings" }).getAttribute("href")).toBe("/settings");
});

it("says prices did not load, when it last tried and what still works, and sells nothing", async () => {
  open(() => Response.json({ error: "boom" }, { status: 502 }));
  expect((await screen.findByText(/Prices could not be loaded/)).textContent).toMatch(/Loading prices charges nothing and does not change your plan/);
  expect(screen.getByText(/Last tried/).querySelector("time")).toBeTruthy();
  expect(screen.getByTestId("button-retry-prices")).toBeTruthy();
  expect(screen.getByText("Everything else still works")).toBeTruthy();
  expect(screen.getByRole("link", { name: "Open Scenes" }).getAttribute("href")).toBe("/dashboard");
  for (const id of ["studio", "production"]) expect((screen.getByTestId(`button-plan-${id}`) as HTMLButtonElement).disabled).toBe(true);
});

it.each([[502, /Prices could not be loaded/], [503, /billing is not set up yet/]])("does not say nothing was charged while a payment is being confirmed (%i)", async (status, reason) => {
  open(() => Response.json({ error: "boom" }, { status }), "concept", "confirming");
  const notice = await screen.findByText(reason);
  await waitFor(() => expect(screen.getByTestId("button-plan-studio").textContent).toBe("Confirming payment…"));
  expect(notice.textContent).not.toMatch(/nothing was charged|has not changed/i);
});

it("keeps the notice, the focus and the rest of the page while prices are tried again", async () => {
  let answer = (_: Response) => {};
  let calls = 0;
  const failed = () => Response.json({ error: "boom" }, { status: 503 });
  open(() => calls++ ? new Promise<Response>((resolve) => { answer = resolve; }) : failed());
  const button = await screen.findByTestId("button-retry-prices");
  button.focus();
  await act(async () => button.click());
  await waitFor(() => expect(button.textContent).toBe("Loading prices…"));
  expect(document.activeElement).toBe(button);
  expect(screen.getByText(/billing is not set up yet/)).toBeTruthy();
  expect(screen.getByText("Everything else still works")).toBeTruthy();
  await act(async () => answer(failed()));
  await waitFor(() => expect(button.textContent).toBe("Try loading prices again"));
  expect(document.activeElement).toBe(button);
  await act(async () => button.click());
  await act(async () => answer(Response.json({ data: products })));
  await waitFor(() => expect(document.activeElement?.textContent).toBe("Prices loaded."));
  expect(screen.queryByText("Everything else still works")).toBeNull();
});

it("keeps Production for someone who already has it", async () => {
  open(() => Response.json({ data: products }), "production");
  expect(await within(await screen.findByTestId("plan-card-production")).findByText("Current")).toBeTruthy();
  expect(screen.getByTestId("button-plan-production").textContent).toBe("Current Plan");
  expect(screen.getByTestId("button-plan-studio").textContent).toBe("Change in billing");
});

const renewal = (extra: object = {}) => ({ renewsAt: "2099-01-14T12:00:00.000Z", endsAt: null, amount: 4900, currency: "usd", ...extra });
const day = new Date("2099-01-14T12:00:00.000Z").toLocaleDateString(undefined, { dateStyle: "medium" });
it.each([
  ["renews", renewal(), `Renews on ${day} at $49 a month.`],
  ["renews for an amount that is not certain", renewal({ amount: null, currency: null }), `Renews on ${day}.`],
  ["ends", renewal({ renewsAt: null, endsAt: "2099-01-14T12:00:00.000Z", amount: null, currency: null }), `Ends on ${day} and does not renew.`],
  ["renews and ends later", renewal({ endsAt: "2099-03-20T12:00:00.000Z", amount: null, currency: null }), `Renews on ${day}. Ends on ${new Date("2099-03-20T12:00:00.000Z").toLocaleDateString(undefined, { dateStyle: "medium" })}.`],
])("shows on the current plan alone when it %s", async (_, answer, text) => {
  open(() => Response.json({ data: products }), "studio", "none", () => Response.json(answer));
  expect((await within(await screen.findByTestId("plan-card-studio")).findByTestId("plan-renewal")).textContent).toBe(text);
  expect(screen.getAllByTestId("plan-renewal")).toHaveLength(1);
});

it.each([
  ["Stripe cannot be read", "studio", () => Response.json({ renewsAt: null, endsAt: null, amount: null, currency: null })],
  ["the answer does not arrive", "studio", () => Response.json({ error: "boom" }, { status: 500 })],
])("shows no date when %s", async (_, tier, answer) => {
  const asked = vi.fn(answer);
  open(() => Response.json({ data: products }), tier, "none", asked);
  await waitFor(() => expect(asked).toHaveBeenCalled());
  await act(async () => {});
  expect(screen.getByTestId("plan-card-studio").textContent).not.toMatch(/renews|ends on/i);
});

it("does not ask when the free plan renews", async () => {
  const asked = vi.fn(() => Response.json(renewal()));
  open(() => Response.json({ data: products }), "concept", "none", asked);
  await screen.findByRole("button", { name: /^Choose Studio/ });
  expect(asked).not.toHaveBeenCalled();
  expect(screen.queryByTestId("plan-renewal")).toBeNull();
});
