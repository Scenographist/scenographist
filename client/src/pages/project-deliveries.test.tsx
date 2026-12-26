import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { Deliveries } from "./project-deliveries";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const receipt = (over: object = {}) => ({
  packageId: "exp_1", sequence: 1, digest: "a".repeat(64), recipient: "Workshop A", purpose: "Set out walls", issuedAt: "2026-01-02T12:00:00.000Z", revokedAt: null, kind: "bim", scene: { id: "scn_1", title: "Hall" },
  links: [{ recipient: "Site office", state: "active", downloads: 2, lastDownloadAt: "2026-01-03T12:00:00.000Z" }],
  claims: [{ source: "recipient", aspect: "geometry", result: "passed", recordedAt: "2026-01-04T12:00:00.000Z" }], ...over,
});
const show = (answer: (url: string) => object) => {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => Response.json(answer(url))));
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><Deliveries projectId="prj_1" /></QueryClientProvider>);
};

it("names who received what, how often it was downloaded and who typed each check", async () => {
  show((url) => (url.includes("before=") ? { complete: true, next: null, receipts: [receipt({ sequence: 2, recipient: "Workshop B", revokedAt: "2026-01-05T12:00:00.000Z", links: [], claims: [] })] } : { complete: true, next: "2026-01-02T12:00:00.000Z~exp_1~1", receipts: [receipt()] }));
  const first = await screen.findByText("Workshop A");
  expect(first.closest("li")!.textContent).toMatch(/Link for Site office, open · 2 downloads.*Check typed in by the recipient: geometry passed/);
  fireEvent.click(screen.getByRole("button", { name: "Show older receipts" }));
  expect((await screen.findByText("Workshop B")).textContent).toContain("Revoked");
  expect(screen.queryByRole("button", { name: "Show older receipts" })).toBeNull();
});

it("does not say there are none while some are still being added", async () => {
  show(() => ({ complete: false, next: null, receipts: [] }));
  expect(await screen.findByText(/still being added/)).toBeTruthy();
  expect(screen.queryByText("No receipt has been issued in this project.")).toBeNull();
});
