import type { Quality } from "../../../shared/dress";
import { priceTable, type PriceRow } from "../../services/pricing";

/** Made-up prices for work that starts from a picture. The owner has approved none. Returns what takes them out again. */
export function pricePictures(credits = 7, jobs = [["object", "meshy"], ["object", "tripo"], ["world", "worldlabs"]]) {
  const rows = jobs.flatMap(([kind, provider]) =>
    (["draft", "final"] as Quality[]).map((quality): PriceRow => ({ kind, provider, quality, credits, minutes: 1, reference: true })));
  priceTable.push(...rows);
  return () => { for (const row of rows) priceTable.splice(priceTable.indexOf(row), 1); };
}
