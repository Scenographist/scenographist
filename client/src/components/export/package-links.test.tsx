import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { EstimateLinks, PackageLinks, type PackageLink } from "./package-links";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const link = (over: Partial<PackageLink> = {}): PackageLink => ({ id: "pln_1", receipt: 1, recipient: "Workshop", passwordProtected: false, expiresAt: "2099-01-01T00:00:00.000Z", revokedAt: null, downloads: 0, lastDownloadAt: null, state: "active", ...over });
function setup(list: object, receipt: number | null = 1, panel = <PackageLinks packageId="exp_1" receipt={receipt} />) {
  const calls: { method: string; url: string; body?: unknown }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    calls.push({ method, url, ...(init?.body ? { body: JSON.parse(init.body as string) } : {}) });
    return method === "POST" ? Response.json({ path: "/package/synthetic" }, { status: 201 }) : Response.json(list);
  }));
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{panel}</QueryClientProvider>);
  return calls;
}

it("makes a link only once an end is chosen, and shows it once", async () => {
  const calls = setup({ available: true, links: [] });
  const lasts = await screen.findByLabelText<HTMLSelectElement>("Works for");
  expect([lasts.value, lasts.required]).toEqual(["", true]);
  fireEvent.change(lasts, { target: { value: "168" } });
  fireEvent.change(screen.getByLabelText("Password (optional)"), { target: { value: "opensesame" } });
  fireEvent.submit(screen.getByRole("form", { name: "Make a link" }));
  expect((await screen.findByLabelText<HTMLInputElement>("New link")).value).toBe(`${location.origin}/package/synthetic`);
  expect(calls.find((c) => c.method === "POST")).toEqual({ method: "POST", url: "/api/exports/exp_1/links", body: { receipt: 1, expiresInHours: 168, password: "opensesame" } });
});

it("shows nothing while links are turned off, unless one is left to revoke", async () => {
  const calls = setup({ available: false, links: [] });
  await waitFor(() => expect(calls).toHaveLength(1));
  expect(screen.queryByTestId("package-links")).toBeNull();
  cleanup();
  const more = setup({ available: false, links: [link({ downloads: 2, lastDownloadAt: "2026-01-02T00:00:00.000Z" })] });
  expect((await screen.findByTestId("package-links")).textContent).toMatch(/2 downloads, last .*New links are turned off here/);
  expect(screen.queryByRole("form")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Revoke the link for Workshop" }));
  await waitFor(() => expect(more).toContainEqual({ method: "DELETE", url: "/api/exports/exp_1/links/pln_1" }));
});

it("asks for a receipt first", async () => {
  setup({ available: true, links: [] }, null);
  expect((await screen.findByTestId("package-links")).textContent).toContain("Issue a receipt first");
  expect(screen.queryByRole("form")).toBeNull();
});

it("shares an estimate with a named recipient, and not while it is archived (#1097)", async () => {
  const calls = setup({ available: true, links: [link({ receipt: undefined })] }, null, <EstimateLinks endpoint="/api/projects/prj_1/estimates/e1" />);
  const who = await screen.findByLabelText<HTMLInputElement>("Who it is for");
  expect(who.required).toBe(true);
  expect(screen.getByTestId("package-links").textContent).not.toMatch(/receipt/i);
  fireEvent.change(who, { target: { value: "Library" } });
  fireEvent.change(screen.getByLabelText("Works for"), { target: { value: "24" } });
  fireEvent.submit(screen.getByRole("form", { name: "Make a link" }));
  await screen.findByLabelText("New link");
  expect(calls.find((c) => c.method === "POST")).toEqual({ method: "POST", url: "/api/projects/prj_1/estimates/e1/links", body: { expiresInHours: 24, recipient: "Library" } });
  cleanup();
  setup({ available: true, links: [] }, null, <EstimateLinks endpoint="/e" missing="Restore this estimate to share it." />);
  expect((await screen.findByTestId("package-links")).textContent).toContain("Restore this estimate to share it.");
  expect(screen.queryByRole("form")).toBeNull();
});
