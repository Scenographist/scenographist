import { expect, test } from "@playwright/test";

test.use({ screenshot: "off", trace: "off" });
for (const width of [1440, 390])
  test(`renders supplied Stripe price units at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    // Authored API fixtures, not live prices. No Stripe or checkout call is made.
    const prices = [
      { tier: "concept", currency: "jpy", unit_amount: 1200 },
      { tier: "studio", currency: "mga", unit_amount: 1234 },
      { tier: "production", currency: "ugx", unit_amount: 123400 },
    ];
    await page.route("**/api/stripe/products", (route) =>
      route.fulfill({
        json: {
          data: prices.map((p) => ({
            id: `fixture-${p.tier}`,
            name: p.tier,
            description: "Authored currency fixture",
            active: true,
            metadata: { tier: p.tier },
            prices: [
              {
                id: `fixture-price-${p.tier}`,
                ...p,
                active: true,
                lookup_key: p.tier,
                recurring: {
                  interval: "month",
                  interval_count: 1,
                  usage_type: "licensed",
                },
              },
            ],
          })),
        },
      }),
    );
    await page.goto("/");
    await expect(page.getByTestId("plan-concept")).toContainText("¥1,200");
    await expect(page.getByTestId("plan-studio")).toContainText(/MGA\s+1,234/);
    await expect(page.getByTestId("plan-production")).toContainText(
      /UGX\s+1,234/,
    );
  });
