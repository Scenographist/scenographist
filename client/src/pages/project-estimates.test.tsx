import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import ProjectEstimates from "./project-estimates";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("archives a version, offers to undo it, and lists archived versions apart", async () => {
  const id = "a".repeat(64), calls: string[] = [];
  let archived = false;
  const estimate = { version: 1, label: "First", asOf: "2026-01-01", currency: "CAD", previousId: null, exchangeRates: [], lines: [{ id: "a", label: "Panel", clientLabel: null, quantity: "1", unit: "each", quote: null, leadDays: null, internalNote: "" }] };
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    if (method !== "GET") calls.push(`${method} ${url}`);
    if (url.endsWith("/archive")) { archived = method === "POST"; return new Response(null, { status: 204 }); }
    if (url.endsWith(id)) return Response.json({ id, createdAt: "2026-01-01T00:00:00.000Z", estimate });
    return Response.json({ versions: archived === url.includes("archived=true") ? [{ id, label: "First", asOf: "2026-01-01" }] : [], cursor: null });
  }));
  history.replaceState(null, "", "/projects/prj_1/estimates");
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, queryFn: async ({ queryKey }) => (await fetch(queryKey[0] as string)).json() } } })}><ProjectEstimates /></QueryClientProvider>);
  fireEvent.change(await screen.findByLabelText("Saved version"), { target: { value: id } });
  fireEvent.click(await screen.findByRole("button", { name: "Archive" }));
  expect(await screen.findByText("No saved estimates for this project.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(await screen.findByLabelText("Saved version")).toBeTruthy();
  expect(calls).toEqual([`POST /api/projects/prj_1/estimates/${id}/archive`, `DELETE /api/projects/prj_1/estimates/${id}/archive`]);
  fireEvent.click(screen.getByRole("button", { name: "Archived" }));
  await waitFor(() => expect(screen.getByText("No archived estimates.")).toBeTruthy());
});
