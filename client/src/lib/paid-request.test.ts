import { afterEach, expect, it, vi } from "vitest";
import { paidRequest } from "./paid-request";

afterEach(() => vi.unstubAllGlobals());

it.each([
  ["no answer came", null, true],
  ["something in between broke off", new Response("<html>", { status: 502 }), true],
  ["the first press is still being started", Response.json({ error: "x", details: { reason: "in_progress" } }, { status: 409 }), true],
  ["it was refused", Response.json({ error: "x", details: { reason: "spend_ceiling" } }, { status: 503 }), false],
  ["the breakdown ran and failed", Response.json({ error: "x", details: { breakdownId: "b" } }, { status: 502 }), false],
  ["it was accepted", Response.json({}), false],
])("when %s, pressing again is the same request: %3$s", async (name, first, same) => {
  const ids: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
    ids.push(JSON.parse(String(init.body)).operationId);
    if (ids.length > 1) return Response.json({});
    if (!first) throw new TypeError("Failed to fetch");
    return first;
  }));
  const press = () => paidRequest(`/api/${name}`, { a: 1 }, { credits: 2, provider: "p" });
  await press().catch(() => undefined);
  await press();
  expect(ids[0] === ids[1]).toBe(same);
});

it("sends exactly the price shown, and none when none was", async () => {
  const bodies: unknown[] = [];
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => { bodies.push(JSON.parse(String(init.body))); return Response.json({}); }));
  await paidRequest("/api/x", { a: 1 }, { credits: 2, provider: "p" });
  await paidRequest("/api/x", { a: 1 }, null);
  expect(bodies).toEqual([{ a: 1, prices: [{ credits: 2, provider: "p" }], operationId: expect.any(String) }, { a: 1, operationId: expect.any(String) }]);
});
