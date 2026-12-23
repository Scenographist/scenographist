import { expect, it } from "vitest";
import { clientEstimate, estimateSchema, estimateSummary, type ProjectEstimate } from "../../shared/project-estimates";
import { json, registerUser, request, requestAs, resetDatabase } from "./helpers";

import { pdfText } from "./pdf-text";

const terms: ProjectEstimate = {
  version: 1, label: "Internal cost book 74", currency: "CAD", asOf: "2026-01-01",
  previousId: null, exchangeRates: [],
  lines: Array.from({ length: 5 }, (_, i) => ({
    id: `finish-${i}`, label: `Supplier item ${i}`, clientLabel: `Panel ${i}`,
    quantity: "1", unit: "each",
    quote: { basis: "supplier-quote", currency: "CAD", unitCost: "10.35", validUntil: "2026-01-10", source: "https://private.example/source-91" },
    leadDays: { minimum: 3, maximum: 5, basis: "supplier" },
    internalNote: "Internal procurement note 721",
  })),
};

it("preserves four original lines and calculates only a confirmed revision delta", () => {
  const a = estimateSchema.parse(terms), b = structuredClone(a);
  b.lines[2].quote!.unitCost = "21.25";
  b.lines[2].leadDays = { minimum: 9, maximum: 12, basis: "assumed" };
  const after = estimateSummary(b, a);
  expect(after.changes.map(line => line.change)).toEqual(["unchanged", "unchanged", "changed", "unchanged", "unchanged"]);
  expect(after).toMatchObject({ total: "62.65", delta: "10.90", lead: { minimum: 9, maximum: 12, assumed: true } });
  expect(estimateSummary(a)).toMatchObject({ total: "51.75", lead: { maximum: 5 } });
});

it("requires dated FX, distinguishes zero from unknown and freezes the valuation date", () => {
  const b = structuredClone(terms);
  b.lines[0].quote!.currency = "USD";
  expect(estimateSummary(b)).toMatchObject({ total: null, subtotal: "41.40" });
  b.exchangeRates = [{ from: "USD", rate: "1.5", date: "2025-12-27", source: "Fixture rate" }];
  expect(estimateSummary(b)).toMatchObject({ total: "56.93" });
  b.exchangeRates[0].date = "2026-01-02";
  expect(estimateSchema.safeParse(b).success).toBe(false);
  b.exchangeRates[0].date = "2025-12-27";
  b.lines[1].quote!.validUntil = "2025-12-30";
  b.lines[2].quote!.unitCost = "0";
  const report = estimateSummary(b);
  expect(report.rows[1]).toMatchObject({ status: "quote expired", amount: null, lead: null });
  expect(report.rows[2].amount).toBe("0.00");
  expect(report.total).toBeNull();
});

it("keeps versions owner-only and serves PDF and CSV derived from the explicit public projection", async () => {
  await resetDatabase();
  const owner = await registerUser("estimate-owner@example.test");
  const other = await registerUser("estimate-other@example.test");
  const project = await requestAs(owner, "/api/projects", json("POST", { title: "Library pavilion", category: "stage-design", chatType: "concept" }));
  const endpoint = `/api/projects/${(await project.json() as { id: string }).id}/estimates`;
  const a = await requestAs(owner, endpoint, json("POST", terms));
  expect(a.status, await a.clone().text()).toBe(201);
  const first = await a.json() as { id: string };
  const replay = await requestAs(owner, endpoint, json("POST", terms));
  expect(replay.status).toBe(200);
  expect((await replay.json() as { id: string }).id).toBe(first.id);

  const b = structuredClone(terms);
  b.previousId = first.id;
  b.lines[2].quote!.unitCost = "21.25";
  b.lines[2].method = "hire";
  b.lines[2].wastePercent = "5";
  b.lines[2].clientLabel = null;
  b.lines[3].clientLabel = "=1+1";
  const revision = await requestAs(owner, endpoint, json("POST", b));
  expect(revision.status).toBe(201);
  const second = await revision.json() as { id: string };
  const restored = await (await requestAs(owner, `${endpoint}/${first.id}`)).json() as { estimate: ProjectEstimate };
  expect(restored.estimate).toEqual(terms);
  expect((await requestAs(other, endpoint)).status).toBe(404);
  expect((await requestAs(other, `${endpoint}/${second.id}/handoff/csv`)).status).toBe(404);
  expect((await request(`${endpoint}/${second.id}/handoff/pdf`)).status).toBe(401);

  const archived = await (await requestAs(owner, `${endpoint}/${second.id}`)).json() as { estimate: ProjectEstimate };
  expect(archived.estimate.lines[2]).toMatchObject({ method: "hire", wastePercent: "5" });
  expect(estimateSummary(archived.estimate, terms)).toMatchObject({ total: "63.71", delta: "11.96" });

  const csvResponse = await requestAs(owner, `${endpoint}/${second.id}/handoff/csv`);
  expect(csvResponse.headers.get("Cache-Control")).toBe("private, no-store");
  const csv = await csvResponse.text();
  expect(csv).toContain("41.40");
  expect(csv).toContain("'=1+1");
  for (const secret of ["Internal cost book", "Internal procurement", "private.example", "Supplier item", "Panel 2", "21.25"])
    expect(csv).not.toContain(secret);
  const pdf = await requestAs(owner, `${endpoint}/${second.id}/handoff/pdf`);
  expect(pdf.status).toBe(200);
  const { doc, text } = await pdfText(new Uint8Array(await pdf.arrayBuffer()));
  expect(doc.getTitle()).toBe("Project estimate");
  expect(text).toContain("Panel 0");
  expect(text).toContain("41.40");
  for (const secret of ["Internal cost book", "Internal procurement", "private.example", "Supplier item", "Panel 2", "21.25"])
    expect(text).not.toContain(secret);
  expect(clientEstimate(b).rows.map(row => Object.keys(row))).toEqual(Array.from({ length: 4 }, () => ["item", "quantity", "unit", "amount", "lead"]));
});
