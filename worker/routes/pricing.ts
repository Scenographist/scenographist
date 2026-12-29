/** The price list the Worker itself charges from (#1192). Public: it names no account. */
import { Hono } from "hono";
import type { AppEnv } from "../env";
import { currentTariff } from "../../shared/pricing/tariff";
import { CREDIT, PRICE_LIST_VERSION, priceTable, studioJobs } from "../services/pricing";

const pricing = new Hono<AppEnv>();

pricing.get("/api/pricing", (c) => {
  c.header("Cache-Control", "no-store");
  const tariff = currentTariff();
  return c.json({
    unit: CREDIT.name,
    fixed: { version: PRICE_LIST_VERSION, approved: studioJobs.approved, prices: priceTable },
    /** Prices by measured use. Null: none is approved, so none can be bought. */
    metered: tariff && { version: tariff.version, effectiveFrom: tariff.effectiveFrom, failedAttempts: tariff.failedAttempts, prices: tariff.rows },
  });
});

export default pricing;
