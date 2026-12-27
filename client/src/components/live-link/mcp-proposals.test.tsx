import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { getQueryFn } from "@/lib/queryClient";
import { McpProposalsList, type McpProposal } from "./mcp-proposals";

const row = (index: number, objectName: string) =>
  ({ index, tool: "regenerate", objectName, summary: `regenerate ${objectName}, 20 credits`, credits: 20, free: false, provider: "meshy" });
const proposal = (id: string, names: string[]): McpProposal =>
  ({ id, sceneId: "s", clientKind: "blender", credits: names.length * 20, rows: names.map((n, i) => row(i, n)), createdAt: "2026-12-27T10:00:00Z" });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

/** `approve` answers each approval in turn, and may change what waits. */
function show(waiting: McpProposal[], approve: (() => Response)[], after = waiting) {
  const bodies: unknown[] = [];
  let list = waiting;
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method !== "POST") return Response.json({ proposals: list });
    bodies.push(JSON.parse(String(init.body)));
    list = after;
    return approve.shift()!();
  }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, queryFn: getQueryFn({ on401: "throw" }) } } });
  render(<QueryClientProvider client={client}><McpProposalsList /></QueryClientProvider>);
  return bodies;
}

it("names what started and leaves only the rest for a new approval", async () => {
  const bodies = show([proposal("p1", ["Wall", "Deck"])], [() => Response.json({
    rows: [{ objectName: "Wall" }], notStarted: [{ index: 1, objectName: "Deck", reason: "There are not enough credits for this." }],
    restProposalId: "p2",
  }, { status: 201 })], [proposal("p2", ["Deck"])]);
  fireEvent.click(await screen.findByRole("button", { name: "Approve · 40 credits" }));
  expect(await screen.findByRole("button", { name: "Approve · 20 credits" })).toBeTruthy();
  expect(screen.getByRole("alert").textContent).toBe(
    "Started: Wall. Not started: Deck (There are not enough credits for this). What did not start waits below for a new approval.",
  );
  expect(screen.queryByTestId("row-proposal-p1")).toBeNull();
  expect(bodies).toEqual([{ prices: [{ credits: 20, provider: "meshy" }, { credits: 20, provider: "meshy" }] }]);
});

it("does not promise a new approval when the rest could not be saved", async () => {
  show([proposal("p1", ["Wall", "Deck"])], [() => Response.json({
    rows: [{ objectName: "Wall" }], notStarted: [{ index: 1, objectName: "Deck", reason: "Something went wrong on our side." }], restProposalId: null,
  }, { status: 201 })], []);
  fireEvent.click(await screen.findByRole("button", { name: "Approve · 40 credits" }));
  expect((await screen.findByRole("alert")).textContent).toBe("Started: Wall. Not started: Deck (Something went wrong on our side).");
});

it("shows a changed price, and confirms that one with the next approval", async () => {
  const bodies = show([proposal("p1", ["Wall"])], [
    () => Response.json({ error: "The price or its provider changed.", details: { reason: "price_changed", prices: [{ credits: 35, provider: "tripo" }] } }, { status: 409 }),
    () => Response.json({ rows: [{ objectName: "Wall" }], notStarted: [] }, { status: 201 }),
  ]);
  fireEvent.click(await screen.findByRole("button", { name: "Approve · 20 credits" }));
  const again = await screen.findByRole("button", { name: "Approve · 35 credits" });
  expect(screen.getByText("Price now: 35 credits with tripo")).toBeTruthy();
  await waitFor(() => expect(again).toHaveProperty("disabled", false));
  fireEvent.click(again);
  await waitFor(() => expect(bodies[1]).toEqual({ prices: [{ credits: 35, provider: "tripo" }] }));
});

it("still says why when another approval was first and nothing waits any more", async () => {
  show([proposal("p1", ["Wall"])], [() => Response.json({ error: "Proposal was already applied" }, { status: 409 })], []);
  fireEvent.click(await screen.findByRole("button", { name: "Approve · 20 credits" }));
  expect((await screen.findByRole("alert")).textContent).toBe("Proposal was already applied");
  await waitFor(() => expect(screen.queryByTestId("mcp-proposals")).toBeNull());
});
