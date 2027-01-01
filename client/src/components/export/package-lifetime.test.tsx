import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { DeletePackage, expiryText } from "./package-lifetime";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
function setup(answer: (url: string) => Response) {
  const calls: string[] = [], done = vi.fn();
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => { calls.push(`${init?.method} ${url}`); return answer(url); }));
  render(<QueryClientProvider client={new QueryClient()}><DeletePackage packageId="exp_1" onDeleted={done} /></QueryClientProvider>);
  return { calls, done };
}

it("deletes only after a second press", async () => {
  const { calls, done } = setup(() => new Response(null, { status: 204 }));
  fireEvent.click(screen.getByRole("button", { name: "Delete package" }));
  expect(calls).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Delete" }));
  await waitFor(() => expect(done).toHaveBeenCalledOnce());
  expect(calls).toEqual(["DELETE /api/exports/exp_1"]);
});

it("says what still uses the package, and confirms only when told to go on", async () => {
  const { calls, done } = setup((url) => url.endsWith("confirm=true") ? new Response(null, { status: 204 })
    : Response.json({ error: "This package has 1 receipt that is still current.", details: { reason: "package_in_use", receipts: 1 } }, { status: 409 }));
  fireEvent.click(screen.getByRole("button", { name: "Delete package" }));
  fireEvent.click(screen.getByRole("button", { name: "Delete" }));
  expect((await screen.findByRole("alert")).textContent).toBe("This package has 1 receipt that is still current.");
  expect(done).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Delete it anyway" }));
  await waitFor(() => expect(done).toHaveBeenCalledOnce());
  expect(calls.at(-1)).toBe("DELETE /api/exports/exp_1?confirm=true");
});

it("does not offer to delete anyway when the package is only still being written", async () => {
  setup(() => Response.json({ error: "Cancel it first", details: { reason: "package_running" } }, { status: 409 }));
  fireEvent.click(screen.getByRole("button", { name: "Delete package" }));
  fireEvent.click(screen.getByRole("button", { name: "Delete" }));
  await screen.findByRole("alert");
  expect(screen.queryByRole("button", { name: "Delete it anyway" })).toBeNull();
});

it("says nothing about a date that does not exist, and says when one has passed", () => {
  const at = "2026-03-01T12:00:00.000Z";
  expect([expiryText(undefined), expiryText({ at: null, expired: false, held: false })]).toEqual([null, null]);
  expect(expiryText({ at, expired: false, held: false })).toMatch(/^Expires .*2026/);
  expect(expiryText({ at, expired: true, held: false })).toMatch(/^Expired .*2026.*files are gone/);
  expect(expiryText({ at, expired: false, held: true })).toMatch(/^Kept past .*2026/);
});
