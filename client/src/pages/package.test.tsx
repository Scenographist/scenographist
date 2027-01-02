import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import PackagePage from "./package";

const shared = {
  recipient: "Workshop", purpose: "Set out walls", expiresAt: "2099-01-01T00:00:00.000Z", pack: "bim", target: null, units: "metres", limitations: ["No fixings"],
  receipt: { digest: "a".repeat(64), issuedAt: "2026-01-01T00:00:00.000Z" },
  files: [{ path: "bim/model one.ifc", bytes: 1500, sha256: "b".repeat(64), format: "IFC4", units: "m", fidelity: "exact" }],
};
beforeEach(() => sessionStorage.clear());
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const serve = (answer: (url: string, init: RequestInit) => Response) => {
  const mock = vi.fn(async (url: string, init: RequestInit) => answer(url, init));
  vi.stubGlobal("fetch", mock);
  render(<PackagePage token="tok" />);
  return mock;
};

it("lists the files with their digests, and sends no session", async () => {
  const mock = serve(() => Response.json(shared));
  expect((await screen.findByRole("link", { name: "Download all as ZIP" })).getAttribute("href")).toBe("/api/package-links/tok/archive");
  expect(screen.getByRole("link", { name: "bim/model one.ifc" }).getAttribute("href")).toBe("/api/package-links/tok/files/bim/model%20one.ifc");
  expect(screen.getByText(`sha256 ${"b".repeat(64)}`)).toBeTruthy();
  expect(mock.mock.calls[0][1].credentials).toBe("omit");
});

it("asks for the password, then passes what it got to each download", async () => {
  serve((url, init) => url.endsWith("/unlock")
    ? JSON.parse(init.body as string).password === "right" ? Response.json({ grant: "g.1.s" }) : Response.json({ error: "That password is not right." }, { status: 401 })
    : (init.headers as Record<string, string>)["X-Package-Grant"] === "g.1.s" ? Response.json(shared) : Response.json({ error: "x", details: { passwordRequired: true } }, { status: 401 }));
  const field = await screen.findByLabelText("Password");
  fireEvent.change(field, { target: { value: "wrong" } });
  fireEvent.click(screen.getByRole("button", { name: "Open" }));
  expect((await screen.findByRole("alert")).textContent).toBe("That password is not right.");
  fireEvent.change(field, { target: { value: "right" } });
  fireEvent.click(screen.getByRole("button", { name: "Open" }));
  expect((await screen.findByRole("link", { name: "Download all as ZIP" })).getAttribute("href")).toBe("/api/package-links/tok/archive?grant=g.1.s");
});

it("offers to record a check only where that is turned on, and sends it through the link", async () => {
  const show = (mayRecordChecks: boolean) => {
    const mock = vi.fn(async (_url: string, init?: RequestInit) => (init?.method === "POST" ? Response.json({ source: "recipient" }, { status: 201 }) : Response.json({ ...shared, mayRecordChecks })));
    vi.stubGlobal("fetch", mock);
    render(<QueryClientProvider client={new QueryClient()}><PackagePage token="tok" /></QueryClientProvider>);
    return mock;
  };
  show(false);
  await screen.findByRole("link", { name: "Download all as ZIP" });
  expect(screen.queryByText("Tell the sender what you checked")).toBeNull();
  cleanup();
  const mock = show(true);
  await screen.findByText("Tell the sender what you checked");
  for (const [label, value] of [["Program it was opened in", "Viewer"], ["Program version", "1"], ["Operating system or device", "Test"], ["Checked by", "Site office"], ["Test", "Opened it"], ["Differences or losses seen (write None if none)", "None"]])
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  fireEvent.click(screen.getByLabelText("bim/model one.ifc"));
  fireEvent.submit(screen.getByRole("form", { name: "Record a check" }));
  expect(await screen.findByText("Sent.")).toBeTruthy();
  const [url, init] = mock.mock.calls.find(([, i]) => i?.method === "POST")!;
  expect([url, JSON.parse(init!.body as string)]).toMatchObject(["/api/package-links/tok/claims", { files: ["bim/model one.ifc"], reviewer: "Site office" }]);
});

it("says a link does not work without guessing why, and lets an outage be tried again", async () => {
  serve(() => Response.json({ error: "This link does not work." }, { status: 404 }));
  expect(await screen.findByRole("heading", { name: "This link does not work" })).toBeTruthy();
  expect(screen.queryByRole("button")).toBeNull();
  cleanup();
  let down = true;
  serve(() => (down ? Response.json({ error: "Not available right now." }, { status: 503 }) : Response.json(shared)));
  const again = await screen.findByRole("button", { name: "Try again" });
  down = false;
  fireEvent.click(again);
  expect(await screen.findByRole("link", { name: "Download all as ZIP" })).toBeTruthy();
});

it("shows the client copy of an estimate, and says when its total is not complete (#1097)", async () => {
  const row = { item: "Panel", quantity: "4", unit: "each", amount: "41.40", lead: { minimum: 3, maximum: 5, assumed: false } };
  serve(() => Response.json({
    kind: "estimate", recipient: "Library", expiresAt: "2099-01-01T00:00:00.000Z", files: [{ path: "project-estimate.pdf" }, { path: "project-estimate.csv" }],
    estimate: { asOf: "2026-01-01", currency: "CAD", leadAssumption: "Work in parallel from ordering.", rows: [row, { ...row, item: "Rail", amount: null, lead: null }], subtotal: "41.40", total: null, lead: null },
  }));
  expect((await screen.findByRole("link", { name: "Download PDF" })).getAttribute("href")).toBe("/api/package-links/tok/files/project-estimate.pdf");
  expect(screen.getByRole("link", { name: "Download CSV" })).toBeTruthy();
  const lines = screen.getByRole("region", { name: "Lines" }).textContent;
  expect(lines).toContain("Panel · 4 each41.40 CAD");
  expect(lines).toContain("Rail · 4 eachNot priced");
  expect(lines).toContain("Total · not complete, 41.40 CAD so far");
  expect(screen.queryByRole("link", { name: /ZIP/ })).toBeNull();
});
