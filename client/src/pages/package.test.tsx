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
