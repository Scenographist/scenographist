import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { ServiceNotices } from "./service-notices";

const notice = (id: string, over: object = {}) => ({ id, severity: "outage", area: "Exports", body: `Text ${id}`, startsAt: "2026-01-01T00:00:00.000Z", endsAt: null, ...over });
let answer: () => Response;
function mount() {
  vi.stubGlobal("fetch", vi.fn(async () => answer()));
  const client = new QueryClient();
  render(<QueryClientProvider client={client}><ServiceNotices /></QueryClientProvider>);
  return client;
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const shown = () => screen.queryAllByTestId("service-notice").map((el) => el.textContent);

it("says the kind in words, takes no room without a notice, and follows the server", async () => {
  answer = () => Response.json({ notices: [] });
  const client = mount();
  await waitFor(() => expect(fetch).toHaveBeenCalled());
  expect(screen.getByTestId("service-notices").childElementCount).toBe(0);
  answer = () => Response.json({ notices: [notice("a")] });
  await act(() => client.invalidateQueries());
  await waitFor(() => expect(shown()).toHaveLength(1));
  expect(shown()[0]).toMatch(/^Outage, Exports: Text a Since /);
  answer = () => Response.json({ notices: [] });
  await act(() => client.invalidateQueries());
  await waitFor(() => expect(shown()).toHaveLength(0));
});

it("hides one notice without hiding the next", async () => {
  answer = () => Response.json({ notices: [notice("a"), notice("b", { area: "Uploads" })] });
  const client = mount();
  await waitFor(() => expect(shown()).toHaveLength(2));
  fireEvent.click(screen.getByRole("button", { name: "Hide notice: Exports" }));
  expect(shown()).toHaveLength(1);
  answer = () => Response.json({ notices: [notice("a"), notice("c", { area: "Sign-in" })] });
  await act(() => client.invalidateQueries());
  await waitFor(() => expect(shown()[0]).toContain("Sign-in"));
  expect(shown()).toHaveLength(1);
});

it("keeps the last notice when a read fails, and never renders text as markup", async () => {
  answer = () => Response.json({ notices: [notice("a", { body: "<img src=x onerror=alert(1)>" })] });
  const client = mount();
  await waitFor(() => expect(shown()).toHaveLength(1));
  expect(document.querySelector("[data-testid=service-notice] img")).toBeNull();
  answer = () => new Response("{}", { status: 500 });
  await act(() => client.invalidateQueries());
  expect(shown()).toHaveLength(1);
});
