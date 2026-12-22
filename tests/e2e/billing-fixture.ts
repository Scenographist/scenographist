import type { Page } from "@playwright/test";

const defaultPrices = [
  { tier: "studio", currency: "usd", unit_amount: 4900 },
  { tier: "production", currency: "usd", unit_amount: 9900 },
];

/** Synthetic prices and readiness. The fixture never calls Stripe. */
export async function fixtureCheckoutCatalog(page: Page, prices = defaultPrices) {
  await page.route("**/api/capabilities", route => route.fulfill({ json: {
    contract: "scenographist.capabilities/v1",
    capabilities: [{ id: "billing.checkout", state: "available", reason: "ok" }],
  } }));
  await page.route("**/api/stripe/products", route => route.fulfill({ json: {
    data: prices.map(price => ({
      id: `fixture-${price.tier}`, name: price.tier, description: "Authored price fixture",
      active: true, metadata: { tier: price.tier },
      prices: [{
        id: `fixture-price-${price.tier}`, ...price, active: true, lookup_key: price.tier,
        recurring: { interval: "month", interval_count: 1, usage_type: "licensed" },
      }],
    })),
  } }));
}
